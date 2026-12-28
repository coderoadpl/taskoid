# ADR-0014: Better Auth for humans, oidc-provider as the OAuth server, Taskoid PATs (D14)

Status: Accepted 2026-11-18, M0; item 3 amended 2026-12-25 (refresh retry grace)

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
   grant on every request; refresh tokens rotate on every use, with a bounded
   [retry grace](#refresh-retry-grace) for a lost reply; grants end after
   30 days idle or 90 days absolute.
4. ADR-0002's separation holds: the providers supply identity and tokens;
   workspaces, actors, grants' project lists and every relationship live in
   Taskoid tables, and `userId` stays opaque.
5. The foundation non-goal is amended only as far as issuing tokens to clients of
   this instance; there is still no federation and no cross-instance SSO.
   Superseded in part by [ADR-0022](0022-together-oidc-upstream-sign-in.md) for
   a single pinned upstream issuer.

## Refresh retry grace

A client whose refresh reply is lost holds only the used token. Its honest retry
looked like a replay and revoked the grant, which signed the person out.

With `OAUTH_REFRESH_RETRY_GRACE=on`, a used refresh token is accepted again only
while all of this holds:

- fewer than 180 seconds have passed since its first use
  (`OAUTH_REFRESH_RETRY_GRACE_SECONDS`); retries do not extend that time;
- neither the refresh token nor the access token of its successor pair has been
  used;
- the grant is live, and the client, resource and scope checks pass. The scope
  ceiling is the scope of the lost pair, so a retry cannot widen it.

The retry gets a new pair and the unused one stops working in the same SQL
statement. Partial unique indexes on `rotated_from_id` allow one live successor
per refresh token. Any other second use revokes the grant (`refresh_reuse`), and
so does a replaced refresh token.

**Length.** The Apple client gives a request 30 seconds and backs off for up to
120 seconds, so the retry can come 150 seconds after the rotation; 30 seconds
are margin. The CLI gives a request 10 seconds and retries on its next command.
A client suspended for longer still has to sign in again.

**Standards.** [RFC 9700 §4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)
and the OAuth 2.1 draft (§4.3.1, §4.3.3) invalidate the previous refresh token on
rotation and revoke on reuse; neither describes a grace. The draft names the lost
reply as a known failure of rotation and points to sender-constrained tokens. The
grace is a deliberate, bounded relaxation. DPoP is the stronger long-term answer.

**What it costs.** Someone who holds a stolen used token can, inside the grace and
before the client uses its pair, get a pair instead of revoking the grant. That
pair replaces the client's pair. If the client comes back while the server still
has its replaced refresh token, its next refresh revokes the grant. If it never
comes back, or the maintenance job has purged that token, the other holder keeps
the grant until its 90-day limit or a manual revocation.

**Turning it on.** The setting is `off` by default. A version without this change
accepts an access token but does not record its first use, so a used pair looks
unused, and a replayed token would get a live pair instead of revoking the grant.

- Every version with this change records the first use, whatever the setting.
- With `off`, a second use revokes the grant and a rotation does not link its
  pair, so that pair stays outside the grace after a switch to `on`.
- Switch to `on` only when every running instance records the first use: finish
  the rollout of the version first, then change the setting. A fresh installation
  has no older instance and can start with `on`.
- Before a rollback to a version without this change, switch to `off` on every
  instance and fully drain every instance that ran with `on`, including in-flight
  refreshes. From the last drained instance, wait **180 seconds plus the largest
  clock difference between instances** before starting the older version. Check
  clock synchronization first; if that difference cannot be bounded, stop the
  rollback. The wait also keeps a later upgrade safe.

**Migration 0036, also with `off`.** Apply
`server/drizzle/0036_oauth_refresh_retry_grace.sql` before starting the new
application version. The setting does not remove its schema dependency. This
migration adds columns and two unique indexes without `CONCURRENTLY`: table locks
can wait behind active transactions. With the `node-postgres` runner, all pending
migrations share one transaction: the `ALTER TABLE` locks block reads and writes
on both token tables until both indexes are built and the transaction commits,
including OAuth token checks.

Before scheduling a quiet maintenance window, check both token table sizes:

```sql
SELECT relname, n_live_tup,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_stat_user_tables
WHERE schemaname = 'public'
  AND relname IN ('oauth_access_tokens', 'oauth_refresh_tokens');
```

Rehearse on a copy of comparable size to choose a window; row estimates alone do
not predict index build time. Drain application traffic and long transactions in
that window, then use a bounded lock wait:

- Native `node-postgres`: with the app stopped, run
  `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=5min' pnpm run db:migrate`
  using the existing connection configuration. Set these limits only on the
  migration process.
- Compose: build the new image first, stop the `app` service, then run a one-off
  migration container, bypassing the combined migrate-and-serve entrypoint:
  `docker compose -f docker-compose.prod.yml run --rm --no-deps -e PGOPTIONS='-c lock_timeout=5s -c statement_timeout=5min' --entrypoint node app server/adapters/db/migrate.js`.
  Start the app only after success. Do not put these limits in the app's `.env`,
  or rely on its `restart: unless-stopped` migration loop.
- Kubernetes: suspend reconciliation of `taskoid-app` and scale both the web and
  any tailnet app Deployment to zero; confirm their pods are gone before starting
  the migration Job. Put the limits only on that Job and keep `statement_timeout`
  well below its 600-second deadline (for example 5 minutes, if rehearsal fits).
  For this maintenance release, render the migration Job with `backoffLimit: 0`
  to prevent automatic retries, preserving the normal migration-before-app
  dependency. Keep the app suspended until the Job succeeds. On interruption,
  verify the database session has ended before resuming; a killed pod alone does
  not prove its database transaction has stopped.

Verify the bounds suit the rehearsal; if either expires, stop, inspect blocking
transactions and reschedule rather than repeatedly retrying against live traffic.
For a different database driver, have the provider apply equivalent session
limits before migration; do not assume `PGOPTIONS` reaches that driver.

**No foreign key.** `rotated_from_id` has none: tokens of a grant are deleted with
the grant, an id of a purged row matches nothing, and a key would need another
full index to keep the purge fast.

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
