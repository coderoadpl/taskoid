# ADR-0017: esbuild CLI bundle and single-file Node SEA binary (US-021, NFR-6)

Status: Accepted 2026-11-24, M1

Amends: [foundation architecture — Principles](../foundation/architecture.md#principles)
(the agent loop and smoke run the CLI from source through `tsx`).

## Context

The foundation ran the CLI from TypeScript source: `bin/taskoid.js` registered
`tsx` at runtime, so the npm package needed `tsx` as a production dependency and
compiled the source on every launch. PRD §8.5 requires one `taskoid` binary,
distributed through npm and as a single executable (“Bun compile or Node SEA;
choose in M1 after measuring startup”). NFR-6 sets the budgets:
`taskoid --version` < 300 ms and typical `taskoid task list --json` < 700 ms on a
LAN.

## Measurements

`pnpm run cli:bench` (the `scripts/cli-startup-bench.ts` script) seeds an isolated
`taskoid_cli_bench` database, starts the real server on an ephemeral port, signs
in with the demo account, and measures cold startup for each variant: one warmup
run, then the median of 10. Host: elitedesk-800-g5, Node v24.22.2, linux-x64,
Bun 1.4.4, 2026-11-24.

| Variant | `--version` (median) | `--json task list` (median) | NFR-6 |
|---|---:|---:|---|
| (a) Existing `tsx` launcher | 402.5 ms | 488.5 ms | No (`--version`) |
| (b) esbuild bundle run with `node` | 123 ms | 232 ms | Yes |
| (c) Node SEA from the same bundle | 104 ms | 209.5 ms | Yes |
| (d) `bun build --compile` | 62 ms | 80.5 ms | Yes |

Samples varied little: the slowest `--version` run was 147 ms for (b) and 108 ms
for (c), so smoke can enforce timing limits with headroom.

## Decision

1. **The npm package runs the bundle.** `pnpm run build:cli` uses esbuild to
   produce one CommonJS file, `packages/cli/dist/taskoid.cjs`, with minification,
   license comments at the end, and a shebang. `bin/taskoid.js` only loads it.
   `tsx` is no longer a dependency of `@taskoid/cli`, and `files` publishes `bin`
   and `dist`. `prepack` rebuilds the bundle, so `pnpm pack` works from a clean
   checkout. The workspace packages the bundle inlines are `devDependencies`
   of the CLI, each with the placeholder version `0.0.0` that pack needs to
   rewrite `workspace:*`, so the packed manifest names no unpublished package
   as a runtime dependency. Development still runs from source:
   `pnpm run cli` = `tsx packages/cli/src/main.ts`.
2. **The single-file executable uses Node SEA (c).** `pnpm run build:cli-binary`
   injects the same bundle into a copy of the current `node` binary (`postject`,
   MIT; with `codesign` on macOS), checks that the staged file answers
   `--version` with the CLI version, and only then renames it over
   `dist/taskoid` (gitignored), so a failed build never replaces a working one. Choose
   (c) over (d): it meets NFR-6 with room to spare, adds no second runtime or
   changes to `.github/workflows/` (CI already uses Node 24 through setup-node),
   and npm and the binary run byte-for-byte the same bundle. Bun is faster but
   would require `setup-bun` in CI and testing a second runtime.
3. **No top-level await in `main.ts`.** Node 24 SEA only runs a CommonJS script,
   so `main.ts` exports the `done` promise instead of using top-level `await`.
4. **Smoke checks the binary.** `pnpm run smoke` builds the binary into its
   own temporary directory (never `dist/taskoid`) and runs
   `--version`, `health --json`, and authenticated `task list --json`. It asserts
   that the median of five cold starts is within three times the NFR-6 budgets
   (900 ms and 2100 ms); measured times are about one-quarter to one-tenth of
   those thresholds. Every binary run has a separate hard timeout of 15 s, so a
   hung binary fails the gate instead of stalling it.

## Consequences

- New devDependencies: `esbuild@0.28.1` (already in the dependency tree through
  `tsx`) and `postject@1.0.0-alpha.6`. Both pass `minimumReleaseAge`, and
  `license-check` still covers only production dependencies of Apache packages.
- The binary is platform-specific because it copies the current `node` binary.
  The M8 release job will build it on each target platform.
- CLI golden tests (NFR-17) run the same bundle against a seeded server in
  `pnpm run test:integration`.
