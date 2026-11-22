# ADR-0004: Domain-owned scoped personal access tokens (D4)

Status: Accepted 2026-11-18, M0

Amends: the foundation rule that the CLI's only credential is the session token
written by `login`, kept file-only with no env-supplied token, and that
authorization is capability-per-principal without token scopes —
[ADR-0012 §Decision](../foundation/decisions/0012-per-origin-cli-profiles.md#decision)
(decision 2, "there is deliberately no `APP_CLI_TOKEN`") and
[architecture.md §Authorization](../foundation/architecture.md#authorization).

Divergence: D4 of [PRD §11.2](../PRD.md) · Relies on: Q16 ★B, Q12 ★A

## Context and why

The foundation's CLI holds a Better Auth bearer session token: 7 days absolute,
tenant-wide, with every capability of the user
([R09 Gaps](../research/09-agentproofarch-foundation.md)). For an agent-native
task manager that is the most important missing primitive:

- one unscoped token for every agent was pain 3 in
  [R00](../research/00-owner-pain-points.md); a prompt-injected agent with the
  owner's session can do anything the owner can;
- hooks and stdio MCP start many processes at once; concurrent refresh of
  OAuth tokens is what broke the owner's hosted MCP (pain 1)
  [R03 §4](../research/03-agent-native-integration.md);
- a session that expires mid-run stops an unattended agent.

R04 designs the replacement: per machine × agent-kind tokens with split scopes,
project allow-lists and required expiry
[R04 §2](../research/04-scoped-tokens-and-auth.md).

ADR-0012's reasons against env tokens (env vars leak into CI logs, child
processes and crash reports; an env token has no writer and no revoker) stay
true and are kept.

## Decision

1. Tokens are a domain aggregate (`ApiToken`, PRD §6.16), not a provider
   feature: format `taskoid_<env>_v1_<id>_<secret>_<crc>`, stored as an
   HMAC-SHA-256 digest with a versioned pepper, compared in constant time, shown
   once (PRD §9.2).
2. Expiry is required: default 90 days; the hosted maximum is 90 days; a
   self-host operator may raise the maximum to 365 with `TOKEN_MAX_DAYS`
   (Q16 ★B). Use never extends a token, and a token never mints, widens or
   extends itself.
3. Scopes are split, with no wildcards and no implied read or delete (PRD §9.3).
   Effective permission = subject ∩ token scopes ∩ project access ∩ operation
   policy ∩ required approval (PRD §9.4). Destructive agent operations go
   through a Plan (Q12 ★A), so a default agent token gets `proposal_required`.
4. Token management, webhooks and plan decisions are human-session only.
5. Client storage is the OS keychain, one profile per origin as ADR-0012
   prescribes. There is still no token env var. CI is the one exception, and it
   uses `--token-file <path>`, which reads a file the secret store wrote and
   refuses a group- or world-readable file.
6. One PAT per machine × agent kind, each with its own actor (PRD §9.7).

## Consequences

- ADR-0012's profile model, precedence ladder and repo-detection default stay;
  only "file-only" becomes "keychain, or an explicit file in CI".
- The CLI's `login` mints a PAT through a one-time OAuth grant (ADR-0014), so the
  human confirms every new agent credential in a browser.
- The scope matrix lives in `packages/contract/src/scopes.ts` and feeds the
  generated OpenAPI document (ADR-0001).

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: the CLI reads its token only from the profile file, and `TASKOID_API_URL`/`TASKOID_TENANT` are its only env overrides. |
| M4 (US-043) | Property tests on the token format and CRC; constant-time digest comparison; the identical 401 for an unknown id. |
| M4 (US-044) | One generated test per endpoint from the scope matrix: a token without the required scope gets 403 `insufficient_scope` (P5). |
| M4 (US-045) | A config-regression probe asserts that the CLI config schema reads no token-bearing env var and that `--token-file` refuses a file readable by group or others. |
| M4 (US-085) | The R04 auth acceptance suite (NFR-32). |
