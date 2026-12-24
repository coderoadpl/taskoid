import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

const CATALOGS: readonly string[] = [
  'apple/Apps/Localization/Localizable.xcstrings',
  'apple/Apps/SharedIntents/AppShortcuts.xcstrings',
];
const PACKAGE_WITHOUT_OWN_STRINGS = 'GRDB.build';

const catalogSchema = z.object({
  sourceLanguage: z.literal('en'),
  strings: z.record(
    z.string(),
    z.object({
      shouldTranslate: z.boolean().optional(),
      localizations: z
        .record(z.string(), z.object({ stringUnit: z.object({ state: z.string(), value: z.string() }) }))
        .optional(),
    }),
  ),
});

const emittedSchema = z.object({
  source: z.string(),
  tables: z.record(z.string(), z.array(z.object({ key: z.string() }))),
});

export type StringCatalog = z.infer<typeof catalogSchema>;

export const parseStringCatalog = (text: string): StringCatalog => catalogSchema.parse(JSON.parse(text));

const placeholders = (text: string): readonly string[] => {
  let next = 0;
  const formats = [...text.matchAll(/%(?:(\d+)\$)?(lld|@)/g)].map(([, position, type]) => {
    next += 1;
    return `${position ?? String(next)}:${type ?? ''}`;
  });
  const parameters = [...text.matchAll(/\$\{\w+\}/g)].map(([name]) => name);
  return [...formats, ...parameters].sort();
};

export const catalogProblems = (catalog: StringCatalog): string[] =>
  Object.entries(catalog.strings).flatMap(([key, entry]) => {
    if (entry.shouldTranslate === false) return [];
    const polish = entry.localizations?.pl?.stringUnit;
    if (polish === undefined || polish.value.trim() === '') return [`"${key}" has no Polish translation.`];
    if (polish.state !== 'translated') return [`"${key}" is marked ${polish.state} in Polish.`];
    const english = entry.localizations?.en?.stringUnit.value ?? key;
    return placeholders(english).join() === placeholders(polish.value).join()
      ? []
      : [`"${key}" has different placeholders in Polish: "${polish.value}".`];
  });

const emittedFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.stringsdata') && !path.includes(PACKAGE_WITHOUT_OWN_STRINGS))
    .map((path) => join(directory, path));

export const emittedKeys = (derivedData: string): ReadonlySet<string> =>
  new Set(
    emittedFiles(derivedData)
      .map((path) => emittedSchema.parse(JSON.parse(readFileSync(path, 'utf8'))))
      .filter(({ source }) => existsSync(source) && !source.includes('Tests/'))
      .flatMap(({ tables }) => (tables.Localizable ?? []).map(({ key }) => key)),
  );

export const missingKeyProblems = (catalog: StringCatalog, keys: ReadonlySet<string>): string[] =>
  [...keys].filter((key) => !(key in catalog.strings)).map((key) => `"${key}" is used in Swift but is not in the string catalogue.`);

const runCli = (derivedData: string | undefined): void => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const catalogs = CATALOGS.map((path) => parseStringCatalog(readFileSync(join(repoRoot, path), 'utf8')));
  const strings = catalogs[0];
  const problems = catalogs.flatMap(catalogProblems);
  let checked = 0;
  if (derivedData !== undefined && strings !== undefined) {
    const keys = emittedKeys(derivedData);
    checked = keys.size;
    if (checked === 0) problems.push(`${derivedData} holds no compiler-emitted string keys.`);
    problems.push(...missingKeyProblems(strings, keys));
  }
  if (problems.length > 0) {
    process.stderr.write(
      `apple-localization-check: ${String(problems.length)} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`apple-localization-check: OK, ${String(checked)} compiled key(s) in the catalogue, Polish complete.\n`);
};

const entryPath = process.argv[1];
if (
  entryPath !== undefined &&
  existsSync(entryPath) &&
  realpathSync(entryPath) === realpathSync(fileURLToPath(import.meta.url))
) {
  runCli(process.argv[2]);
}
