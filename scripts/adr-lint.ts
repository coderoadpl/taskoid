import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export interface AdrLintInput {
  readonly repoRoot: string;
  readonly decisionsDir: string;
  readonly foundationDir: string;
}

const INDEX_FILE = 'README.md';
const ADR_FILE = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const LINK = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const OFF_TREE = /^(https?:|mailto:|tel:|\/\/)/;

const withoutFences = (markdown: string): string => markdown.replace(/```[\s\S]*?```/g, '');

const paragraphStartingWith = (markdown: string, label: string): string | undefined => {
  const paragraphs = withoutFences(markdown).split(/\n\s*\n/);
  return paragraphs.map((paragraph) => paragraph.trim()).find((paragraph) => paragraph.startsWith(`${label}: `));
};

const linkTargets = (text: string): string[] =>
  [...text.matchAll(LINK)].map((match) => match[1] ?? '').filter((target) => target.length > 0);

const githubHeadingSlug = (heading: string): string =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');

const headingAnchors = (markdown: string): Set<string> => {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const match of withoutFences(markdown).matchAll(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm)) {
    const base = githubHeadingSlug(match[1] ?? '');
    const repeats = seen.get(base) ?? 0;
    seen.set(base, repeats + 1);
    anchors.add(repeats === 0 ? base : `${base}-${repeats}`);
  }
  return anchors;
};

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

const amendsProblems = (repoRoot: string, rel: string, amends: string, foundationRoot: string): string[] => {
  const targets = linkTargets(amends);
  if (targets.length === 0) {
    return [`[adr] ${rel}: the Amends line names no link — link the foundation ADR or architecture section it amends.`];
  }
  const problems: string[] = [];
  for (const target of targets) {
    const [path = '', anchor] = target.split('#');
    const resolved = OFF_TREE.test(target) || path === '' ? '' : resolve(dirname(join(repoRoot, rel)), path);
    if (!resolved.startsWith(`${foundationRoot}${sep}`)) {
      problems.push(
        `[adr] ${rel}: Amends link "${target}" does not point into ${relative(repoRoot, foundationRoot)}/ — ` +
          `an ADR amends a foundation rule, so link the foundation document that states it.`,
      );
      continue;
    }
    if (!isFile(resolved)) {
      problems.push(`[adr] ${rel}: Amends link "${target}" points at a missing file.`);
      continue;
    }
    if (anchor !== undefined && !headingAnchors(readFileSync(resolved, 'utf8')).has(anchor)) {
      problems.push(`[adr] ${rel}: Amends link "${target}" names a heading anchor the target does not have.`);
    }
  }
  return problems;
};

export const lintAdrs = ({ repoRoot, decisionsDir, foundationDir }: AdrLintInput): string[] => {
  const decisionsRoot = join(repoRoot, decisionsDir);
  const foundationRoot = resolve(repoRoot, foundationDir);
  if (!existsSync(decisionsRoot)) {
    return [`[adr] ${decisionsDir}/ is missing — the Taskoid ADR series lives there.`];
  }

  const problems: string[] = [];
  const indexPath = join(decisionsRoot, INDEX_FILE);
  const indexed = isFile(indexPath)
    ? new Set(linkTargets(readFileSync(indexPath, 'utf8')).map((target) => resolve(decisionsRoot, target.split('#')[0] ?? '')))
    : undefined;
  if (indexed === undefined) {
    problems.push(`[adr] ${join(decisionsDir, INDEX_FILE)} is missing — it indexes every ADR.`);
  }

  const filesByNumber = new Map<string, string[]>();
  const adrNames = readdirSync(decisionsRoot).filter((name) => name.endsWith('.md') && name !== INDEX_FILE);
  for (const name of adrNames) {
    const rel = join(decisionsDir, name);
    const number = ADR_FILE.exec(name)?.[1];
    if (number === undefined) {
      problems.push(`[adr] ${rel}: ADR file names follow NNNN-kebab-title.md.`);
    } else {
      filesByNumber.set(number, [...(filesByNumber.get(number) ?? []), name]);
    }

    const text = readFileSync(join(decisionsRoot, name), 'utf8');
    if (paragraphStartingWith(text, 'Status') === undefined) {
      problems.push(`[adr] ${rel}: no "Status: …" line — state whether the decision is accepted and when.`);
    }
    const amends = paragraphStartingWith(text, 'Amends');
    if (amends === undefined) {
      problems.push(`[adr] ${rel}: no "Amends: …" line — name the foundation rule this ADR amends.`);
    } else {
      problems.push(...amendsProblems(repoRoot, rel, amends, foundationRoot));
    }
    if (indexed !== undefined && !indexed.has(join(decisionsRoot, name))) {
      problems.push(`[adr] ${rel} is not linked from ${join(decisionsDir, INDEX_FILE)} — add it to the index.`);
    }
  }

  for (const [number, names] of filesByNumber) {
    if (names.length > 1) {
      problems.push(`[adr] ADR number ${number} is used by ${names.join(', ')} — numbers are unique.`);
    }
  }

  return problems;
};
