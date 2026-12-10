# ADR-0021: FSL-1.1-ALv2 application license (D21)

Status: Accepted 2026-12-10

Amends: the license-split workspace divergence from the foundation's
[single-package directory layout](../foundation/prd-agentproofarch-foundation.md#31-directory-layout).

This supersedes the application license in
[ADR-0010](0010-license-split-workspace.md), not its package boundary.
[ADR-0020](0020-native-clients.md) still governs the native clients.

## Decision

- Use **Functional Source License, Version 1.1, ALv2 Future License**
  (`FSL-1.1-ALv2`) for the [root](../../LICENSE), [server](../../server/LICENSE),
  [web](../../web/LICENSE) and [ops](../../ops/LICENSE). Use the same license
  text and copyright as the other Amazing Company projects:
  `Copyright 2026 Amazing Company sp. z o.o.`
- Keep `packages/*` and `apple/` under Apache-2.0. The SDK, CLI, MCP server and
  Swift clients retain their existing distribution terms. The documentation and
  foundation copies retain their own licenses.
- FSL is source-available. It permits internal self-hosting and restricts
  Competing Use as defined in the license. The Apache 2.0 license is an additional
  grant for each covered version, effective on the second anniversary of the date
  that version was made available, not the copyright year or a single date for
  the whole repository. The change does not revoke earlier license grants or
  affect third-party material licensed separately.

## Enforcement

`license-check` and `apple:license-check` keep the existing Apache dependency
allow-list. FSL is not on that list. The dependency-cruiser and ESLint path bans,
including `apache-packages-never-import-agpl` and `boundaries/no-unknown`, keep
their names and behavior so the doc-lint contract and regression probes still
cover them. `pnpm run check` and `pnpm run smoke` remain the acceptance gates.

Revert phrase for retaining the rule identifier: `cofnij zachowanie identyfikatora reguły importów`.
