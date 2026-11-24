# ADR-0016: Personal workspace at sign-up (US-007)

Status: Accepted 2026-11-24, M1

Amends: [foundation architecture — Identity and multi-tenancy](../foundation/architecture.md#identity-and-multi-tenancy),
[Authorization](../foundation/architecture.md#authorization),
[Data conventions](../foundation/architecture.md#data-conventions), and
[Transactions](../foundation/architecture.md#transactions).

## Decision

1. Keep the text `tenants.id` and all existing `tenant_id` values. The new,
   unique, immutable `tenants.public_id` column holds a UUID used solely to
   encode `wsp_…`. The migration assigns ids to existing records without changing
   their primary keys. New records get a UUIDv7 from `IdGenerator` in the app,
   or from `taskoid_uuid_v7()` in the Postgres 16 seed. `created_at` remains
   legacy ISO text; new tables use `uuid` and `timestamptz`.
2. The defaults are `UTC`, Monday (`weekStart: 1`), and `en`. Do not infer time
   zone or language from the email address. PATCH validates the time zone with
   `Intl`, the day range 1–7, and the closed set `pl | en`.
3. The Better Auth post-user-creation hook runs the domain plan. A single
   statement writes the workspace, owner grant, human actor, Inbox, three audit
   events, and idempotency receipt. This is atomic for app resources; the account
   record remains owned by the authentication provider. Because the hook runs
   after the account is written, every app-session authentication idempotently
   checks and completes bootstrap before granting access. The exception is
   `dryRun=true`: the session adapter itself skips repair, even if authorization
   later rejects the preview. The preview session read uses a separate Better
   Auth configuration with `deferSessionRefresh: true`, a GET, and refresh and
   cookie caching disabled. It does not extend the session or delete an expired
   record, but still rejects expired credentials. Normal requests keep their
   existing session refresh and deletion behavior. An internal key collision
   waits for the transaction to finish, and the next statement reads the
   committed result.
   A personal workspace is a sign-up entitlement and does not require email
   verification. `TENANT_CREATION` and the existing email verification policy
   still guard creation of **additional** workspaces. The `staff` permission
   excludes only the automatic grant in the user's own personal workspace;
   that workspace remains in the visible workspace list. The grant's origin is
   stored in `tenant_admins.automatic_personal_owner`. An independent grant in
   the same personal workspace does not inherit that exclusion. This path also
   uses the shared plan and atomic apply without changing the frozen legacy API.
4. The slug uses the transliterated name or the part of the email address before
   `@`, plus the full UUID suffix. The length limit leaves room for the suffix,
   and the database also enforces uniqueness. `personal_user_id` and a stable
   idempotency scope prevent duplicate personal workspaces. The plan also writes
   a verified subdomain under the configured `APP_BASE_DOMAIN` so Caddy issues a
   certificate only for a workspace that exists. The managed subdomain is not
   listed as a custom domain, and the domain deletion and verification endpoints
   reject changes to it. The owner cannot use them to disconnect certificate
   issuance for the workspace.
   A reserved host (including an unverified custom domain from an older instance)
   or concurrent slug collision makes explicit workspace creation return
   `409 conflict`, not `500`. The adapter recognizes only the relevant unique
   constraints; the entire transaction rolls back and the existing domain is
   unchanged.
5. Every workspace created by the app gets an Inbox (`INB`). A partial index
   prevents a second live Inbox; a CHECK and a trigger prevent an existing Inbox
   from being archived, deleted, detached, or moved. Deleting the whole workspace
   still cascades. A deferred trigger on tenant INSERT creates a missing Inbox
   before COMMIT for older apps and the seed, without duplicating an Inbox created
   by the planner. Only the migration backfills staff actors and actors for
   already linked members globally. The repeatable seed touches only explicit
   demo fixtures. New staff get an audited actor before their grant is written;
   pending members get one when their account is linked. A preview does not link
   pending memberships or backfill actors. Once an existing grant or linked
   membership is confirmed, the preview uses the existing actor or the unsaved
   result of planning a human actor. A missing legacy actor therefore does not
   make settings PATCH authorization differ between a preview and a write. An
   existing disabled actor is not replaced. Normal identity resolution repairs
   a missing actor through the idempotent pipeline. This also applies to writes
   from an older instance after migration; re-granting an existing role repairs
   the actor too. Concurrent repairs create one audit event.
6. `GET /api/v1/me` returns the public workspace, actor, and Inbox ids.
   `user.id` is `usr_…` when the provider id is a UUID. Otherwise keep the
   **opaque provider id without a prefix**. `scopes: []` does not stand in for
   token scopes. Agent actors cannot sign in. Legacy `GET /api/me` is unchanged.
7. Owner, admin, and member have `workspace:read`; only an active human owner
   with a session has `workspace:update`. PATCH uses plan/apply, audit,
   `Idempotency-Key`, and `dryRun`. Comparing state under a lock prevents the
   audit from recording a stale `before`; a collision triggers up to three
   replanning attempts. Omitted fields are not overwritten. Expired receipts
   are not replayed as new writes. ADR-0015 describes ETag versioning for the
   other aggregates.

8. New names and displayName are limited to 120 Unicode code points, consistent
   with PostgreSQL `left` and JSON Schema. Truncation does not split surrogate
   pairs. Reading legacy workspace names applies neither the new limit nor
   `trim`; updating another field preserves the original name even in the SQL
   comparison predicate.
9. The core, not the adapters, plans an additional workspace and its actor.
   Explicit creation preserves the human identity, session id, and declared
   client source and host (API by default); automatic bootstrap retains the
   system source. Audit at the HTTP boundary encodes a non-empty actor id as
   `act_…`.

## Decisions

- Use a separate preview session configuration without changing normal requests.
- Use an unsaved human-actor plan only for previews with confirmed access, rather
  than weakening settings authorization.
- Default to `UTC / 1 / en` rather than guessing browser settings.
- Use a separate immutable public id rather than changing text tenant keys.
- Use a deterministic user scope and a full UUID suffix rather than competing for
  successive slugs such as `name-2` and `name-3`.
- Recover missing bootstrap before returning the app-session user.
- Defer Inbox creation for legacy INSERTs and count name length in Unicode code
  points.
- Return `409` for a managed-host conflict without taking over another domain or
  automatically changing an explicitly chosen slug.

This story needs no new answer from PRD §23. Project statuses, project CRUD,
agent tokens, and the new web UI are outside US-007. Bootstrapping the actor and
Inbox creates neither scaffolded pages nor CRUD; the m1-06 scaffolder remains
the entry point for the full project resource.

## Enforcement

| Contract | Evidence |
|---|---|
| Expand-only migration and backfill | `server/app/workspaces.integration.test.ts`: `expand-only migration backfills legacy workspace settings, Inbox and every staff actor` |
| Sign-up and `/me` | `GET /me after sign-up returns workspace and Inbox id` |
| Atomicity and idempotency | `duplicate signup and concurrent provisioning cannot create a second workspace or Inbox`, `provisioning rolls back workspace owner Inbox and actor if auditing fails` |
| Settings and concurrency | `workspace settings validate IANA timezone and round-trip through audited idempotent PATCH`, `concurrent settings updates replan committed before values (same field: %s)` |
| Authorization and Inbox | `workspace reads allow members while settings require the human owner session`, `Inbox uniqueness and workspace public identity are enforced in Postgres` |
| CLI and real server | `scripts/smoke-cli.ts`: `me`, `workspace update`, `workspace show`, switch to the other locale and restore it in `finally`; exactly one event with its own idempotency key |

| Additional regression coverage | Evidence in `server/app/workspaces.integration.test.ts` |
|---|---|
| Production composition and recovery | `a failed real HTTP signup recovers exactly one complete workspace on authenticated access` |
| Additional workspace policy | `staff policy excludes automatic personal ownership but includes an independent grant` |
| First preview makes no writes | `first staff dryRun and simultaneous first GETs do not provision or mutate anything` |
| Preview session makes no writes | `dryRun leaves a %s session unchanged while normal requests retain session maintenance` (valid but due for refresh, and expired) |
| Pending membership | `pending membership binds with one audited actor, but never during dryRun` |
| Caddy and Host | `only registered managed subdomains pass Caddy ask and resolve me by Host` |
| Pre-migration Unicode | `a Unicode-named pre-migration staff user can read me after migration` |
| Grants written by an older instance | `legacy %s access repairs exactly one audited actor through concurrent GET /me, never dryRun` |
| Disabled owner during preview | `settings previews never replace a disabled owner actor with a planned active actor` |
| Re-granting a legacy role | `re-granting legacy staff repairs the missing actor without changing the grant` |
| Managed domain collision | `a legacy custom managed-host reservation returns 409 without partial provisioning (verified: %s)` |
| Concurrent slug collision | `concurrent workspace creation for one slug returns a conflict instead of an internal error` |
| Seed limited to demo data | `repeated seed never backfills non-demo tenants or grants` |
