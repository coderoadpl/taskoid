import js from '@eslint/js';
import tanstackQuery from '@tanstack/eslint-plugin-query';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import react from 'eslint-plugin-react';
import reactCompiler from 'eslint-plugin-react-compiler';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import boundaries from 'eslint-plugin-boundaries';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import agentproofarch from './eslint-plugin-agentproofarch/index.js';

const sxLayoutBaseline = JSON.parse(
  readFileSync(
    join(import.meta.dirname, 'eslint-plugin-agentproofarch/sx-layout-baseline.json'),
    'utf8',
  ),
);

const AS_BAN = {
  selector: 'TSAsExpression:not([typeAnnotation.typeName.name="const"])',
  message: 'Type assertions (`as`) are forbidden; parse or narrow instead. `as const` is allowed.',
};

const AUTH_API_LITERAL_BAN = {
  selector: 'Literal[value=/api\\/auth/], TemplateElement[value.raw=/api\\/auth/]',
  message:
    'Do not call or spell Better Auth HTTP routes outside the auth adapters (server/adapters/auth, packages/auth-client); use the auth adapter port.',
};

const REACT_API_BANS = [
  {
    selector: 'TSQualifiedName[left.name="React"][right.name=/^(FC|FunctionComponent)$/]',
    message: 'React.FC is banned: type props explicitly with `({ ... }: Props)` (React 19 conventions).',
  },
  {
    selector: 'CallExpression[callee.name="forwardRef"], CallExpression[callee.property.name="forwardRef"]',
    message: 'forwardRef is banned: `ref` is a normal prop in React 19.',
  },
  {
    selector: 'MemberExpression[property.name="defaultProps"]',
    message: 'Component defaultProps are banned: use default parameter values instead.',
  },
  {
    selector: 'JSXMemberExpression[property.name="Provider"]',
    message: '<Context.Provider> is banned: render <Context> directly (React 19).',
  },
];

const QUERY_HOOK_BANS = [
  {
    selector: 'CallExpression[typeArguments][callee.name=/^(useQuery|useQueries|useMutation)$/]',
    message: 'No explicit type arguments on useQuery/useQueries/useMutation: types flow from @taskoid/client descriptors.',
  },
  {
    selector: 'VariableDeclarator[id.type="ObjectPattern"][init.callee.name="useQueryClient"]',
    message: 'Do not destructure useQueryClient(): QueryClient methods depend on `this` binding.',
  },
  {
    selector: 'Property[key.name="defaultOptions"] Property[key.name="queryFn"]',
    message: 'No global defaultOptions.queries.queryFn: it bypasses the typed @taskoid/client.',
  },
];

const NEW_QUERY_CLIENT_BAN = {
  selector: 'NewExpression[callee.name="QueryClient"]',
  message: 'new QueryClient() lives only in web/src/query-client.ts and the test harness.',
};

const QUERY_KEY_BAN = {
  selector: 'Property[key.name="queryKey"]',
  message: 'Inline query definitions are banned in web: keys live in @taskoid/client descriptors.',
};

const VI_MOCK_BAN = {
  selector:
    'CallExpression[callee.object.name=/^(vi|jest)$/][callee.property.name="mock"][arguments.0.value=/@tanstack\\/react-query|@taskoid\\/client/]',
  message: 'Mocking @tanstack/react-query or @taskoid/client is banned: use a real QueryClient + MSW.',
};

const NO_HTTP = 'No direct HTTP in web: go through @taskoid/client descriptors via TanStack Query.';
const HTTP_GLOBALS = ['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket'].map((name) => ({
  name,
  message: NO_HTTP,
}));

const STREAM_MESSAGE =
  'Only packages/client/src/live.ts opens an EventSource (ADR-0002); WebSockets stay banned.';
const STREAM_GLOBALS = ['EventSource', 'WebSocket'].map((name) => ({
  name,
  message: STREAM_MESSAGE,
}));

const restrictGlobals = (...globals) => ['error', { globals, checkGlobalObject: true }];
// checkGlobalObject follows only global objects declared as variables; globalThis is built in, the browser ones are not.
const BROWSER_GLOBAL_OBJECTS = { window: 'readonly', self: 'readonly' };

const STORAGE_MESSAGE =
  'localStorage/sessionStorage are banned outside the designated persistence helper (lib/browser-storage.ts).';
const STORAGE_GLOBALS = ['localStorage', 'sessionStorage'].map((name) => ({
  name,
  message: STORAGE_MESSAGE,
}));

const HTTP_IMPORT_BANS = ['axios', 'ky', 'got'].map((name) => ({ name, message: NO_HTTP }));

const CLIENT_CONSTRUCTION_BANS = [
  {
    name: '@taskoid/client',
    importNames: ['createApiClient'],
    message:
      'createApiClient is bound once in web/src/api.ts: import bound actions from api.ts, never construct a client.',
  },
  {
    name: '@taskoid/auth-client',
    message:
      'The auth client adapter is instantiated only in web/src/api.ts: import bound actions from api.ts.',
  },
];

const DEVTOOLS_BAN = [
  {
    name: '@tanstack/react-query-devtools',
    message: 'Query Devtools are wired only in main.tsx (dev-only composition root).',
  },
];

const STATE_LIB_MESSAGE =
  'Global state libraries are banned: server state lives in TanStack Query, UI state stays local (React 19 / compiler).';
const STATE_LIB_BANS = ['redux', '@reduxjs/toolkit', 'jotai', 'mobx', 'valtio', 'recoil'].map(
  (name) => ({ name, message: STATE_LIB_MESSAGE }),
);

// zustand is NOT a demo dependency. @xstate/store is the chosen island-store
// (rung 2, ADR-0005); zustand/vanilla is only an acceptable *substitute* for a
// team that foresees no graduation to a statechart — like Vercel is the example
// deploy target, not a mandate. The demo always uses the first choice, so every
// zustand import is an error across web (island cores included).
const ZUSTAND_SUBSTITUTE_MESSAGE =
  'zustand is not a demo dependency: @xstate/store is the island-store choice (rung 2). zustand/vanilla is only an acceptable substitute for a team that foresees no graduation to a statechart — see ADR-0005. The demo always uses the first choice; do not import zustand.';
const ZUSTAND_BANS = ['zustand', 'zustand/vanilla', 'zustand/react'].map((name) => ({
  name,
  message: ZUSTAND_SUBSTITUTE_MESSAGE,
}));

// @xstate/store (rung 2) and xstate (rung 3 — the machine DERIVED from the
// core/domain transition table) are confined to island cores: importable ONLY
// inside web/src/features/*/core/**. Everywhere else in web — views,
// routes, api.ts, main.tsx — is an error: the machine lives behind the seam;
// views consume the core's selectors, never the store library directly. The
// island-core config block below drops this pattern, which re-permits it there.
const STORE_LIB_CONFINEMENT_MESSAGE =
  '@xstate/store and xstate are confined to island cores (web/src/features/*/core/**): the rung-2 store / rung-3 statechart lives behind the seam. Import the feature core selectors here and move machine code into core/**. (ADR-0005)';
const STORE_LIB_CONFINEMENT_PATTERN = {
  group: ['@xstate/store', '@xstate/store/*', 'xstate', 'xstate/*'],
  message: STORE_LIB_CONFINEMENT_MESSAGE,
};

const QUERY_CLIENT_SINGLETON_PATTERN = {
  regex: 'query-client\\.js$',
  message:
    'Do not import the QueryClient singleton: reach it via useQueryClient(). Only main.tsx wires it.',
};

const SET_QUERY_DATA_BAN = {
  selector: 'MemberExpression[property.name="setQueryData"]',
  message:
    'queryClient.setQueryData is confined to an island core optimistic.ts (single-resource optimistic writes with rollback); everywhere else server collections refresh via invalidation.',
};

// Island-core bans forbid React and persistence, never the store library: the
// machine behind the seam (rung 2 = @xstate/store, rung 3 = the XState machine
// derived from the core/domain transition table — ADR-0005, decided) is what
// lives here. `@xstate/store` and `xstate` are IMPORTABLE in island cores (the
// STORE_LIB_CONFINEMENT_PATTERN below is scoped to the rest of web); only
// zustand (the substitute, not a dependency) and persist middleware are blocked.
const ISLAND_CORE_PURITY =
  'Island cores are pure TypeScript: no react, react-dom or @tanstack/react-query — the machine behind the seam (@xstate/store store or derived XState statechart) stays framework-agnostic; consume @tanstack/query-core descriptors, never the React binding.';
const ISLAND_CORE_IMPORT_BANS = ['react', 'react-dom', '@tanstack/react-query'].map((name) => ({
  name,
  message: ISLAND_CORE_PURITY,
}));

const ISLAND_CORE_PERSIST_BAN = {
  name: 'zustand/middleware',
  importNames: ['persist', 'createJSONStorage'],
  message:
    'Persistence is banned in island cores: client state must die on reload (durable state lives on the server via TanStack Query). Do not import persist/createJSONStorage.',
};

// The vanilla @xstate/store store and the xstate machine are importable in an
// island core, but their REACT bindings are not: `@xstate/store/react` /
// `@xstate/react` pull React back into the pure core through the store, undoing
// the framework-agnostic seam. The core exposes selectors; the view calls
// `useSelector` against them. Without these bans the island-core override drops
// the STORE_LIB_CONFINEMENT_PATTERN and would silently re-permit the React
// binding (ADR-0005).
const ISLAND_CORE_STORE_REACT_MESSAGE =
  'Island cores stay framework-agnostic: import the vanilla @xstate/store store / xstate machine, never their React bindings (@xstate/store/react, @xstate/react). Expose selectors from the core; the view calls useSelector. (ADR-0005)';
const ISLAND_CORE_STORE_REACT_BANS = ['@xstate/store/react', '@xstate/react'].map((name) => ({
  name,
  message: ISLAND_CORE_STORE_REACT_MESSAGE,
}));
const ISLAND_CORE_STORE_REACT_PATTERN = {
  group: ['@xstate/store/react/*', '@xstate/react/*'],
  message: ISLAND_CORE_STORE_REACT_MESSAGE,
};

// Island cores are portable, DOM-free modules — they must not reach out of their
// own core directory. That bans api.ts (the web composition), a sibling feature
// and any web path outside the core: those imports drag web wiring into a
// module that has to typecheck without DOM (tsconfig.islands.json) and run in
// plain node. Every parent-relative specifier (`../…`) escapes the core, so the
// whole class is banned; shared contracts come through the `@taskoid/*` packages, and
// the gateway + bound descriptors are INJECTED in features/<name>/index.web.ts.
// Without this the `web-features`→`web-api` boundary (element-type granularity)
// would silently re-permit a core importing api.ts (ADR-0005 §Pure-TS cores).
const ISLAND_CORE_PORTABILITY_MESSAGE =
  'Island cores are portable and DOM-free: no parent-relative import — not api.ts, a sibling feature, or any web path outside this core. Inject the gateway + bound descriptors in features/<name>/index.web.ts and reach shared contracts via the @taskoid/* packages. (ADR-0005 §Pure-TS cores)';
const ISLAND_CORE_PORTABILITY_PATTERN = {
  group: ['../*', '../**'],
  message: ISLAND_CORE_PORTABILITY_MESSAGE,
};

const APACHE_ELEMENTS = [
  'core-domain',
  'core-contract',
  'core-client',
  'adapter-auth-client',
  'app-cli',
  'app-mcp',
  'app-raycast',
];
const WEB_ELEMENTS = [
  'web-main',
  'web-api',
  'web-shell',
  'web-routes',
  'web-features',
  'web-ui',
  'web-layout',
  'web-lib',
  'web-i18n',
  'web-test',
  'web-theme',
  'app-web',
];

const WEB_RESTRICTED_SYNTAX = [
  AS_BAN,
  AUTH_API_LITERAL_BAN,
  ...REACT_API_BANS,
  ...QUERY_HOOK_BANS,
  NEW_QUERY_CLIENT_BAN,
  QUERY_KEY_BAN,
];

const BOUNDARY_SETTINGS = {
  'boundaries/elements': [
    { type: 'core-domain', pattern: 'packages/domain/**', mode: 'full' },
    { type: 'core-contract', pattern: 'packages/contract/**', mode: 'full' },
    { type: 'core-client', pattern: 'packages/client/**', mode: 'full' },
    { type: 'adapter-auth-client', pattern: 'packages/auth-client/**', mode: 'full' },
    { type: 'app-cli', pattern: 'packages/cli/**', mode: 'full' },
    { type: 'app-mcp', pattern: 'packages/mcp/**', mode: 'full' },
    { type: 'app-raycast', pattern: 'raycast/**', mode: 'full' },
    { type: 'core-server', pattern: 'server/core/**', mode: 'full' },
    { type: 'adapter-db', pattern: 'server/adapters/db/**', mode: 'full' },
    { type: 'adapter-auth', pattern: 'server/adapters/auth/**', mode: 'full' },
    // Reserved for US-009 (DomainPort): the directory does not exist yet;
    // the element type is pre-wired so boundaries hold when the adapter lands.
    { type: 'adapter-domains', pattern: 'server/adapters/domain-provisioning/**', mode: 'full' },
    { type: 'adapter-email', pattern: 'server/adapters/email/**', mode: 'full' },
    { type: 'adapter-tailscale', pattern: 'server/adapters/tailscale/**', mode: 'full' },
    { type: 'adapter-jobs', pattern: 'server/adapters/jobs/**', mode: 'full' },
    { type: 'app-server', pattern: 'server/app/**', mode: 'full' },
    { type: 'migration-journal', pattern: 'server/drizzle/meta/_journal.json', mode: 'full' },
    { type: 'server-other', pattern: 'server/**', mode: 'full' },
    { type: 'platform-entry', pattern: 'api/**', mode: 'full' },
    { type: 'web-main', pattern: 'web/src/main.tsx', mode: 'full' },
    { type: 'web-api', pattern: 'web/src/api.ts', mode: 'full' },
    // ADR-0011 Decision 4: the shell is split — the chrome skeleton lives in
    // components/layout/AppShell.tsx; this is its thin stateful composition
    // beside main.tsx, a single-file element like web-api above.
    { type: 'web-shell', pattern: ['web/src/AppLayout?(.test).tsx', 'web/src/RefreshSnackbar?(.test).tsx'], mode: 'full' },
    { type: 'web-routes', pattern: 'web/src/routes/**', mode: 'full' },
    {
      type: 'web-features',
      pattern: 'web/src/features/(*)/**',
      mode: 'full',
      capture: ['feature'],
    },
    { type: 'web-ui', pattern: 'web/src/components/ui/**', mode: 'full' },
    { type: 'web-layout', pattern: 'web/src/components/layout/**', mode: 'full' },
    { type: 'web-i18n', pattern: 'web/src/i18n/**', mode: 'full' },
    { type: 'web-lib', pattern: 'web/src/lib/(*)', mode: 'full', capture: ['file'] },
    { type: 'web-lib', pattern: 'web/src/lib/**', mode: 'full' },
    { type: 'web-test', pattern: 'web/src/test/**', mode: 'full' },
    { type: 'web-theme', pattern: ['web/src/theme*', 'web/src/theme/**'], mode: 'full' },
    { type: 'app-web', pattern: 'web/**', mode: 'full' },
    { type: 'config', pattern: '*.config.ts', mode: 'full' },
  ],
  'import/resolver': {
    typescript: { project: './tsconfig.json' },
  },
};

const BOUNDARY_RULES = {
  'boundaries/element-types': [
    'error',
    {
      default: 'disallow',
      message: '${file.type} is not allowed to import ${dependency.type} (see PRD §3.2)',
      rules: [
        { from: ['core-domain'], allow: ['core-domain'] },
        { from: ['core-contract'], allow: ['core-domain', 'core-contract'] },
        {
          from: ['core-server'],
          allow: ['core-domain', 'core-contract', 'core-server'],
        },
        { from: ['core-client'], allow: ['core-domain', 'core-contract', 'core-client'] },
        {
          from: ['adapter-auth-client'],
          allow: ['core-domain', 'core-contract', 'core-client', 'adapter-auth-client'],
        },
        {
          from: ['adapter-db', 'adapter-auth', 'adapter-domains', 'adapter-email', 'adapter-tailscale', 'adapter-jobs'],
          allow: [
            'core-domain',
            'core-server',
            'adapter-db',
            'adapter-auth',
            'adapter-domains',
            'adapter-email',
            'adapter-tailscale',
            'adapter-jobs',
          ],
        },
        {
          from: ['adapter-db'],
          allow: ['migration-journal'],
        },
        {
          from: ['app-server'],
          allow: [
            'core-domain',
            'core-contract',
            'core-server',
            'adapter-db',
            'adapter-auth',
            'adapter-domains',
            'adapter-email',
            'adapter-tailscale',
            'adapter-jobs',
            'app-server',
            'app-mcp',
          ],
        },
        {
          from: ['platform-entry'],
          allow: ['app-server'],
        },
        {
          from: ['app-web'],
          allow: ['core-domain', 'core-contract', 'core-client', 'adapter-auth-client', 'app-web', 'web-i18n', ['web-lib', { file: 'refresh-toast.ts' }]],
        },
        {
          from: ['web-main'],
          allow: [
            'web-main',
            'web-api',
            'web-shell',
            'web-routes',
            'web-features',
            'web-ui',
            'web-layout',
            'web-lib',
            'web-i18n',
            'web-theme',
            'app-web',
            'core-domain',
            'core-contract',
            'core-client',
            'adapter-auth-client',
          ],
        },
        {
          from: ['web-api'],
          allow: ['web-api', 'core-domain', 'core-contract', 'core-client', 'adapter-auth-client'],
        },
        {
          from: ['web-shell'],
          allow: [
            'web-shell',
            'web-api',
            'web-features',
            'web-layout',
            'web-lib',
            'web-i18n',
            'web-theme',
            'web-test',
            'core-domain',
            'core-contract',
            'core-client',
          ],
        },
        {
          from: ['web-routes'],
          allow: ['web-routes', 'web-features', 'web-ui', 'web-lib'],
        },
        {
          from: ['web-features'],
          allow: [
            ['web-features', { feature: '${from.feature}' }],
            'web-api',
            'web-ui',
            'web-layout',
            'web-lib',
            'web-i18n',
            'web-theme',
            'web-test',
            'core-domain',
            'core-contract',
            'core-client',
          ],
        },
        {
          from: ['web-i18n'],
          allow: ['web-i18n', 'web-lib', 'core-client', 'core-domain'],
        },
        {
          from: ['web-test'],
          allow: ['web-test'],
        },
        {
          from: ['web-ui'],
          allow: ['web-ui', 'web-lib', 'web-theme', 'web-i18n'],
        },
        {
          from: ['web-layout'],
          allow: ['web-layout', 'web-ui', 'web-lib', 'web-theme', 'web-i18n'],
        },
        {
          from: ['web-lib'],
          allow: ['web-lib'],
        },
        {
          from: ['web-theme'],
          allow: ['web-theme', ['web-lib', { file: 'browser-storage.ts' }]],
        },
        {
          from: ['app-cli'],
          allow: ['core-domain', 'core-contract', 'core-client', 'adapter-auth-client', 'app-cli', 'app-mcp'],
        },
        {
          from: ['app-mcp'],
          allow: ['core-domain', 'core-contract', 'core-client', 'app-mcp'],
        },
        {
          from: ['app-raycast'],
          allow: ['core-domain', 'core-contract', 'core-client', 'app-raycast'],
        },
      ],
    },
  ],
  'boundaries/external': [
    'error',
    {
      default: 'allow',
      rules: [
        {
          from: ['core-domain', 'core-contract', 'core-server'],
          disallow: ['react', 'react-dom', 'hono', 'drizzle-orm', 'better-auth', 'pg', 'commander'],
          message: 'Core stays pure TypeScript: no frameworks, servers or drivers (PRD §3.1)',
        },
        {
          from: ['core-client'],
          disallow: ['react', 'react-dom', 'hono', 'drizzle-orm', 'better-auth', 'pg'],
          message: '@taskoid/client is framework-agnostic (PRD §3.1)',
        },
        {
          from: ['app-mcp'],
          disallow: ['react', 'react-dom', 'hono', 'drizzle-orm', 'better-auth', 'pg', 'commander'],
          message: '@taskoid/mcp is transport-agnostic TypeScript over @taskoid/client and zod (US-035)',
        },
        {
          from: APACHE_ELEMENTS,
          disallow: ['@taskoid/server', '@taskoid/web'],
          message:
            'Apache-2.0 packages never import the AGPL server or web: the license boundary is the package boundary (PRD §11.1, §13.1)',
        },
        {
          from: WEB_ELEMENTS,
          disallow: ['@taskoid/server'],
          message: 'Nothing imports the server except the server (PRD §11.1)',
        },
        {
          from: ['web-lib'],
          disallow: ['react', 'react-dom'],
          message: 'web-lib is pure TypeScript: no react (frontend-lint-plan Phase 2)',
        },
        {
          from: ['web-ui'],
          disallow: ['@tanstack/react-query', '@tanstack/react-router'],
          message:
            'components/ui is presentational: no TanStack Query/Router (frontend-lint-plan Phase 2)',
        },
        {
          from: ['web-layout'],
          disallow: ['@tanstack/react-query', '@tanstack/react-router'],
          message: 'components/layout is structure-only: no TanStack Query/Router (ADR-0011)',
        },
      ],
    },
  ],
};

/**
 * Layer boundaries (PRD §3.2). `boundaries/element-types` denies everything by
 * default; each rule below is an explicit permission. dependency-cruiser
 * double-checks the same graph plus vendor bans in `pnpm run depcruise`.
 */
export default tseslint.config(
  {
    ignores: ['node_modules/**', 'dist/**', 'packages/*/dist/**', 'server/drizzle/**', 'apple/**', 'raycast/dist/**', 'raycast/raycast-env.d.ts'],
  },
  {
    // Suppression policy (frontend-lint-plan §Suppression policy): an
    // `eslint-disable` that no longer suppresses anything is itself a lint
    // error, so stale carve-outs cannot linger unnoticed.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        console: 'readonly',
        document: 'readonly',
        process: 'readonly',
      },
    },
    rules: js.configs.recommended.rules,
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: {
        console: 'readonly',
        module: 'readonly',
        process: 'readonly',
        require: 'readonly',
      },
    },
    rules: js.configs.recommended.rules,
  },
  ...tseslint.configs.strict,
  {
    files: ['**/*.ts', '**/*.tsx'],
    plugins: { boundaries },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: BOUNDARY_SETTINGS,
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      'no-restricted-syntax': ['error', AS_BAN, AUTH_API_LITERAL_BAN],
      ...BOUNDARY_RULES,
    },
  },
  {
    files: ['packages/**/*.{js,mjs,cjs}'],
    plugins: { boundaries },
    settings: BOUNDARY_SETTINGS,
    rules: BOUNDARY_RULES,
  },
  {
    // An Apache package may import only other packages/ elements and npm
    // modules; every unclassified local file (scripts/, e2e/, the root
    // manifest) is AGPL, so an import of it is a license-boundary breach.
    files: ['packages/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'boundaries/no-unknown': 'error',
    },
  },
  {
    files: ['packages/**/*.{ts,tsx,js,mjs,cjs}', 'web/**/*.{ts,tsx}'],
    languageOptions: { globals: BROWSER_GLOBAL_OBJECTS },
  },
  {
    files: ['packages/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-globals': restrictGlobals(...STREAM_GLOBALS),
    },
  },
  {
    files: ['packages/client/src/live.ts'],
    rules: {
      'no-restricted-globals': restrictGlobals(...STREAM_GLOBALS.filter((global) => global.name !== 'EventSource')),
    },
  },
  {
    files: ['server/adapters/auth/**/*.{ts,tsx}', 'packages/auth-client/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', AS_BAN],
    },
  },
  {
    files: ['raycast/src/**/*.{ts,tsx}'],
    plugins: { react, 'react-hooks': reactHooks },
    settings: { react: { version: 'detect' } },
    rules: {
      'boundaries/no-unknown': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react/no-unstable-nested-components': 'error',
      'no-restricted-imports': ['error', {
        patterns: ['#core/*', '#adapters/*', '@taskoid/server', '@taskoid/server/*', '@taskoid/web', '@taskoid/web/*'],
      }],
    },
  },
  {
    files: ['web/**/*.{ts,tsx}'],
    plugins: {
      '@tanstack/query': tanstackQuery,
      agentproofarch,
      'jsx-a11y': jsxA11y,
      react,
      'react-compiler': reactCompiler,
      'react-hooks': reactHooks,
    },
    settings: {
      react: {
        version: 'detect',
      },
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      '@tanstack/query/exhaustive-deps': 'error',
      '@tanstack/query/no-rest-destructuring': 'error',
      '@tanstack/query/stable-query-client': 'error',
      'agentproofarch/query-descriptors-only': 'error',
      'agentproofarch/sx-layout-only': ['error', { baseline: sxLayoutBaseline }],
      'react-compiler/react-compiler': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react/no-unstable-nested-components': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-globals': restrictGlobals(...HTTP_GLOBALS, ...STORAGE_GLOBALS),
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...HTTP_IMPORT_BANS,
            ...STATE_LIB_BANS,
            ...ZUSTAND_BANS,
            ...CLIENT_CONSTRUCTION_BANS,
            ...DEVTOOLS_BAN,
          ],
          patterns: [QUERY_CLIENT_SINGLETON_PATTERN, STORE_LIB_CONFINEMENT_PATTERN],
        },
      ],
      // setQueryData is banned across all of web (server collections
      // refresh via invalidation); the sole carve-out is a feature's
      // optimistic.ts, re-permitted in its own override below.
      'no-restricted-syntax': ['error', ...WEB_RESTRICTED_SYNTAX, SET_QUERY_DATA_BAN],
    },
  },
  {
    // Island cores (`features/<name>/core/**`) are pure, framework-agnostic TS
    // modules: events in, selectors out, the machine hidden behind the seam.
    files: ['web/src/features/*/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...HTTP_IMPORT_BANS,
            ...STATE_LIB_BANS,
            ...ZUSTAND_BANS,
            ...CLIENT_CONSTRUCTION_BANS,
            ...DEVTOOLS_BAN,
            ...ISLAND_CORE_IMPORT_BANS,
            ...ISLAND_CORE_STORE_REACT_BANS,
            ISLAND_CORE_PERSIST_BAN,
          ],
          patterns: [
            QUERY_CLIENT_SINGLETON_PATTERN,
            ISLAND_CORE_STORE_REACT_PATTERN,
            ISLAND_CORE_PORTABILITY_PATTERN,
          ],
        },
      ],
    },
  },
  {
    // An island's inbound event contract lives in core/events.ts; every event is
    // named for what happened (intent suffix), never an imperative command.
    files: ['web/src/features/*/core/events.ts'],
    rules: {
      'agentproofarch/event-suffix-taxonomy': 'error',
    },
  },
  {
    // setQueryData is a single-resource optimistic-write escape hatch confined
    // to a feature's optimistic.ts. The ban is app-wide (general web block);
    // this override drops it for optimistic.ts alone.
    files: ['web/src/features/**/optimistic.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...WEB_RESTRICTED_SYNTAX],
    },
  },
  {
    files: ['web/src/**/*.tsx'],
    ignores: ['web/src/**/*.test.tsx', 'web/src/test/**'],
    rules: { 'agentproofarch/no-literal-ui-copy': 'error' },
  },
  {
    files: ['web/src/lib/browser-storage.ts'],
    rules: {
      'no-restricted-globals': restrictGlobals(...HTTP_GLOBALS),
    },
  },
  {
    files: ['web/src/query-client.ts'],
    rules: {
      // NEW_QUERY_CLIENT_BAN is dropped here (this is the sanctioned construction
      // site); SET_QUERY_DATA_BAN stays so the app-wide ban has no hole.
      'no-restricted-syntax': [
        'error',
        AS_BAN,
        AUTH_API_LITERAL_BAN,
        ...REACT_API_BANS,
        ...QUERY_HOOK_BANS,
        QUERY_KEY_BAN,
        SET_QUERY_DATA_BAN,
      ],
    },
  },
  {
    files: ['web/src/api.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...HTTP_IMPORT_BANS, ...STATE_LIB_BANS, ...ZUSTAND_BANS, ...DEVTOOLS_BAN],
          patterns: [QUERY_CLIENT_SINGLETON_PATTERN, STORE_LIB_CONFINEMENT_PATTERN],
        },
      ],
    },
  },
  {
    files: ['web/src/main.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...HTTP_IMPORT_BANS,
            ...STATE_LIB_BANS,
            ...ZUSTAND_BANS,
            ...CLIENT_CONSTRUCTION_BANS,
          ],
          patterns: [STORE_LIB_CONFINEMENT_PATTERN],
        },
      ],
    },
  },
  {
    files: ['web/src/test/**/*.{ts,tsx}', 'web/**/*.test.{ts,tsx}'],
    rules: {
      'agentproofarch/query-descriptors-only': 'off',
      'no-restricted-syntax': [
        'error',
        AS_BAN,
        AUTH_API_LITERAL_BAN,
        ...REACT_API_BANS,
        ...QUERY_HOOK_BANS,
        VI_MOCK_BAN,
      ],
    },
  },
  {
    // The wide event is the log: no step-logging in the server request path.
    files: ['server/app/**/*.ts'],
    rules: {
      'no-console': 'error',
    },
  },
  {
    // Scoped exception (Observability §Enforcement): composition-root startup/fatal path.
    // Their tests are not that path, so `*.test.ts` keeps the `no-console` error.
    files: ['server/app/entry.*.ts', 'server/app/env.ts'],
    ignores: ['server/app/**/*.test.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['web/src/main.tsx'],
    rules: {
      'no-console': 'off',
    },
  },
);
