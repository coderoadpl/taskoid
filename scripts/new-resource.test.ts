import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  ResourceNameError,
  deriveNames,
  generateResource,
  validateResourceName,
} from './new-resource.js';

const demoRoot = join(import.meta.dirname, '..');

vi.mock('@taskoid/domain', (importOriginal) => importOriginal());

class ExitCalled extends Error {
  constructor(readonly code: string | number | null | undefined) {
    super('process.exit');
  }
}

const runEntry = async (args: string[]): Promise<{ status: string | number | null | undefined; stdout: string; stderr: string }> => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const argv = process.argv;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => stdout.push(String(chunk)) > 0);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => stderr.push(String(chunk)) > 0);
  vi.spyOn(process, 'exit').mockImplementation((code) => { throw new ExitCalled(code); });
  process.argv = [process.execPath, join(demoRoot, 'scripts/new-resource.ts'), ...args];
  try {
    vi.resetModules();
    await import('./new-resource.js');
    return { status: 0, stdout: stdout.join(''), stderr: stderr.join('') };
  } catch (error) {
    if (error instanceof ExitCalled) return { status: error.code, stdout: stdout.join(''), stderr: stderr.join('') };
    throw error;
  } finally {
    process.argv = argv;
    vi.restoreAllMocks();
  }
};

let sandbox: string;

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'new-resource-'));
});

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

const parses = (fileName: string, contents: string): readonly ts.Diagnostic[] => {
  const result = ts.transpileModule(contents, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      ...(fileName.endsWith('.tsx') ? { jsx: ts.JsxEmit.Preserve } : {}),
    },
  });
  return result.diagnostics ?? [];
};

describe('deriveNames', () => {
  it('derives every case form of a single-word name', () => {
    expect(deriveNames('note')).toEqual({
      singularKebab: 'note',
      pluralKebab: 'notes',
      singularPascal: 'Note',
      pluralPascal: 'Notes',
      singularCamel: 'note',
      pluralCamel: 'notes',
      singularSnake: 'note',
      pluralSnake: 'notes',
    });
  });

  it('pluralizes the last word and casing of a multi-word name', () => {
    expect(deriveNames('blog-post')).toEqual({
      singularKebab: 'blog-post',
      pluralKebab: 'blog-posts',
      singularPascal: 'BlogPost',
      pluralPascal: 'BlogPosts',
      singularCamel: 'blogPost',
      pluralCamel: 'blogPosts',
      singularSnake: 'blog_post',
      pluralSnake: 'blog_posts',
    });
  });

  it('applies English pluralization rules', () => {
    expect(deriveNames('category').pluralKebab).toBe('categories');
    expect(deriveNames('box').pluralKebab).toBe('boxes');
    expect(deriveNames('dish').pluralKebab).toBe('dishes');
    expect(deriveNames('gizmo').pluralKebab).toBe('gizmos');
  });
});

describe('validateResourceName', () => {
  it('rejects non-kebab, empty and boundary-dashed names', () => {
    for (const bad of ['Note', 'blog_post', 'blog post', '', '-note', 'note-', '1note', 'note--x']) {
      expect(() => validateResourceName(bad)).toThrow(ResourceNameError);
    }
  });

  it('accepts singular kebab-case names', () => {
    expect(() => validateResourceName('note')).not.toThrow();
    expect(() => validateResourceName('blog-post')).not.toThrow();
  });
});

describe('generateResource', () => {
  it('renders every generated file with valid, fully-substituted TypeScript', () => {
    const result = generateResource({ publicIdPrefix: 'cmt', name: 'blog-post', outDir: sandbox, repoRoot: sandbox });

    expect(result.files.map((file) => file.path)).toEqual([
      'packages/domain/src/blog-post.ts',
      'packages/contract/src/blog-post.ts',
      'server/core/usecases/blog-posts.ts',
      'server/core/usecases/blog-posts.test.ts',
      'server/adapters/db/blog-posts-repository.ts',
      'web/src/features/blog-posts/BlogPostsPage.tsx',
      'web/src/routes/blog-posts.tsx',
    ]);

    for (const file of result.files) {
      const written = readFileSync(join(sandbox, file.path), 'utf8');
      expect(written).toBe(file.contents);
      expect(written).not.toMatch(/__[A-Z_]+__/);
      const diagnostics = parses(file.path, written).filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      );
      expect(diagnostics, `${file.path} should parse without syntax errors`).toEqual([]);
      const source = ts.createSourceFile(file.path, written, ts.ScriptTarget.Latest);
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const specifier = statement.moduleSpecifier.text;
        if (/^@.*\/(?:domain|contract|client)$/.test(specifier)) {
          expect(specifier, file.path).toMatch(/^@taskoid\//);
        }
      }
    }

    expect(result.files[0]?.contents).toContain('export const blogPostSchema');
    expect(result.files[2]?.contents).toContain('export const listBlogPosts');
    // The use-case names its capability — type-forced against the closed union.
    expect(result.files[2]?.contents).toContain("authorizeTenant(ctx, 'blog-post:read')");
    expect(result.files[2]?.contents).toContain("authorizeTenant(ctx, 'blog-post:write')");
    expect(result.files[4]?.contents).toContain('createBlogPostRepository');

    const page = result.files.find((file) => file.path.endsWith('BlogPostsPage.tsx'))?.contents ?? '';
    expect(page).toContain('export const BlogPostsPage');
    expect(page).not.toMatch(/\/\*|\/\//);
    expect(result.checklist).toContain('pnpm run new:island -- blog-post');
    expect(result.checklist).toContain('docs/foundation/decisions/0005-client-application-state.md');
  });

  it('reconciles the two scaffolders: the checklist routes the rung-1 core through new:island', () => {
    const { checklist } = generateResource({ publicIdPrefix: 'cmt',
      name: 'diary-entry',
      outDir: sandbox,
      repoRoot: sandbox,
      dryRun: true,
    });
    expect(checklist).toContain('RUNG-1 CORE');
    expect(checklist).toContain('no opt-outs');
    expect(checklist).toContain('pnpm run new:island -- diary-entry');
    expect(checklist).toContain('diaryEntrySelectors.list');
    expect(checklist).toContain('actions.diaryEntries');
  });

  it('ships executable authorization, validation, pure-plan and dry-run tests', () => {
    const { files } = generateResource({ publicIdPrefix: 'cmt',
      name: 'memo',
      outDir: sandbox,
      repoRoot: sandbox,
      dryRun: true,
    });
    const usecaseTest = files.find((file) => file.path.endsWith('memos.test.ts'))?.contents ?? '';
    expect(usecaseTest).toContain("it.each(['owner', 'admin', null] as const)");
    expect(usecaseTest).toContain('authorizes before validation, planning or repository access');
    expect(usecaseTest).toContain('rejects invalid input without applying');
    expect(usecaseTest).toContain('isolates list reads by tenant');
    expect(usecaseTest).toContain('dry-run returns the plan without applying or consuming a key');
    expect(usecaseTest).toContain('plans a pure ChangeSet');
    expect(usecaseTest).not.toContain('it.todo(');
    const usecase = files.find((file) => file.path.endsWith('/memos.ts'))?.contents ?? '';
    expect(usecase).toContain('export const planMemo');
    expect(usecase).toContain('executePlan(plan.value, request,');
    expect(usecase).toContain('deps.memos.apply');
    const repository = files.find((file) => file.path.endsWith('memos-repository.ts'))?.contents ?? '';
    expect(repository).toContain('applyWrite(db, plan, sql');
    expect(repository).toContain('INSERT INTO memos');
    expect(repository).toContain('eligible');
  });

  it('routes the generated CLI add snippet through the parseArgs + zod funnel', () => {
    const { checklist } = generateResource({ publicIdPrefix: 'cmt',
      name: 'gadget',
      outDir: sandbox,
      repoRoot: sandbox,
      dryRun: true,
    });
    expect(checklist).toContain('parseArgs(gadgetCreateInputSchema, { title: titleWords.join(\' \') }, ctx.output)');
    expect(checklist).toContain("10. CLI — packages/cli/src/program.ts");
    expect(checklist).toContain('pnpm run cli:goldens:update');
    expect(checklist).toContain('if (input === undefined) return;');
    expect(checklist).toContain('add:     gadgetCreateInputSchema,');
  });

  it('generates the v1 cursor contract through every list consumer', () => {
    const { checklist, files } = generateResource({ publicIdPrefix: 'cmt', name: 'invoice', outDir: sandbox, repoRoot: sandbox, dryRun: true });
    expect(checklist).toContain("invoices: { method: 'GET', path: '/api/v1/invoices',");
    expect(checklist).toContain("invoicesCreate: { method: 'POST', path: '/api/v1/invoices',");
    expect(checklist).not.toContain("path: '/api/invoices'");
    expect(checklist).toContain('invoicesListQuerySchema = pageQuerySchema');
    expect(checklist).toContain('invoicesListOutputSchema = pageSchema(invoiceWireSchema)');
    expect(checklist).toContain('default 50, max 200');
    expect(checklist).toContain('listPageByTenant(tenantId: string, page: PageRequest): Promise<Page<Invoice>>');
    expect(checklist).toContain("invoicesListQuerySchema.safeParse({ cursor: c.req.query('cursor'), limit: c.req.query('limit') })");
    expect(checklist).toContain("listInvoices(ctxOf(c.get('identity')), page.data, deps)");
    expect(checklist).toContain('items: result.value.items.map(invoiceToWire), nextCursor: result.value.next === null ? null : encodeCursor(result.value.next)');
    expect(checklist).toContain('8d. TYPE-FORCED — packages/client/src/route-tags.test.ts');
    expect(checklist).toContain("tasksCreate: 'addTask',");
    expect(checklist).toContain("invoices: 'listInvoices',");
    expect(checklist).toContain("invoicesCreate: 'addInvoice',");
    expect(checklist).toContain('listInvoices: (query: PageQuery = {}, signal?: AbortSignal)');
    expect(checklist).toContain('API_ROUTES.invoices.path + pageQueryString(query)');
    expect(checklist).toContain('queryKey: invoicesScopes.page(cursor)');
    expect(checklist).toContain('api.listInvoices(cursor === undefined ? {} : { cursor }, signal)');
    expect(checklist).toContain('collectPages((cursor) => ctx.api.listInvoices(cursor === undefined ? {} : { cursor }))');
    expect(checklist).toContain('data.items.map');
    expect(checklist).not.toContain('Promise<Invoice[]>');
    const repository = files.find((file) => file.path.endsWith('invoices-repository.ts'))?.contents ?? '';
    expect(repository).toContain('listPageByTenant: async (tenantId, page)');
    expect(repository).toContain('or(gt(invoices.createdAt, createdAt), and(eq(invoices.createdAt, createdAt), gt(invoices.id, key.id)))');
    expect(repository).toContain('and(eq(invoices.tenantId, tenantId), after(page.after))');
    expect(repository).toContain('.orderBy(asc(invoices.createdAt), asc(invoices.id))');
    expect(repository).toContain('.limit(page.limit + 1)');
    expect(repository).toContain('.slice(0, page.limit)');
    expect(repository).toContain('next: rows.length > page.limit && last !== undefined ? { createdAt: last.createdAt, id: last.id } : null');
    expect(repository).not.toContain('.offset(');
    const usecase = files.find((file) => file.path.endsWith('usecases/invoices.ts'))?.contents ?? '';
    expect(usecase).toContain('page: PageRequest');
    expect(usecase).toContain('Promise<Result<Page<Invoice>, AppError>>');
    expect(usecase).toContain('listPageByTenant(scope.value, page)');
    const page = files.find((file) => file.path.endsWith('InvoicesPage.tsx'))?.contents ?? '';
    expect(checklist).toContain('invoices: (cursor?: string) => invoicesQuery(apiClient, cursor)');
    expect(page).toContain('listQuery.data.items.map');
    expect(page).toContain('useState<readonly string[]>([])');
    expect(page).toContain('useQuery(actions.invoices(pageCursors.at(-1)))');
    expect(page).toContain('listQuery.data?.nextCursor');
    expect(page).toContain('disabled={!nextCursor}');
    expect(page).toContain('setPageCursors([...pageCursors, nextCursor])');
    expect(page).toContain('setPageCursors(pageCursors.slice(0, -1))');
    expect(page).not.toContain('listQuery.data.invoices');
  });

  it.each(['cursor', 'title', 'page-cursor'])('keeps the page locals free of collisions for the resource name %s', (name) => {
    const { files } = generateResource({ publicIdPrefix: 'cmt', name, outDir: sandbox, repoRoot: sandbox, dryRun: true });
    const page = files.find((file) => file.path.endsWith('Page.tsx'))?.contents ?? '';
    const declared = [...page.matchAll(/const (?:\[\s*(\w+),\s*(\w+)\s*\]|(\w+))\s*=/g)].flatMap((match) =>
      match.slice(1).filter((binding): binding is string => binding !== undefined),
    );
    expect(declared.length).toBeGreaterThan(0);
    expect(new Set(declared).size).toBe(declared.length);
  });

  it('emits a checklist that ends with the verification ritual and stays RED', () => {
    const { checklist } = generateResource({ publicIdPrefix: 'cmt',
      name: 'gadget',
      outDir: sandbox,
      repoRoot: sandbox,
      dryRun: true,
    });
    expect(checklist).toContain('pnpm run check` will stay RED');
    expect(checklist).toContain('write core tests before wiring the UI');
    expect(checklist).toContain('pnpm run check && pnpm run smoke');
    expect(checklist).toContain("path: '/api/v1/gadgets'");
    // The authorization step is part of the type-forced RED chain.
    expect(checklist).toContain('AUTHORIZATION');
    expect(checklist).toContain("'gadget:read'");
    expect(checklist).toContain("'gadget:write'");
  });

  it('tells authors to give the new table a uuid key and timestamptz columns', () => {
    const { checklist, files } = generateResource({ publicIdPrefix: 'cmt',
      name: 'gadget',
      outDir: sandbox,
      repoRoot: sandbox,
      dryRun: true,
    });
    expect(checklist).toContain("id: uuid('id').primaryKey(),");
    expect(checklist).toContain("createdAt: timestamp('created_at', { withTimezone: true }).notNull(),");
    expect(checklist).not.toMatch(/text\('(id|created_at)'\)/);
    const domain = files.find((file) => file.path === 'packages/domain/src/gadget.ts')?.contents ?? '';
    expect(domain).toContain('id: z.uuid(),');
    const repository = files.find((file) => file.path === 'server/adapters/db/gadgets-repository.ts')?.contents ?? '';
    expect(repository).toContain('createdAt: row.createdAt.toISOString()');
  });

  it('uses workspace adapter imports and the authenticated web layout', () => {
    const { checklist } = generateResource({ publicIdPrefix: 'cmt',
      name: 'workspace-note',
      outDir: sandbox,
      repoRoot: sandbox,
      dryRun: true,
    });
    expect(checklist).toContain("from '#adapters/db/workspace-notes-repository.js'");
    expect(checklist).toContain("listWorkspaceNotes(ctxOf(c.get('identity')), page.data, deps)");
    expect(checklist).toContain("addWorkspaceNote(ctxOf(c.get('identity')), parsed.data, deps, request.value, (data) => storedResponse(c.req, ok(data)))");
    expect(checklist).not.toContain('#server/');
    expect(checklist).toContain('getParentRoute: () => appLayoutRoute');
    expect(checklist).toContain('appLayoutRoute.addChildren([');
    expect(checklist).toContain('/app/workspace-notes');
    expect(checklist).toContain('docs/foundation/decisions/0005-client-application-state.md');
    const webMain = readFileSync(join(demoRoot, 'web/src/main.tsx'), 'utf8');
    expect(webMain).toContain('const router = createRouter({');
    expect(webMain).toContain('appLayoutRoute.addChildren([');
  });

  it.each(['', 'xyz', 'CMT', 'zz', 'cmtt'])('rejects missing, malformed or unregistered public-id prefix %s', (publicIdPrefix) => {
    expect(() => generateResource({ name: 'unregistered', publicIdPrefix, outDir: sandbox, repoRoot: sandbox, dryRun: true })).toThrow('registered public-id');
  });
  it('generates WorkLog with its registered two-letter public-id prefix', () => {
    const { files } = generateResource({ name: 'work-log', publicIdPrefix: 'wl', outDir: sandbox, repoRoot: sandbox, dryRun: true });
    const contract = files.find((file) => file.path === 'packages/contract/src/work-log.ts')?.contents ?? '';
    expect(contract).toContain("encodePublicId('wl', workLog.id)");
    expect(contract).toContain('id: z.string().regex(/^wl_');
    const test = files.find((file) => file.path.endsWith('work-logs.test.ts'))?.contents ?? '';
    expect(test).toContain('expect.stringMatching(/^wl_/)');
    expect(test).toContain("decodePublicId('wl', result.value.audit[0]?.entityId)");
  });
  it('generates public ids in wire results, audit entries, dry-run diffs and receipt inputs', () => {
    const { files } = generateResource({ name: 'annotation', publicIdPrefix: 'cmt', outDir: sandbox, repoRoot: sandbox, dryRun: true });
    const contract = files.find((file) => file.path === 'packages/contract/src/annotation.ts')?.contents ?? '';
    expect(contract).toContain("encodePublicId('cmt', annotation.id)");
    expect(contract).toContain('id: z.string().regex(/^cmt_');
    const usecase = files.find((file) => file.path === 'server/core/usecases/annotations.ts')?.contents ?? '';
    expect(usecase).toContain('entityId: annotationToWire(annotation).id');
    expect(usecase).toContain('(annotation) => ({ annotation: annotationToWire(annotation) })');
    expect(usecase).toContain('auditId: deps.ids.nextId()');
    expect(usecase).toContain('serialize, deps.annotations.apply');
    const test = files.find((file) => file.path.endsWith('annotations.test.ts'))?.contents ?? '';
    expect(test).toContain('expect.stringMatching(/^cmt_/)');
    expect(test).toContain("decodePublicId('cmt', result.value.audit[0]?.entityId)");
  });
  it.each([
    { name: 'annotation', prefix: 'cmt', separator: [] },
    { name: 'annotation', prefix: 'cmt', separator: ['--'] },
    { name: 'agent-run', prefix: 'wl', separator: [] },
    { name: 'agent-run', prefix: 'wl', separator: ['--'] },
  ])('accepts the documented CLI prefix $prefix for $name with separator $separator', async ({ name, prefix, separator }) => {
    const result = await runEntry([...separator, name, '--prefix', prefix, '--dry-run']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`packages/contract/src/${name}.ts`);
  });
  it('refuses CLI generation without an explicit public-id prefix', async () => {
    const result = await runEntry(['annotation', '--dry-run']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--prefix <registered-prefix>');
  });
  it('runs as a real tsx process through the package script entry', async () => {
    const { stdout } = await promisify(execFile)(join(demoRoot, 'node_modules', '.bin', 'tsx'), ['scripts/new-resource.ts', 'annotation', '--prefix', 'cmt', '--dry-run'], {
      cwd: demoRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(stdout).toContain('packages/contract/src/annotation.ts');
  }, 35_000);
  it('does not write files in dry-run mode', () => {
    generateResource({ publicIdPrefix: 'cmt', name: 'sprocket', outDir: sandbox, repoRoot: sandbox, dryRun: true });
    expect(() => readFileSync(join(sandbox, 'packages/domain/src/sprocket.ts'), 'utf8')).toThrow();
  });

  it('refuses reserved names that collide with existing resources', () => {
    expect(() => generateResource({ publicIdPrefix: 'cmt', name: 'todo', outDir: sandbox, repoRoot: demoRoot })).toThrow(
      ResourceNameError,
    );
  });

  it('refuses to overwrite an existing file', () => {
    const collidingRoot = mkdtempSync(join(tmpdir(), 'new-resource-collide-'));
    try {
      const domainFile = join(collidingRoot, 'packages/domain/src/widget.ts');
      mkdirSync(dirname(domainFile), { recursive: true });
      writeFileSync(domainFile, 'export const widgetSchema = 1;\n');
      expect(() =>
        generateResource({ publicIdPrefix: 'cmt', name: 'widget', outDir: collidingRoot, repoRoot: collidingRoot }),
      ).toThrow(ResourceNameError);
    } finally {
      rmSync(collidingRoot, { recursive: true, force: true });
    }
  });
});
