# Taskoid decisions

Taskoid's own ADR series. Each ADR records one divergence from the agentproofarch
foundation (D1–D14 in [PRD §11.2](../PRD.md), D15 onward added here), names the foundation rule it amends
with a link into [docs/foundation/](../foundation/architecture.md), and says which
enforcer changes in which milestone. The foundation's ADR-0001..0014 are a
separate series in [docs/foundation/decisions/](../foundation/decisions/0004-no-exceptions-enforcement.md).

`pnpm run doc-lint` requires every file here to carry a `Status:` line, an
`Amends:` line whose links resolve into `docs/foundation/`, and an entry in
this index.

| Divergence | ADR | Amends | Enforcement lands |
|---|---|---|---|
| D1 | [0001 OpenAPI 3.1 generated from the contract registry](0001-openapi-generated-contract.md) | contract = TS registry only | M1 |
| D2 | [0002 One sanctioned Server-Sent Events stream](0002-sse-live-updates.md) | no realtime; `EventSource` banned | M2 |
| D3 | [0003 Offline outboxes for native apps and hooks](0003-offline-outboxes.md) | client state dies on reload | M3, M4 |
| D4 | [0004 Domain-owned scoped personal access tokens](0004-scoped-api-tokens.md) | session token only; no env token (ADR-0012) | M4 |
| D5 | [0005 Soft delete and an append-only audit log](0005-soft-delete-and-audit-log.md) | hard delete default; no audit trail | M1 |
| D6 | [0006 Idempotency-Key on every write](0006-idempotency-keys.md) | natural-key idempotency only | M1 |
| D7 | [0007 Fractional rank keys](0007-fractional-rank-ordering.md) | contiguous integer positions | M1 |
| D8 | [0008 Polish and English UI and parsing](0008-polish-and-english-i18n.md) | no i18n; slug drops diacritics | M1, M2 |
| D9 | [0009 REST verbs with intent sub-resources](0009-rest-verbs-and-intent-sub-resources.md) | `POST` verb subpaths; unprefixed `/api` | M0, M1 |
| D10 | [0010 License-split pnpm workspace](0010-license-split-workspace.md) | single package; no workspaces | M0 (enforced now) |
| D11 | [0011 StoragePort and JobsPort built, Docker-first](0011-storage-and-jobs-ports.md) | both ports deferred | M1 (`JobsPort`), v2 (`StoragePort`) |
| D12 | [0012 Docker primary; Vercel only for the demo](0012-docker-primary-target.md) | Vercel default, Docker escape hatch | M0 (US-005), M2 |
| D13 | [0013 RFC 9457 problem details](0013-rfc-9457-problem-details.md) | `{ok:false,error}` envelope | M1 |
| D14 | [0014 Better Auth + oidc-provider + Taskoid PATs](0014-oauth-authorization-server-and-pats.md) | Better Auth is the only auth component | M4 |
| D15 | [0015 ETag and If-Match optimistic concurrency](0015-etag-if-match-concurrency.md) | no ETag on JSON; no-store and no 304 stay | M1 (US-017) |
| D16 | [0016 Personal workspace at sign-up](0016-personal-workspace-provisioning.md) | explicit tenant creation; text id; no automatic Inbox or actor | M1 (US-007) |
| D17 | [0017 esbuild CLI bundle and single-file Node SEA binary](0017-cli-bundle-and-single-file-binary.md) | CLI from source through `tsx`; smoke runs the CLI from source | M1 (US-021) |
| D18 | [0018 Epics: one flat, cross-project task grouping](0018-epics.md) | hard delete default (epics join the D5 soft-delete list) | M2 (US-092) |
| D19 | [0019 Private Tailscale listener for one workspace](0019-tailscale-single-owner.md) | session-based identity and host-based tenant resolution | M2.5 (US-029) |
| D20 | [0020 Native clients: `apple/` and `raycast/`](0020-native-clients.md) | TypeScript-only layout under the JS gates; `check` composition | M4 (M4-01 Apple, M4-11 Raycast) |
| D21 | [0021 FSL-1.1-ALv2 application license](0021-fsl-1-1-alv2-license.md) | Application license in D10; workspace and import rules unchanged | Existing license and boundary gates retained |
| D22 | [0022 Together as the upstream OIDC sign-in](0022-together-oidc-upstream-sign-in.md) | Non-goal "no central identity provider, OIDC federation or cross-instance SSO" (foundation PRD §6, ADR-0002); one pinned issuer for one pinned owner | M5 (owner instance) |
| D23 | [0023 Closed registration with own accounts](0023-closed-registration.md) | Open registration of the global account, for instances that set `closed-registration`; the default stays `open` | M5 (public instance) |
