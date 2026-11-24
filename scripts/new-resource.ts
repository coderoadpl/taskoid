import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PUBLIC_ID_PREFIXES } from '@taskoid/domain';

/**
 * Resource scaffolder — the mechanical form of the 12-step "adding a resource"
 * chain in demo/CLAUDE.md. It GENERATES the files a resource owns outright and
 * prints an ordered checklist for the shared files that must be EDITED by hand,
 * each with its anchor line and a ready-to-paste snippet. Generated edits to
 * shared files rot; the type system is left to enforce completion instead, so
 * `pnpm run check` stays RED through the type-forced steps. Three steps are not
 * type-forced (server-route registration against API_PATHS, CLI command,
 * web-route registration) — the printed checklist, not the compiler,
 * guarantees those.
 */

export interface ResourceNames {
  singularKebab: string;
  pluralKebab: string;
  singularPascal: string;
  pluralPascal: string;
  singularCamel: string;
  pluralCamel: string;
  singularSnake: string;
  pluralSnake: string;
}

export class ResourceNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResourceNameError';
  }
}

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Names that already exist in the reference tree or are otherwise reserved. */
const RESERVED = new Set(['todo', 'tenant', 'health', 'me', 'auth', 'member', 'identity']);

export const validateResourceName = (name: string): void => {
  if (name.length === 0) throw new ResourceNameError('Resource name is required.');
  if (!KEBAB.test(name)) {
    throw new ResourceNameError(
      `Invalid resource name "${name}": use a singular kebab-case name (e.g. "note", "blog-post").`,
    );
  }
};

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const pluralizeWord = (word: string): string => {
  if (/(?:s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
};

const toPascal = (words: readonly string[]): string => words.map(capitalize).join('');
const toCamel = (words: readonly string[]): string =>
  words.map((word, index) => (index === 0 ? word : capitalize(word))).join('');
const toSnake = (words: readonly string[]): string => words.join('_');

export const deriveNames = (name: string): ResourceNames => {
  validateResourceName(name);
  const singularWords = name.split('-');
  const last = singularWords[singularWords.length - 1] ?? name;
  const pluralWords = [...singularWords.slice(0, -1), pluralizeWord(last)];
  return {
    singularKebab: singularWords.join('-'),
    pluralKebab: pluralWords.join('-'),
    singularPascal: toPascal(singularWords),
    pluralPascal: toPascal(pluralWords),
    singularCamel: toCamel(singularWords),
    pluralCamel: toCamel(pluralWords),
    singularSnake: toSnake(singularWords),
    pluralSnake: toSnake(pluralWords),
  };
};

const TEMPLATES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'templates');

const TOKENS: readonly (keyof ResourceNames)[] = [
  'singularKebab',
  'pluralKebab',
  'singularPascal',
  'pluralPascal',
  'singularCamel',
  'pluralCamel',
  'singularSnake',
  'pluralSnake',
];

const TOKEN_PLACEHOLDER: Record<keyof ResourceNames, string> = {
  singularKebab: '__SINGULAR_KEBAB__',
  pluralKebab: '__PLURAL_KEBAB__',
  singularPascal: '__SINGULAR_PASCAL__',
  pluralPascal: '__PLURAL_PASCAL__',
  singularCamel: '__SINGULAR_CAMEL__',
  pluralCamel: '__PLURAL_CAMEL__',
  singularSnake: '__SINGULAR_SNAKE__',
  pluralSnake: '__PLURAL_SNAKE__',
};

const render = (template: string, names: ResourceNames): string => {
  let output = template;
  for (const token of TOKENS) {
    output = output.split(TOKEN_PLACEHOLDER[token]).join(names[token]);
  }
  return output;
};

/**
 * Read a template from scripts/templates and substitute every name token.
 * Exported so sibling scaffolders (new-island) reuse one render + token set
 * instead of re-implementing the placeholder machinery.
 */
export const renderTemplateFile = (templateFile: string, names: ResourceNames): string =>
  render(readFileSync(join(TEMPLATES_DIR, templateFile), 'utf8'), names);

export interface GeneratedFile {
  /** Path relative to the repo/output root. */
  path: string;
  contents: string;
}

const planFiles = (names: ResourceNames, publicIdPrefix: string): GeneratedFile[] => {
  const fromTemplate = (templateFile: string, path: string): GeneratedFile => ({
    path,
    contents: renderTemplateFile(templateFile, names).replaceAll('__PUBLIC_ID_PREFIX__', publicIdPrefix),
  });
  return [
    fromTemplate('domain.ts.tpl', `packages/domain/src/${names.singularKebab}.ts`),
    fromTemplate('contract.ts.tpl', `packages/contract/src/${names.singularKebab}.ts`),
    fromTemplate('usecase.ts.tpl', `server/core/usecases/${names.pluralKebab}.ts`),
    fromTemplate('usecase.test.ts.tpl', `server/core/usecases/${names.pluralKebab}.test.ts`),
    fromTemplate('repository.ts.tpl', `server/adapters/db/${names.pluralKebab}-repository.ts`),
    fromTemplate(
      'page.tsx.tpl',
      `web/src/features/${names.pluralKebab}/${names.pluralPascal}Page.tsx`,
    ),
    fromTemplate('route.tsx.tpl', `web/src/routes/${names.pluralKebab}.tsx`),
  ];
};

export interface GenerateOptions {
  name: string;
  publicIdPrefix: string;
  /** Base directory the generated files are written into. */
  outDir: string;
  /** Directory checked for collisions with an existing resource of this name. */
  repoRoot: string;
  /** When true, plan and return files without writing them. */
  dryRun?: boolean;
}

export interface GenerateResult {
  names: ResourceNames;
  files: GeneratedFile[];
  checklist: string;
}

export const generateResource = (options: GenerateOptions): GenerateResult => {
  const names = deriveNames(options.name);

  if (RESERVED.has(names.singularKebab)) {
    throw new ResourceNameError(`Resource "${names.singularKebab}" is reserved or already exists.`);
  }

  if (!PUBLIC_ID_PREFIXES.some((prefix) => prefix === options.publicIdPrefix)) {
    throw new ResourceNameError('A registered public-id prefix is required; add it to packages/domain/src/public-id.ts first.');
  }
  const files = planFiles(names, options.publicIdPrefix);

  for (const file of files) {
    if (existsSync(join(options.repoRoot, file.path))) {
      throw new ResourceNameError(
        `Refusing to overwrite existing file: ${file.path}. Pick a different name.`,
      );
    }
  }

  if (!options.dryRun) {
    for (const file of files) {
      const target = join(options.outDir, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.contents);
    }
  }

  return { names, files, checklist: buildChecklist(names, files) };
};

const buildChecklist = (names: ResourceNames, files: GeneratedFile[]): string => {
  const n = names;
  const generated = files.map((file) => `  + ${file.path}`).join('\n');
  return `
Scaffolded resource "${n.singularKebab}". Generated files (owned by this resource):
${generated}

These GENERATED files already participate in typecheck and import symbols that do
not exist yet, so \`pnpm run check\` will stay RED through the type-forced steps
below. Three steps are NOT type-forced — the server route registration (7,
wired by hand against API_PATHS with no parity check), the CLI command (10)
and the web route registration (12) all typecheck while unwired — so finish
the whole list; the checklist, not the compiler, guarantees those three.
Work top to bottom — this is the 12-step chain from demo/CLAUDE.md:

1. DOMAIN — packages/domain/src/index.ts
   anchor:  export * from './todo.js';
   add:     export * from './${n.singularKebab}.js';
   Keep the resource's public-id prefix registered in packages/domain/src/public-id.ts.

2. CONTRACT — packages/contract/src/routes.ts
   2a. Export the generated wire mapper from packages/contract/src/index.ts:
         export * from './${n.singularKebab}.js';
       In routes.ts import ${n.singularCamel}WireSchema from './${n.singularKebab}.js'
       and new${n.singularPascal}Schema from '@taskoid/domain'.
   2b. anchor:  export const todoCreateOutputSchema = z.object({
       Reuse pageQuerySchema/pageSchema from ./pagination.js (default 50, max 200).
       add (near the task schemas):
         export const ${n.pluralCamel}ListQuerySchema = pageQuerySchema;
         export const ${n.pluralCamel}ListOutputSchema = pageSchema(${n.singularCamel}WireSchema);
         export const ${n.singularCamel}CreateInputSchema = new${n.singularPascal}Schema;
         export const ${n.singularCamel}CreateOutputSchema = z.object({
           ${n.singularCamel}: ${n.singularCamel}WireSchema,
         });
   2c. anchor:  todosCreate: { method: 'POST', path: '/api/todos' },
       add:     ${n.pluralCamel}: { method: 'GET', path: '/api/v1/${n.pluralKebab}',
                  contract: { output: ${n.pluralCamel}ListOutputSchema, query: pageQueryInputSchema, response: 'envelope',
                    errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal'] } },
                ${n.pluralCamel}Create: { method: 'POST', path: '/api/v1/${n.pluralKebab}',
                  contract: { input: ${n.singularCamel}CreateInputSchema, output: z.union([${n.singularCamel}CreateOutputSchema, dryRunSchema(${n.singularCamel}CreateOutputSchema)]),
                    query: writeQuerySchema, response: 'envelope',
                    errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused', 'conflict'] } },
       Reuse dryRunSchema/writeQuerySchema and pageQueryInputSchema. Register this write's
       { input, action, table } fixture in the registry replay/dry-run corpus and run pnpm run openapi:generate.
   2d. anchor:  todos: API_ROUTES.todos.path,      (the API_PATHS block)
       add:     ${n.pluralCamel}: API_ROUTES.${n.pluralCamel}.path,

3. PORT — server/core/ports.ts
   3a. anchor:  from '@taskoid/domain';      (the existing type import)
       add ${n.singularPascal} to the imported types (Page, PageRequest, AppError and Result are already imported; PlannedWrite and AppliedWrite come from ./write.js).
   3b. anchor:  export interface TodoRepository {
       add above/below it:
         export interface ${n.singularPascal}Repository {
           listPageByTenant(tenantId: string, page: PageRequest): Promise<Page<${n.singularPascal}>>;
           apply(changeSet: PlannedWrite<${n.singularPascal}>): Promise<Result<AppliedWrite, AppError>>;
         }

4. USE-CASE INDEX — server/core/index.ts
   4a. anchor:  export * from './usecases/todos.js';
       add:     export * from './usecases/${n.pluralKebab}.js';
   4b. AUTHORIZATION — packages/domain/src/authorization.ts
       The generated use-cases call authorizeTenant(ctx, '${n.singularKebab}:read' |
       '${n.singularKebab}:write'). Those capabilities are not in the Capability
       union yet, so \`check\` stays RED (type-forced) until you name them and
       decide their grants — default-deny, no wildcard.
       anchor:  'todo:read',                 (the CAPABILITIES array)
       add:     '${n.singularKebab}:read',
                '${n.singularKebab}:write',
       anchor:  'todo:read': ['owner', 'admin', 'member'],   (the GRANTS table)
       add:     '${n.singularKebab}:read': ['owner', 'admin', 'member'],
                '${n.singularKebab}:write': ['owner', 'admin', 'member'],
       Baseline above = collaborative (staff owner+admin + member read+write),
       matching the generated tests. For a staff-only aggregate, grant only
       ['owner', 'admin'] and flip the member test in the generated test file to
       assert a 'forbidden' denial. (owner and admin are distinct principals since
       FR-8; an owner-only aggregate would grant just ['owner'].)
   (The use-case + its test skeleton are already generated. The three authorization
    outcomes — staff allowed, member per policy, tenant-less denied — ship as REAL
    tests (RED until wired), alongside pure-plan, dry-run and validation tests in
    server/core/usecases/${n.pluralKebab}.test.ts. Add resource-specific invariants
    before wiring the UI.)

5. ADAPTER SCHEMA — server/adapters/db/app-schema.ts
   anchor:  export const todos = pgTable(
   add a sibling table:
     export const ${n.pluralCamel} = pgTable(
       '${n.pluralSnake}',
       {
         id: uuid('id').primaryKey(),
         tenantId: text('tenant_id')
           .notNull()
           .references(() => tenants.id, { onDelete: 'cascade' }),
         title: text('title').notNull(),
         createdBy: text('created_by').notNull(),
         createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
       },
       (table) => [
         index('${n.pluralSnake}_tenantId_createdAt_id_idx').on(table.tenantId, table.createdAt, table.id),
       ],
     );
   New tables take a uuid primary key and timestamptz columns
   (docs/foundation/architecture.md); tenant_id stays text because tenants is
   grandfathered.
   Then generate + apply the migration:
     pnpm run db:generate && pnpm run db:migrate
   (The generated adapter repository — server/adapters/db/${n.pluralKebab}-repository.ts —
    is already written; it imports this table from ./schema.js.)

6. COMPOSITION — server/app/composition.ts
   6a. anchor:  createTodoRepository,        (the '#adapters/db/repositories.js' import)
       Instead import from the new module:
         import { create${n.singularPascal}Repository } from '#adapters/db/${n.pluralKebab}-repository.js';
   6b. anchor:  TodoRepository,              (the '#core/index.js' type import)
       add:     ${n.singularPascal}Repository,
   6c. anchor:  todos: TodoRepository;       (interface AppDeps)
       add:     ${n.pluralCamel}: ${n.singularPascal}Repository;
   6d. anchor:  todos: createTodoRepository(db),   (the returned deps object)
       add:     ${n.pluralCamel}: create${n.singularPascal}Repository(db),

7. SERVER ROUTES — server/app/app.ts
   7a. anchor:  todoCreateInputSchema,       (the '@taskoid/contract' import)
       add:     ${n.singularCamel}CreateInputSchema,
                ${n.pluralCamel}ListQuerySchema,
       Add ${n.singularCamel}ToWire and reuse encodeCursor and storedResponse.
   7b. anchor:  addTodo,                     (the '#core/index.js' import)
       add:     add${n.singularPascal},
                list${n.pluralPascal},
   7c. anchor:  app.post(API_PATHS.todos, async (c) => {   (add after that handler)
       add:
         app.get(API_PATHS.${n.pluralCamel}, async (c) => {
           const page = ${n.pluralCamel}ListQuerySchema.safeParse({ cursor: c.req.query('cursor'), limit: c.req.query('limit') });
           if (!page.success) return respond(c.req, err(validation('Invalid page query', page.error.flatten())));
           const result = await list${n.pluralPascal}(ctxOf(c.get('identity')), page.data, deps);
           return respond(c.req, result.ok
             ? ok({ items: result.value.items.map(${n.singularCamel}ToWire), nextCursor: result.value.next === null ? null : encodeCursor(result.value.next) })
             : result);
         });

         app.post(API_PATHS.${n.pluralCamel}, async (c) => {
           const body: unknown = await c.req.json().catch(() => null);
           const parsed = ${n.singularCamel}CreateInputSchema.safeParse(body);
           if (!parsed.success) {
             return respond(c.req, err(validation('Invalid ${n.singularKebab} payload', parsed.error.flatten())));
           }
           const request = parseWriteRequest(c.req.raw, body, { userId: c.get('identity').userId, sessionId: c.get('sessionId') }, requestContext(c.req).requestId);
           if (!request.ok) return respond(c.req, request);
           const result = await add${n.singularPascal}(ctxOf(c.get('identity')), parsed.data, deps, request.value, (data) => storedResponse(c.req, ok(data)));
           if (!result.ok) return respond(c.req, result);
           if ('dryRun' in result.value) return respond(c.req, ok(result.value));
           const { response, replayed } = result.value;
           return new Response(response.body, { status: response.status, headers: {
             ...response.headers, ...(replayed ? { 'Idempotent-Replayed': 'true' } : {}),
           } });
         });

8. CLIENT — packages/client/src/http.ts
   8a. anchor:  todoListOutputSchema,        (the '@taskoid/contract' import)
       add:     ${n.pluralCamel}ListOutputSchema,
                ${n.singularCamel}CreateOutputSchema,
   8b. anchor:  type NewTodo,        (the '@taskoid/domain' import block)
       add New${n.singularPascal} to the imported types.
       Reuse the existing PageQuery and pageQueryString imports from @taskoid/contract.
   8c. anchor:  addTodo: (input: NewTodo, signal?: AbortSignal) =>   (inside createApiClient)
       add two methods:
         list${n.pluralPascal}: (query: PageQuery = {}, signal?: AbortSignal) =>
           request(options, API_ROUTES.${n.pluralCamel}.method, API_ROUTES.${n.pluralCamel}.path + pageQueryString(query), ${n.pluralCamel}ListOutputSchema, undefined, signal),
         add${n.singularPascal}: (input: New${n.singularPascal}, signal?: AbortSignal) =>
           request(options, API_ROUTES.${n.pluralCamel}Create.method, API_ROUTES.${n.pluralCamel}Create.path, ${n.singularCamel}CreateOutputSchema, input, signal),

   8d. TYPE-FORCED — packages/client/src/route-tags.test.ts
       anchor:  tasksCreate: 'addTask',     (the clientMethods registry)
       add:     ${n.pluralCamel}: 'list${n.pluralPascal}',
                ${n.pluralCamel}Create: 'add${n.singularPascal}',

9. CLIENT QUERIES — packages/client/src/queries.ts
   9a. anchor:  from '@taskoid/domain';      (the existing type import)
       add New${n.singularPascal} to the imported types.
   9b. anchor:  export const todosScopes = {
       add:
         export const ${n.pluralCamel}Scopes = {
           all: () => ['${n.pluralKebab}'] as const,
           lists: () => ['${n.pluralKebab}', 'list'] as const,
           page: (cursor?: string) => ['${n.pluralKebab}', 'list', cursor ?? null] as const,
         };
   9c. anchor:  export const addTodoInvalidates = () => ({ queryKey: todosScopes.lists() });
       add:
         export const ${n.pluralCamel}Query = (api: ApiClient, cursor?: string) =>
           defineQuery({
             queryKey: ${n.pluralCamel}Scopes.page(cursor),
             call: ({ signal }) => api.list${n.pluralPascal}(cursor === undefined ? {} : { cursor }, signal),
           });

         export const add${n.singularPascal}Mutation = (api: ApiClient) =>
           defineMutation({
             mutationKey: [...${n.pluralCamel}Scopes.all(), 'create'],
             call: (input: New${n.singularPascal}) => api.add${n.singularPascal}(input),
           });

         export const add${n.singularPascal}Invalidates = () => ({ queryKey: ${n.pluralCamel}Scopes.lists() });

10. CLI — packages/cli/src/program.ts
    10a. anchor:  todoCreateInputSchema,       (the '@taskoid/contract' import)
         add:     ${n.singularCamel}CreateInputSchema,
         Reuse the existing collectPages import from @taskoid/client.
    10b. anchor:  the end of the file   (append the command group; main.ts only parses)
         add:
           const ${n.singularCamel} = program.command('${n.singularKebab}').description('${n.pluralPascal} in the active tenant');

           ${n.singularCamel}.command('list').description('List ${n.pluralKebab}').action(async () => {
             const ctx = cliCtx();
             emit(await collectPages((cursor) => ctx.api.list${n.pluralPascal}(cursor === undefined ? {} : { cursor })), ctx.output, (data) =>
               data.items.length === 0
                 ? 'no ${n.pluralKebab}'
                 : data.items.map((row) => \`- \${row.title}  (\${row.id.slice(0, 8)})\`).join('\\n'),
             );
           });

           ${n.singularCamel}
             .command('create <title...>')
             .alias('add')
             .description('Create a ${n.singularKebab}')
             .action(async (titleWords: string[]) => {
               const ctx = cliCtx();
               const input = parseArgs(${n.singularCamel}CreateInputSchema, { title: titleWords.join(' ') }, ctx.output);
               if (input === undefined) return;
               emit(await ctx.api.add${n.singularPascal}(input), ctx.output, (data) =>
                 \`added: \${data.${n.singularCamel}.title} (\${data.${n.singularCamel}.id.slice(0, 8)})\`,
               );
             });
    10c. golden:  add one step per command and alias to SCENARIO in
                  server/app/cli-goldens.integration.test.ts, then run
                  pnpm run cli:goldens:update (needs db:up); check fails while a
                  command or alias has no golden (packages/cli/src/goldens.test.ts).

11. WEB BINDING — web/src/api.ts
    11a. anchor:  todosQuery,        (the '@taskoid/client' import)
         add:     ${n.pluralCamel}Query,
                  add${n.singularPascal}Mutation,
                  add${n.singularPascal}Invalidates,
    11b. anchor:  todos: todosQuery(apiClient),   (the actions object)
         add:     ${n.pluralCamel}: (cursor?: string) => ${n.pluralCamel}Query(apiClient, cursor),
                  add${n.singularPascal}: add${n.singularPascal}Mutation(apiClient),
                  add${n.singularPascal}Invalidates,
    (The page — web/src/features/${n.pluralKebab}/${n.pluralPascal}Page.tsx — and its
     route — web/src/routes/${n.pluralKebab}.tsx — are already generated.)

12. WEB ROUTE — web/src/main.tsx
    12a. anchor:  import { TodosRoute } from './routes/todos.js';
         add:     import { ${n.pluralPascal}Route } from './routes/${n.pluralKebab}.js';
    12b. anchor:  const router = createRouter({
         add a route above it:
           const ${n.pluralCamel}Route = createRoute({
             getParentRoute: () => appLayoutRoute,
             path: '${n.pluralKebab}',
             component: ${n.pluralPascal}Route,
           });
         register ${n.pluralCamel}Route inside appLayoutRoute.addChildren([
         beside appIndexRoute, so /app/${n.pluralKebab} inherits the authenticated layout.

RUNG-1 CORE — ADR-0005 (the events-in / selectors-out seam is uniform, no opt-outs)
   The generated page (web/src/features/${n.pluralKebab}/${n.pluralPascal}Page.tsx)
   reads server state DIRECTLY through \`actions\` — a rung-0 starting point, like
   the pre-existing todos page. That is deliberately coreless, NOT an exemption:
   when this feature grows its own client state, give it the island seam with
   \`pnpm run new:island -- ${n.singularKebab}\`, point that island's
   \`${n.singularCamel}Selectors.list\` at this resource's \`actions.${n.pluralCamel}\`,
   and read through the core instead of api.ts. new:resource owns the server/data
   slice; new:island owns the client feature and its rung-1 seam. See
   docs/foundation/decisions/0005-client-application-state.md.

Verify (write core tests before wiring the UI):
  pnpm run check && pnpm run smoke
`;
};

const runCli = (): void => {
  const args = process.argv.slice(2);
  const { values, positionals } = parseArgs({ args: args[0] === '--' ? args.slice(1) : args, allowPositionals: true, options: {
    prefix: { type: 'string' }, 'dry-run': { type: 'boolean' },
  } });
  const name = positionals[0];
  const publicIdPrefix = values.prefix;
  const dryRun = values['dry-run'] ?? false;
  if (name === undefined || publicIdPrefix === undefined) {
    process.stderr.write('Usage: pnpm run new:resource -- <singular-name> --prefix <registered-prefix> [--dry-run]\n');
    process.exit(1);
  }
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const result = generateResource({ name, publicIdPrefix, outDir: repoRoot, repoRoot, dryRun });
    process.stdout.write(result.checklist);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`new:resource failed: ${message}\n`);
    process.exit(1);
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli();
}
