# ADR-0022: Together as the upstream OIDC sign-in for a single-owner instance (D22)

Status: Proposed 2026-12-18, M5. Becomes Accepted when Together's OIDC issuer
ships and the preflight in [§Preflight](#preflight-against-the-real-issuer) passes.

Amends: the foundation non-goal "No central identity provider, OIDC federation or
cross-instance SSO" —
[foundation PRD §6 Non-Goals](../foundation/prd-agentproofarch-foundation.md#6-non-goals-out-of-scope),
[ADR-0002 §Decision](../foundation/decisions/0002-member-identity-and-idp.md#decision)
and [architecture.md §Identity and multi-tenancy](../foundation/architecture.md#identity-and-multi-tenancy) —
narrowly: one pinned upstream issuer may authenticate one pinned person on one
instance. The global account stays authentication-only, `userId` stays an opaque
string, and Taskoid still issues every credential its own API accepts.

Supersedes in part: [ADR-0014](0014-oauth-authorization-server-and-pats.md) §5
("no federation and no cross-instance SSO") for that single case; the rest of
ADR-0014 stands.

Relates: [ADR-0016](0016-personal-workspace-provisioning.md) (no second user, no
second workspace), [ADR-0019](0019-tailscale-single-owner.md) (coexistence and
retirement path), [ADR-0020](0020-native-clients.md) (Apple client).

## Context and why

- The owner instance leaves the tailnet-only listener (ADR-0019) and must be
  reachable from a browser, a phone and remote MCP connectors without a VPN.
  ADR-0019 itself names the gap: an owner device can still declare `human` until
  M5 delivers real authentication.
- Together is the owner's identity home. Its sign-in client registry (draft,
  re-verify when it ships) accepts **confidential clients only**, with 1 to 5
  absolute **HTTPS return addresses on a single host**: no loopback, no custom
  scheme, no wildcard, no IP literal, no `localhost`/`.local`/`.internal`/
  `.home.arpa`. The client secret is shown once, expires after 90 days and
  rotates with **no overlap**.
- Those rules exclude every non-server client. A CLI, a stdio MCP server and a
  native app cannot hold a confidential secret and cannot receive a redirect on
  an HTTPS host they do not own.
- ADR-0014 already decided the shape that fits: Better Auth for human sessions,
  Taskoid's own OAuth 2.1 server for remote MCP, native apps and the CLI, and
  Taskoid PATs for unattended use. Only the human sign-in step changes.

## Decision

1. **The Taskoid server is the only OIDC relying party.** It is one confidential
   client of Together and uses Discovery, Authorization Code, PKCE `S256`,
   `state` and `nonce`. One return address is registered:
   `https://<TASKOID_HOST>/api/auth/together/callback`.
2. **Together authenticates; Taskoid authorizes.** A successful upstream login
   produces only a verified `(iss, sub)` pair. The server maps it to one existing
   Taskoid user and opens a Better Auth session. No upstream token is ever a
   Taskoid API credential, and none is stored.
3. **Single-owner allowlist, default deny.** The instance pins exactly one
   `(issuer, subject)` and exactly one Taskoid `user.id`. Any other subject is
   denied after authentication, and no row is created for it.
4. **No sign-up through federation.** The upstream path never creates a user, an
   account link by email, or a workspace. The link row is written ahead of time
   by a convergent, owner-run step: `pnpm run db:link-owner`
   (`node server/adapters/db/link-owner.js` in the image) reads the same
   `TOGETHER_OIDC_*` block and `APP_BASE_URL`, links the pinned subject to the
   pinned user and attaches the serving host to the pinned workspace as a
   verified domain. It refuses, without writing, when the user or workspace is
   missing, the user does not own the workspace, the subject or the user already
   carries another link, or the host belongs to another workspace; it never
   deletes. A unique index on `account (provider_id, account_id)` (migration
   `0032`) makes a second link for one subject impossible at the database.
5. **`together-only` sign-in policy.** On the owner instance every other human
   credential path (password, magic link, Google, passkey sign-in, sign-up,
   password reset, account linking) is not mounted.
6. **Every other client authenticates against Taskoid, not Together.** PATs
   first, then Taskoid's own authorization server. Their interactive step is the
   Together-backed web session.
7. **Dormant by default.** With the `TOGETHER_OIDC_*` block absent the product
   behaves exactly as today. A partial block refuses to boot.
8. **The callback path is owned by Taskoid.** It is implemented as an in-repo
   Better Auth plugin whose protocol work is done by `openid-client` (the
   certified relying-party library from the author of `jose` and `oidc-provider`).
   A dependency upgrade can therefore never move a path that is registered at
   Together, and the validation set is ours to test.

## Auth contract

### Web (browser)

```
Browser                         Taskoid server                         Together
  | POST /api/auth/sign-in/together {callbackURL:"/app"}                    |
  |------------------------------>|                                         |
  |                               | discovery (cached), new state, nonce,   |
  |                               | code_verifier, browser binder           |
  |                               | store tx row keyed by sha256(state),    |
  |                               | 10 min, single use                      |
  |  200 {url}  + Set-Cookie __Host-taskoid.oidc=<binder>                   |
  |<------------------------------|                                         |
  | GET authorization_endpoint?response_type=code&client_id&redirect_uri    |
  |   &scope=openid&state&nonce&code_challenge&code_challenge_method=S256   |
  |------------------------------------------------------------------------>|
  |                                              owner authenticates        |
  | 302 https://<TASKOID_HOST>/api/auth/together/callback?code&state[&iss]  |
  |<------------------------------------------------------------------------|
  | GET /api/auth/together/callback                                         |
  |------------------------------>| load and delete tx row, check binder,   |
  |                               | check iss parameter (RFC 9207)          |
  |                               | POST token_endpoint (code, verifier,    |
  |                               |   redirect_uri, client_secret_basic) -->|
  |                               |<-- id_token (access token discarded) ---|
  |                               | verify id_token, allowlist (iss, sub),  |
  |                               | resolve linked user, second factor,     |
  |                               | new session                             |
  | 302 /app + Set-Cookie session |                                         |
  |<------------------------------|                                         |
```

- `redirect_uri` is a constant built from `APP_BASE_URL` plus the fixed path. It
  is never derived from the request `Host`.
- `callbackURL` accepts a same-origin relative path only (`/app…`); anything else
  falls back to `/app`.
- Every failure ends in `302 /login?error=sign_in_failed` with no session. The
  reason is written to the server log and the audit trail, never to the browser.
  One exception serves enrolment: a denied subject sees its own asserted subject
  on the denial page, so the owner can copy it into configuration.
- `GET /api/config` exposes `signIn: { policy, together }`; the login page
  renders a single "Continue with Together" action under `together-only`.

### Other clients

| Client | Phase A: go-live | Phase B: PATs (ADR-0004) | Phase C: Taskoid authorization server (ADR-0014) |
| --- | --- | --- | --- |
| Web | Together login, Better Auth session cookie | unchanged | unchanged; hosts the consent screen |
| CLI | stays on the tailnet listener (`origin use … --auth-mode tailscale-single-owner`) | `taskoid login --token` reads a PAT from stdin and stores it in the OS keychain | `taskoid login` with loopback redirect (RFC 8252) and `--device` (RFC 8628); the grant carries the one-time scope `pat:issue`, the CLI calls `POST /api/v1/tokens/self-issue` once and keeps only the PAT |
| `taskoid mcp` (stdio) | tailnet listener | the CLI profile's PAT | unchanged |
| `POST /mcp` (remote) | not offered publicly | `Authorization: Bearer <PAT>`, scopes enforced per tool | OAuth: `401` with `WWW-Authenticate: Bearer resource_metadata=…`, RFC 9728 and RFC 8414 metadata, code + PKCE `S256`, `resource=https://<TASKOID_HOST>/mcp` (RFC 8707), pre-registered clients, dynamic registration off |
| Apple apps | tailnet listener | PAT pasted or scanned during onboarding, stored in the Keychain, sent as `SyncCredential.authorization` | `ASWebAuthenticationSession`, public client, code + PKCE `S256`, `state`, issuer check; callback `taskoid://oauth/callback` (scheme already registered) or an HTTPS callback with associated domains; refresh token in the shared Keychain access group, access token in memory, single-flight refresh about 60 s early, sign-in again on `invalid_grant` |
| Hooks, agents | tailnet listener with tagged-node identity | per-agent PAT bound to an agent actor | unchanged |

Together never sees any client in this table except the Taskoid server.

### Principal kinds

`AuthPort` resolves **exactly one** principal kind per request and never falls
back to another:

1. `Authorization: Bearer` matching the PAT format: the PAT path only. An unknown
   or revoked id returns the same `401` as a malformed one.
2. Any other `Authorization: Bearer` value: the Taskoid authorization server path
   (Phase C). Audience must equal the resource that was called.
3. No `Authorization` header: the session cookie path, with the existing
   same-origin check on cookie-authenticated writes.

A request carrying both a cookie and an `Authorization` header is evaluated as
rule 1 or 2 and the cookie is ignored. Better Auth's `bearer()` session-token
header is unused under `together-only` in Phase A and is switched off on such
instances when Phase B lands.

## Coexistence with `tailscale-single-owner` and migration

`TASKOID_AUTH_MODE` is process-wide, so the two modes coexist as **two processes
on one database**, never as one process with two trust models.

| Stage | Human access | Agents, CLI, hooks, Apple | Exit condition |
| --- | --- | --- | --- |
| 0 today | none (tailnet API only) | tailnet listener | releases PR-1…PR-6 merged, preflight green |
| 1 cutover | `taskoid-web`: `better-auth`, `together-only`, SPA and live stream | `taskoid-tailnet`: unchanged ADR-0019 listener, API only, same database | Phase B released |
| 2 token cutover | unchanged | each client moves to `https://<TASKOID_HOST>` with its own PAT, one at a time | no request on the tailnet listener for 7 days |
| 3 retired | unchanged | PAT or OAuth only | `taskoid-tailnet` removed from the instance |

- Identity continuity: the database is moved as a whole. `user.id`, the workspace
  public id, actors, grants and audit rows are untouched. The pinned
  `TOGETHER_OIDC_OWNER_USER_ID` equals today's `TASKOID_TAILSCALE_OWNER_USER_ID`.
- Live updates cross the two processes because the live stream polls the change
  feed in the database.
- The ADR-0019 trust boundary (loopback-marked ingress plus the `tailscaled`
  LocalAPI socket) holds in a cluster only when `tailscaled` runs **in the same
  pod** as the listener. A separate proxy pod breaks the loopback mark and must
  not be used for this mode.
- If the owner declines a tailnet identity for the instance, stage 1 is skipped:
  cutover then waits for Phase B and agents move straight to PATs.
- Rollback at any stage: stop `taskoid-web`, keep or restart the tailnet
  listener. Data, actors and audit stay. ADR-0019 stays in the product for other
  self-hosters; only this instance retires it.

## Fail-closed invariants

Each row is a security acceptance test (see the implementation plan, SEC ids).

| # | Invariant | Fails closed by |
| --- | --- | --- |
| I1 | Issuer pinning: the discovery document is fetched from `{issuer}/.well-known/openid-configuration` and its `issuer` equals `TOGETHER_OIDC_ISSUER` byte for byte | login refused |
| I2 | Every discovered endpoint is HTTPS and on the issuer's origin; no redirect is followed; 5 s timeout; bounded response size | login refused |
| I3 | `response_type=code` only, `response_mode=query`, callback accepts `GET` only | request rejected |
| I4 | PKCE `S256` on every request; a discovery document that advertises methods without `S256` is refused | login refused |
| I5 | `state`: 256 random bits, stored hashed, single use, 10 minute lifetime, bound to the starting browser through an `HttpOnly; Secure; SameSite=Lax; __Host-` cookie | callback rejected |
| I6 | `iss` authorization-response parameter (RFC 9207) checked whenever the issuer advertises it; exactly one issuer is ever configured | callback rejected |
| I7 | Client authentication is `client_secret_basic` (or `client_secret_post` only when the issuer offers nothing else); never `none` | boot refused |
| I8 | ID token signature verified against the issuer JWKS; algorithm must be in the allow-list (`RS256`, `PS256`, `ES256`, `EdDSA`) **and** in the issuer's advertised set; `none` and every `HS*` are refused | login refused |
| I9 | ID token claims: `iss` exact, `aud` contains the client id, `azp` equals the client id when present or when `aud` has several values, `nonce` equals the stored nonce, `exp`/`nbf`/`iat` within 60 s of skew, `iat` not older than 10 minutes, `sub` non-empty | login refused |
| I10 | JWKS: cached, refetched on an unknown `kid` at most once per 30 s; discovery cached 1 h | login refused while unresolved |
| I11 | Allowlist: `(iss, sub)` equals the pinned pair, and the account link for it points at the pinned `user.id` | denied, audited, nothing created |
| I12 | No linking by email or any other claim; email claims are ignored | denied |
| I13 | No provisioning: the upstream path never inserts a `user`, so the ADR-0016 workspace hook cannot run | denied |
| I14 | Upstream access, refresh and ID tokens are never persisted and never logged | n/a (nothing to leak) |
| I15 | Second factor: a user with Taskoid TOTP enabled gets the challenge after the callback and no session before it passes | no session |
| I16 | Session: new id on every login, `HttpOnly; Secure; SameSite=Lax`, host-only on a single-host instance, 7 days idle, 30 days absolute from the upstream login | session rejected |
| I17 | `together-only`: every other sign-in, sign-up, recovery and linking route answers `404`; `TENANT_CREATION=closed` | route absent |
| I18 | Boot gate: the block is all-or-nothing; `together-only` requires the block, HTTPS `APP_BASE_URL`, `SECURE_COOKIES=true`, `TASKOID_AUTH_MODE=better-auth` and `TENANT_CREATION=closed`; an `http` issuer is accepted only on a non-deployed (test) process | boot refused |
| I19 | Upstream outage: new logins fail; existing sessions and PATs keep working | login refused |
| I20 | Revocation: disabling the client or the person at Together stops new logins at once. Existing sessions end through the owner's "revoke all sessions", the idle limit or the absolute limit; PATs and grants are revoked individually | n/a |
| I21 | Client secret: 90 day expiry and no overlap are operated by runbook; `invalid_client` from the token endpoint is logged as an alertable event and login fails | login refused |
| I22 | Proxy trust: forwarded client addresses are honoured only from `AUTH_TRUSTED_PROXIES`, and the network policy admits only the ingress controller. The forwarded address feeds rate limiting, never authentication | header ignored |
| I23 | Rate limiting covers the sign-in start and the callback | `429` |
| I24 | Logs and errors never contain `code`, `state`, `nonce`, the verifier, any token or the client secret; the subject is logged hashed | test fails the gate |

## Configuration contract

| Key | Kind | Rule |
| --- | --- | --- |
| `SIGN_IN_POLICY` | config | `open` (default, today's behaviour) or `together-only` |
| `TOGETHER_OIDC_ISSUER` | config | HTTPS URL without query, fragment or userinfo; compared as a string |
| `TOGETHER_OIDC_CLIENT_ID` | config | format pinned from the shipped Together contract |
| `TOGETHER_OIDC_CLIENT_SECRET` | secret | never logged, never in `/api/config` |
| `TOGETHER_OIDC_OWNER_SUBJECT` | config | the exact `sub`; a non-matching placeholder denies everyone (enrolment) |
| `TOGETHER_OIDC_OWNER_USER_ID` | config | an existing Taskoid `user.id` |
| `TOGETHER_OIDC_OWNER_WORKSPACE_ID` | config | the `wsp_…` workspace the instance host resolves to |
| `TOGETHER_OIDC_REQUIRED_CLAIMS` | optional | JSON map of claims that must match exactly (for example a workspace claim, if Together emits one); a missing claim denies |
| `SESSION_COOKIE_SCOPE` | config | `base-domain` (default) or `host` |
| `AUTH_TRUSTED_PROXIES` | config | CIDR list; default keeps today's compose value |

All keys join `serverEnvSchema` and `.env.example` in the same change (doc-lint
enforces schema ⊆ example).

## Preflight against the real issuer

`scripts/together-oidc-preflight.ts` reads only public metadata, so an agent can
run it without any secret. It fails unless: discovery resolves over HTTPS, the
`issuer` matches, `S256` is advertised, `code` is a supported response type, an
allowed signing algorithm and client authentication method are advertised, every
endpoint sits on the issuer origin, and the JWKS holds at least one usable key.
Its output is attached to the cutover record.

## Consequences

- The instance cannot be signed into while Together is unreachable. Sessions and
  tokens keep working. Recovery is the tailnet listener while it exists, or an
  owner-promoted policy change.
- A second human on the instance needs a new decision: the allowlist is one
  subject by construction.
- Phase B and C are the M5 token and OAuth stories of the PRD; this ADR adds no
  credential type to them, it only fixes how the human in front of them is
  authenticated.
- A 90 day secret without overlap means a short, planned login outage at each
  rotation. Sessions survive it.

## Alternatives rejected

- **Each client talks to Together.** Impossible under the registry rules, and it
  would put a confidential secret into a CLI and a native app.
- **Better Auth `genericOAuth` or `socialProviders` as the relying party.**
  Kept as a fallback only: the callback path and the validation set would belong
  to a dependency, and nonce, RFC 9207 and signature verification must be proven
  for the installed version first. The acceptance suite is implementation
  neutral, so the fallback has to pass the same tests.
- **Together tokens as Taskoid API bearers.** Their audience is not Taskoid, API
  availability would follow Together, and ADR-0002 keeps the global account out
  of authorization.
- **An authenticating proxy in front of Taskoid.** It cannot serve the CLI, MCP
  or native clients, hides the principal from `AuthPort` and adds a second
  session layer.
- **Staying tailnet-only.** No access without a VPN, no remote MCP, and the
  `human` declaration stays unauthenticated.

## Enforcement

TYPE: the env schema is the only way configuration enters the process; `AuthPort`
returns a discriminated principal, so a use-case cannot receive two kinds.
LINT: `openid-client` joins the infrastructure libraries that may be imported
only under `server/adapters/` (dependency-cruiser rule next to `better-auth`).
TEST: the SEC suite against an in-repo mock issuer that can misbehave on demand;
config-regression tests pin the boot gate, the lockdown list and the callback
path constant. REVIEW+AI: a change to the callback path, the allowlist or the
lockdown list requires an ADR amendment.

## Open questions for Together's OIDC design

1. Issuer URL, and whether it carries a path component.
2. What `sub` is (stable, never reassigned, public or pairwise) and where the
   signed-in person can read their own value.
3. Whether a workspace or membership claim is emitted for the registering
   workspace.
4. Supported client authentication methods, signing algorithms, and whether the
   `iss` response parameter is sent.
5. Whether `end_session_endpoint` or back-channel logout exists. If back-channel
   logout ships, Taskoid adds `POST /api/auth/together/backchannel-logout` and I20
   tightens to immediate revocation.
6. How host activation is verified (DNS or HTTP challenge), which decides whether
   a tailnet-only host can ever be registered.
7. Whether `max_age`/`auth_time` are honoured, needed for the 5 minute re-auth of
   sensitive operations.
