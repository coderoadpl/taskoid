export const APACHE_ROOT_WORKSPACES: readonly string[] = ['raycast'];

export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'Unlicense',
  'Zlib',
]);

export const ALLOWED_LICENSE_EXCEPTIONS: ReadonlySet<string> = new Set(['LLVM-exception']);

const tokenize = (expression: string): string[] => expression.match(/\(|\)|[^\s()]+/g) ?? [];

const OPERATORS = new Set(['AND', 'OR', 'WITH', '(', ')']);

const evaluate = (
  tokens: readonly string[],
  allowed: ReadonlySet<string>,
  allowedExceptions: ReadonlySet<string>,
): boolean | null => {
  let position = 0;
  const peek = (): string | undefined => tokens[position];

  const atom = (): boolean | null => {
    const token = peek();
    if (token === undefined) return null;
    position += 1;
    if (token === '(') {
      const inner = or();
      if (inner === null || peek() !== ')') return null;
      position += 1;
      return inner;
    }
    if (OPERATORS.has(token.toUpperCase())) return null;
    if (peek()?.toUpperCase() === 'WITH') {
      position += 1;
      const exception = peek();
      if (exception === undefined || OPERATORS.has(exception.toUpperCase())) return null;
      position += 1;
      return allowed.has(token) && allowedExceptions.has(exception);
    }
    return allowed.has(token);
  };

  const and = (): boolean | null => {
    let result = atom();
    while (result !== null && peek()?.toUpperCase() === 'AND') {
      position += 1;
      const next = atom();
      result = next === null ? null : result && next;
    }
    return result;
  };

  const or = (): boolean | null => {
    let result = and();
    while (result !== null && peek()?.toUpperCase() === 'OR') {
      position += 1;
      const next = and();
      result = next === null ? null : result || next;
    }
    return result;
  };

  const result = or();
  return position === tokens.length ? result : null;
};

export const isLicenseAllowed = (
  expression: string,
  allowed: ReadonlySet<string> = ALLOWED_LICENSES,
  allowedExceptions: ReadonlySet<string> = ALLOWED_LICENSE_EXCEPTIONS,
): boolean => {
  const tokens = tokenize(expression);
  if (tokens.length === 0) return false;
  return evaluate(tokens, allowed, allowedExceptions) === true;
};

export interface PackageManifest {
  readonly name: string;
  readonly version?: string | undefined;
  readonly license?: string | { readonly type: string } | undefined;
  readonly licenses?: ReadonlyArray<{ readonly type: string }> | undefined;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly optionalDependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean | undefined }>> | undefined;
}

export const declaredLicense = (manifest: PackageManifest): string | null => {
  if (typeof manifest.license === 'string') return manifest.license;
  if (manifest.license !== undefined) return manifest.license.type;
  if (manifest.licenses !== undefined && manifest.licenses.length > 0) {
    return manifest.licenses.map((entry) => `(${entry.type})`).join(' AND ');
  }
  return null;
};

export interface ClosureReader {
  readonly manifestAt: (packageDir: string) => PackageManifest;
  readonly resolve: (fromDir: string, dependency: string) => string | null;
}

export type LicenseViolation =
  | { readonly kind: 'license'; readonly chain: readonly string[]; readonly license: string | null }
  | { readonly kind: 'unresolved'; readonly chain: readonly string[]; readonly dependency: string };

const idOf = (manifest: PackageManifest): string =>
  manifest.version === undefined ? manifest.name : `${manifest.name}@${manifest.version}`;

/**
 * The production closure is what a consumer installs with the package:
 * `dependencies` and required `peerDependencies` must resolve, while
 * `optionalDependencies` and optional peers are checked only when installed
 * (platform binaries, integrations the consumer opts into).
 */
const requiredDependencies = (manifest: PackageManifest): string[] => {
  const peers = Object.keys(manifest.peerDependencies ?? {}).filter(
    (name) => manifest.peerDependenciesMeta?.[name]?.optional !== true,
  );
  return [...Object.keys(manifest.dependencies ?? {}), ...peers];
};

const optionalDependencies = (manifest: PackageManifest): string[] => [
  ...Object.keys(manifest.optionalDependencies ?? {}),
  ...Object.keys(manifest.peerDependencies ?? {}).filter(
    (name) => manifest.peerDependenciesMeta?.[name]?.optional === true,
  ),
];

export const licenseViolations = (
  packageDir: string,
  reader: ClosureReader,
  allowed: ReadonlySet<string> = ALLOWED_LICENSES,
): LicenseViolation[] => {
  const violations: LicenseViolation[] = [];
  const visited = new Set<string>();

  const visit = (dir: string, parentChain: readonly string[]): void => {
    if (visited.has(dir)) return;
    visited.add(dir);
    const manifest = reader.manifestAt(dir);
    const chain = [...parentChain, idOf(manifest)];
    const license = declaredLicense(manifest);
    if (license === null || !isLicenseAllowed(license, allowed)) {
      violations.push({ kind: 'license', chain, license });
    }
    for (const dependency of requiredDependencies(manifest)) {
      const resolved = reader.resolve(dir, dependency);
      if (resolved === null) violations.push({ kind: 'unresolved', chain, dependency });
      else visit(resolved, chain);
    }
    for (const dependency of optionalDependencies(manifest)) {
      const resolved = reader.resolve(dir, dependency);
      if (resolved !== null) visit(resolved, chain);
    }
  };

  visit(packageDir, []);
  return violations;
};

export const describeViolation = (violation: LicenseViolation): string => {
  const path = violation.chain.join(' > ');
  return violation.kind === 'license'
    ? `${path}: license ${violation.license ?? '(none declared)'} is not on the allow-list`
    : `${path}: dependency ${violation.dependency} is not installed, so its license cannot be checked`;
};
