import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = join(import.meta.dirname, '..');
const committedDocument = join(repoRoot, 'packages/contract/openapi.json');
const committedSwiftDocument = join(repoRoot, 'apple/TaskoidKit/Sources/TaskoidAPI/openapi.json');

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const scratchCopies = (): { readonly file: string; readonly swiftFile: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'taskoid-openapi-swift-'));
  scratchDirs.push(dir);
  const file = join(dir, 'openapi.json');
  const swiftFile = join(dir, 'openapi-swift.json');
  copyFileSync(committedDocument, file);
  copyFileSync(committedSwiftDocument, swiftFile);
  return { file, swiftFile };
};

const runOpenApi = (file: string, swiftFile: string, ...args: readonly string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'scripts/openapi.ts', '--file', file, '--swift-file', swiftFile, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 20_000,
  });

describe('openapi drift check over the Swift-facing document', () => {
  it('passes on the committed documents', () => {
    const { file, swiftFile } = scratchCopies();
    const run = runOpenApi(file, swiftFile, '--check');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('OpenAPI drift check passed');
  }, 30_000);

  it('fails when one byte of the Swift-facing document changes and regenerates it', () => {
    const { file, swiftFile } = scratchCopies();
    const original = readFileSync(swiftFile, 'utf8');
    const index = original.indexOf('"openapi"') + 1;
    writeFileSync(swiftFile, `${original.slice(0, index)}O${original.slice(index + 1)}`);
    const stale = runOpenApi(file, swiftFile, '--check');
    expect(stale.status).not.toBe(0);
    expect(stale.stderr).toContain(`Swift-facing OpenAPI document drift (${swiftFile})`);
    expect(stale.stderr).toContain('run pnpm run openapi:generate');
    expect(stale.stderr).not.toContain(`OpenAPI document drift (${file})`);
    expect(runOpenApi(file, swiftFile).status).toBe(0);
    expect(readFileSync(swiftFile, 'utf8')).toBe(original);
  }, 30_000);
});
