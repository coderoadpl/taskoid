# ADR-0014: Better Auth for humans, oidc-provider as the OAuth server, Taskoid PATs (D14)

Status: Accepted 2026-11-18, M0

Amends: the foundation rule that one auth provider (Better Auth) behind
`AuthPort` supplies identity only, and its non-goal "No central identity
provider, OIDC federation or cross-instance SSO" —
[ADR-0002 §Decision](../foundation/decisions/0002-member-identity-and-idp.md#decision),
[architecture.md §Identity and multi-tenancy](../foundation/architecture.md#identity-and-multi-tenancy)
and [foundation PRD §6 Non-Goals](../foundation/prd-agentproofarch-foundation.md#6-non-goals-out-of-scope).

Divergence: D14 of [PRD §11.2](../PRD.md) · Relies on: Q16 ★B

## Context and why

Remote MCP clients authenticate with OAuth 2.1 under the 2026-07-28
specification: protected-resource metadata, authorization-server metadata,
pre-registered clients, Client ID Metadata Documents and PKCE. Headless CLI
login needs the RFC 8628 device flow, and native apps need code + PKCE
(PRD §9.5). Better Auth's OAuth plugins are not yet hardened outside betas, and
writing PKCE, DCR, refresh or JWT code from scratch is rejected
[R04 §3](../research/04-scoped-tokens-and-auth.md).

Human sessions, PATs and OAuth grants must never substitute for each other
[R04 Summary](../research/04-scoped-tokens-and-auth.md): a leaked agent token
must not open the web UI, and a browser session must not mint tokens without
recent re-authentication (FR-125).

## Decision

1. One Node service hosts three modules:
   - Better Auth for human identity and sessions (passkeys, password + TOTP,
     opt-in magic link), with Argon2id password hashing through custom hash
     hooks (PRD §9.1);
   - `oidc-provider` v9, pinned, as the OAuth 2.1 authorization server for remote
     MCP, native apps and CLI login, with a Postgres adapter; consent screens
     read the server-side Better Auth session, never a client-supplied user id;
   - Taskoid's PAT and policy module (ADR-0004), with lifetimes capped per Q16 ★B.
2. `AuthPort` resolves one principal per request (human session, PAT or OAuth
   access token) and never falls back from one kind to another.
3. OAuth access tokens are opaque, live 10 minutes and are checked against their
   grant on every request; refresh tokens rotate on every use; grants end after
   30 days idle or 180 days absolute.
4. ADR-0002's separation holds: the providers supply identity and tokens;
   workspaces, actors, grants' project lists and every relationship live in
   Taskoid tables, and `userId` stays opaque.
5. The foundation non-goal is amended only as far as issuing tokens to clients of
   this instance; there is still no federation and no cross-instance SSO.
   Superseded in part by [ADR-0022](0022-together-oidc-upstream-sign-in.md) for
   a single pinned upstream issuer.

## Consequences

- A second auth library enters the server; it stays inside the auth adapters,
  like Better Auth.
- oidc-provider has a single maintainer and CIMD is a draft; versions are pinned
  and a static pre-registration fallback exists (PRD §22).

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: Better Auth is the only auth library, confined by the depcruise rule `auth-provider-sdk-only-in-adapters-auth`, and the auth-policy probe pins its settings. |
| M4 (US-043, US-045, US-053) | A depcruise rule confines `oidc-provider` to the server auth adapters, with a probe; the auth-policy probe pins the OAuth lifetimes and the rotation rule; golden tests cover the device flow and `POST /api/v1/tokens/self-issue`. |
| M4 (US-084, US-085) | Human-only operations require re-authentication within 5 minutes; the R04 auth acceptance suite (NFR-32) passes before M4 exits. |
