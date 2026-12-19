/** Second, independent enforcement of PRD §3.2 — including vendor lock bans. */

// pnpm's strict workspace layout leaves a package that the importing workspace
// does not declare unresolved, and depcruise then reports its bare name; a ban
// must match that name as well as a resolved node_modules path.
const external = (names) => `(^|node_modules/)(@types/)?(${names})(/|$)`;

module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'core-domain-depends-on-nothing',
      severity: 'error',
      from: { path: '^packages/domain/' },
      to: { path: '^(packages/(contract|client|auth-client|cli|mcp)|server|web|api)/' },
    },
    {
      name: 'core-server-pure',
      severity: 'error',
      from: { path: '^server/core/' },
      to: { path: '^(packages/(client|auth-client|cli|mcp)|server/(adapters|app)|web|api)/' },
    },
    {
      name: 'core-contract-only-domain',
      severity: 'error',
      from: { path: '^packages/contract/' },
      to: { path: '^(packages/(client|auth-client|cli|mcp)|server|web|api)/' },
    },
    {
      name: 'core-client-never-server-side',
      severity: 'error',
      from: { path: '^packages/client/' },
      to: { path: '^(packages/(auth-client|cli|mcp)|server|web|api)/' },
    },
    {
      name: 'adapters-never-import-apps',
      severity: 'error',
      from: { path: '^server/adapters/' },
      to: { path: '^(server/app|packages/cli|web|api)/' },
    },
    {
      name: 'auth-client-never-imports-apps',
      severity: 'error',
      from: { path: '^packages/auth-client/' },
      to: { path: '^(packages/(cli|mcp)|server|web|api)/' },
    },
    {
      name: 'apache-packages-never-import-agpl',
      severity: 'error',
      comment:
        'The license boundary is the package boundary (PRD §11.1, §13.1): an Apache-2.0 package under packages/ imports only packages/ and installed npm modules. All other local paths (including the FSL-covered server, web and root code) are banned by path, and an unresolved bare name (an undeclared @taskoid/server or @taskoid/web) fails closed.',
      from: { path: '^packages/' },
      to: {
        path: '^(?!packages/)',
        pathNot: '(^|/)node_modules/',
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'apache-packages-declare-their-dependencies',
      severity: 'error',
      comment:
        'Node resolution walks up to the root node_modules, so an Apache package could import an npm module only the root declares, outside the manifest closure license-check walks. Production source under packages/ and raycast/ imports only what its own package.json lists in dependencies, optionalDependencies or peerDependencies. Test files are exempt: they run on the root dev toolchain (vitest, msw, Testing Library) and never enter the published closure; the path ban still keeps them within the Apache packages.',
      from: { path: '^(packages|raycast)/', pathNot: '\\.(test|spec)\\.[jt]sx?$' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown', 'npm-dev'] },
    },
    // `adapters/domain-provisioning` below is reserved for US-009 (DomainPort);
    // the directory does not exist yet — the ban is pre-wired so it holds from
    // the day the adapter lands.
    {
      name: 'raycast-only-shared',
      severity: 'error',
      from: { path: '^raycast/' },
      to: {
        path: '^(?!raycast/|packages/(domain|contract|client)/)',
        pathNot: '(^|/)node_modules/',
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'raycast-core-is-framework-agnostic',
      severity: 'error',
      from: { path: '^raycast/src/core/' },
      to: { path: `^raycast/src/(?!core/)|${external('@raycast/[^/]+|react|react-dom')}` },
    },
    {
      name: 'web-never-server-side',
      severity: 'error',
      from: { path: '^web/' },
      to: { path: '^(server|packages/cli|api)/|^@taskoid/server(/|$)' },
    },
    {
      name: 'cli-is-a-pure-api-client',
      severity: 'error',
      from: { path: '^packages/cli/' },
      to: { path: '^(server|web|api)/' },
    },
    {
      name: 'mcp-is-a-pure-api-client',
      severity: 'error',
      from: { path: '^packages/mcp/' },
      to: { path: '^(packages/(auth-client|cli)|server|web|api)/' },
    },
    {
      name: 'vercel-and-neon-only-in-adapters',
      severity: 'error',
      comment:
        'Zero platform lock-in in core and apps (PRD: Goals). api/index.ts is the sanctioned exemption: it is the Vercel platform entry (PRD §0 Errata).',
      from: { pathNot: '^(server/adapters/|api/index\\.ts$)' },
      to: { path: external('@vercel/[^/]+|@neondatabase/[^/]+') },
    },
    {
      name: 'no-frameworks-in-core',
      severity: 'error',
      from: { path: '^(packages/(domain|contract|client|mcp)|server/core)/' },
      to: { path: external('hono|react|react-dom|drizzle-orm|better-auth|pg|commander') },
    },
    {
      name: 'auth-provider-sdk-only-in-adapters-auth',
      severity: 'error',
      comment:
        'US-028a grep-proof: the auth provider SDK — better-auth, its plugins (magic-link, two-factor), the client plugins, and any @better-auth/* package — is imported ONLY in the auth adapters (server/adapters/auth and the client-side packages/auth-client), so no provider name leaks into core, apps or other adapters. server/app/auth-network.test.ts is the one exemption: it pins the trusted-proxy header list against the provider\'s own getIp, which only became visible to this rule once package exports resolve.',
      from: {
        pathNot: '^(server/adapters/auth|packages/auth-client)/|^server/app/auth-network\\.test\\.ts$',
      },
      to: { path: external('better-auth|@better-auth/[^/]+') },
    },
    {
      name: 'oidc-client-only-in-adapters-auth',
      severity: 'error',
      comment:
        'ADR-0022: the OpenID Connect relying-party library (openid-client and the oauth4webapi it wraps) lives only behind the UpstreamSignInPort in server/adapters/auth, so the protocol checks cannot be re-implemented or bypassed from core, apps or other adapters.',
      from: { pathNot: '^server/adapters/auth/' },
      to: { path: external('openid-client|oauth4webapi') },
    },
    {
      name: 'smtp-sdk-only-in-adapters-email',
      severity: 'error',
      comment:
        'Every email-vendor SDK (the nodemailer SMTP client and the Amazon SES v2 SDK) lives only behind the EmailPort in adapters/email — no vendor name leaks into core, apps or other adapters.',
      from: { pathNot: '^server/adapters/email/' },
      to: { path: external('nodemailer|@aws-sdk/[^/]+') },
    },
    {
      name: 'queue-library-only-in-adapters-jobs',
      severity: 'error',
      comment:
        'ADR-0011: any job-queue library lives only behind the JobsPort in server/adapters/jobs, so core, apps and the other adapters never name a queue vendor.',
      from: { pathNot: '^server/adapters/jobs/' },
      to: { path: external('pg-boss|bullmq|bull|bee-queue|graphile-worker|agenda|@trigger\\.dev/[^/]+|@temporalio/[^/]+') },
    },
    {
      name: 'jobs-adapter-only-from-composition',
      severity: 'error',
      comment:
        'ADR-0011: the queue code in server/adapters/jobs is reached only through the composition root and the write pipeline that commits the outbox row with its domain change.',
      from: { pathNot: '^server/adapters/jobs/|^server/adapters/db/write-pipeline\\.ts$|^server/app/composition\\.ts$' },
      to: { path: '^server/adapters/jobs/' },
    },
    {
      name: 'core-domain-only-zod',
      severity: 'error',
      comment:
        'core/domain depends on zod ONLY — an allow-list, not a deny-list: no other external package may enter (PRD §3.1). Test files are exempt (vitest).',
      from: { path: '^packages/domain/', pathNot: '\\.(test|spec)\\.[jt]sx?$' },
      to: {
        path: '^(?!(packages|server|web|scripts|api)/)',
        pathNot: external('zod'),
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'island-core-is-framework-agnostic',
      severity: 'error',
      comment:
        'island cores (features/*/core) stay pure TS: no react/react-dom/@tanstack/react-query or their store React bindings — a depcruise mirror of the ESLint island-core ban, wired now that real cores exist (ADR-0005, frontend-lint-plan Phase 5).',
      from: { path: '^web/src/features/[^/]+/core/' },
      to: {
        path: external('react|react-dom|@tanstack/react-query|@xstate/store/react|@xstate/react'),
      },
    },
    {
      name: 'island-core-is-portable',
      severity: 'error',
      comment:
        'island cores (features/*/core) import no web composition: not api.ts, not a sibling feature, not any web path outside their own core — the gateway + bound descriptors are injected in features/<name>/index.web.ts. A depcruise mirror of the ESLint parent-import ban, so the core typechecks without DOM and runs in plain node (ADR-0005 §Pure-TS cores).',
      from: { path: '^web/src/features/([^/]+)/core/' },
      to: { path: '^web/src/', pathNot: '^web/src/features/$1/core/' },
    },
    {
      name: 'web-ui-is-presentational',
      severity: 'error',
      comment: 'components/ui: no core, adapters, features, routes or TanStack (frontend-lint-plan Phase 2)',
      from: { path: '^web/src/components/ui/' },
      to: {
        path: '^(packages|server)/|^web/src/(features|routes)|(^|node_modules/)@tanstack/react-(query|router)(/|$)',
      },
    },
    {
      name: 'web-layouts-are-structure-only',
      severity: 'error',
      comment:
        'components/layout: structure consumes theme, ui and lib only; no core, adapters, features, routes, api.ts or TanStack (ADR-0011)',
      from: { path: '^web/src/components/layout/' },
      to: {
        path: '^(packages|server)/|^web/src/(features|routes|api\\.)|(^|node_modules/)@tanstack/react-(query|router)(/|$)',
      },
    },
    {
      name: 'web-lib-no-react',
      severity: 'error',
      comment: 'lib is pure TypeScript: no react (frontend-lint-plan Phase 2)',
      from: { path: '^web/src/lib/' },
      to: { path: external('react|react-dom') },
    },
    {
      name: 'web-lib-has-no-app-internal-deps',
      severity: 'error',
      comment: 'lib is a pure utility leaf: no app-internal imports (frontend-lint-plan Phase 2)',
      from: { path: '^web/src/lib/' },
      to: { path: '^(packages|server|web|api)/', pathNot: '^web/src/lib' },
    },
    {
      name: 'web-routes-stay-thin',
      severity: 'error',
      comment: 'routes render features only: no core, adapters or api wiring (frontend-lint-plan Phase 2)',
      from: { path: '^web/src/routes/' },
      to: { path: '^(packages|server)/|^web/src/api\\.' },
    },
    {
      name: 'web-features-consume-bound-actions',
      severity: 'error',
      comment:
        'features consume bound actions from api.ts, never adapters directly (frontend-lint-plan Phase 2)',
      from: { path: '^web/src/features/' },
      to: { path: '^(server/adapters|packages/auth-client)/' },
    },
    {
      name: 'web-features-are-islands',
      severity: 'error',
      comment:
        'a feature imports only itself, never a sibling feature (frontend-lint-plan Phase 2)',
      from: { path: '^web/src/features/([^/]+)/' },
      to: {
        path: '^web/src/features/([^/]+)/',
        pathNot: '^web/src/features/$1/',
      },
    },
    {
      name: 'web-api-is-the-only-client-construction-site',
      severity: 'error',
      comment:
        'api.ts is the only web module besides main.tsx that binds adapters (frontend-lint-plan Phase 2)',
      from: {
        path: '^web/src',
        pathNot: '^web/src/(api\\.ts|main\\.tsx)',
      },
      to: { path: '^packages/auth-client/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^raycast/(dist/|raycast-env\\.d\\.ts$)' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    webpackConfig: { fileName: `${module.path}/raycast/dependency-resolution.cjs` },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['types', 'import', 'require', 'node', 'default'],
    },
  },
};
