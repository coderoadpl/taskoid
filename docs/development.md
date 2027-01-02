# Development

This repository is a copy of the agentproofarch `demo/` walking skeleton (see
[../FOUNDATION.md](../FOUNDATION.md)); the architecture it obeys is
[foundation/architecture.md](foundation/architecture.md), distilled from
[foundation/prd-agentproofarch-foundation.md](foundation/prd-agentproofarch-foundation.md).
The skeleton ships auth, foundation-owned tenants (flat `owner`/`admin` grants),
tenant resolution by domain, one tasks subdomain — todos plus the two exemplar
boards (personal + team) — flowing through every layer, a full CLI and a web SPA.
The agent rules are in [../CLAUDE.md](../CLAUDE.md).

New here? Read [foundation/first-feature.md](foundation/first-feature.md) — it
adds a real resource end-to-end in 30 minutes.

The repository is a pnpm workspace whose package boundary is the license
boundary (PRD §11.1): the Apache-2.0 packages `packages/domain`,
`packages/contract`, `packages/client`, `packages/auth-client`,
`packages/cli` (the `taskoid` binary) and `packages/mcp` (the MCP server), and the `FSL-1.1-ALv2` `server/` (use-cases,
ports, adapters, the Hono app and `server/drizzle` migrations) and `web/` (the
SPA). Every script runs from the repository root. The foundation docs still
say `core/domain`, `apps/web` and so on;
[../FOUNDATION.md](../FOUNDATION.md) §Path mapping translates each to its
Taskoid path.

## Quickstart

```bash
corepack enable && corepack prepare --activate
pnpm install --frozen-lockfile
pnpm run db:up        # Postgres 16 on 46354 + Mailpit (SMTP 46325, UI 46380)
pnpm run db:migrate
pnpm run db:seed      # demo user + two tenants + todos
pnpm run dev:web      # frontend: Vite + hot reload on 46381 — the canonical dev path
```

After the first migrate and seed, `pnpm dev` starts everything in one terminal:
it runs `db:up`, then `dev:server` and `dev:web` side by side. Ctrl-C stops
both, and when either one exits the other is stopped too.

`pnpm run db:down` stops the stack again. `dev:web` is where **all frontend
work** happens; Vite proxies `/api` to the API on 46317, so run `dev:server`
beside it. For a prod-like page (the server serving a built bundle instead of
the Vite dev server):

```bash
pnpm run build:web
pnpm run dev:server   # API + built SPA on http://acme.localhost:46317
```

Open **http://acme.localhost:46317** and **http://globex.localhost:46317** —
sign in as `demo@taskoid.test` / `demo-taskoid-1234`. Each tenant domain
shows its own isolated todos (and its own accent color). On `localhost` browsers
reject cross-subdomain cookies, so you sign in per tenant domain; on a real base
domain one session spans all tenant subdomains. `dev:server` serves whatever
`dist/web` holds (a gitignored build) — after a contract change an old bundle
fails every page, so rebuild or use `dev:web`. Magic links and reset mails land
in Mailpit at `http://localhost:46380`; there is no in-app dev email route.

### The seed

`pnpm run quickstart:probe` holds this table and the CLI hello below true:

| Seeded | Value |
|---|---|
| Account | `demo@taskoid.test` / `demo-taskoid-1234` |
| Tenant 1 | `acme` — *Acme Sp. z o.o.*, demo user is **owner**, domain `acme.localhost` |
| Tenant 2 | `globex` — *Globex Corp*, demo user is **admin**, domain `globex.localhost` |
| Members | `alice@example.com` (acme, tagged `vip`, `early-adopter`), `mag@example.com` (acme, no account yet), `bob@example.com` (globex) |
| Todos | two in `acme`, one in `globex` |

With `pnpm run dev:server` running, the CLI hello is:

```bash
pnpm --silent run cli --json health
pnpm --silent run cli login --email demo@taskoid.test --password demo-taskoid-1234
pnpm --silent run cli whoami
pnpm --silent run cli tenant switch acme
pnpm --silent run cli whoami
pnpm --silent run cli todo list
```

<!--release-version-->
```json
{
  "ok": true,
  "data": {
    "version": "0.1.0",
    "sha": "unknown",
    "status": "ok",
    "database": "up"
  }
}
```
<!--/release-version-->

```text
signed in as demo@taskoid.test
demo@taskoid.test (no tenant selected)
active tenant: Acme Sp. z o.o. (acme)
demo@taskoid.test @ Acme Sp. z o.o. (acme, staff: owner)
- Wdrożyć walking skeleton na produkcję  (todo-wal)
- Sprawdzić izolację danych między tenantami  (todo-ten)
```

### Native dev stack

`db:up` and `db:down` use Docker Compose (`docker-compose.dev.yml`, project
`taskoid-dev`) whenever a Docker daemon answers, and a native per-user stack
otherwise; `TASKOID_DEV_STACK=docker|native` forces one. The native stack:

- **Postgres 16** from `TASKOID_PG_DIR` (default `~/.local/share/taskoid-pg`):
  binaries in `pkg/package/native/bin`, data in `data/`, log `postgres.log`,
  socket dir `run/`. `db:up` starts it with `pg_ctl -w` when it is down and
  creates the `DATABASE_URL` database (default `taskoid`) when it is missing; it
  never runs `initdb`, and it refuses a `DATABASE_URL` that does not point at
  `localhost` on `DB_PORT`.
- **Mailpit** from `TASKOID_MAILPIT_BIN` (default
  `~/.local/share/taskoid-mailpit/bin/mailpit`), detached on `127.0.0.1` with
  SMTP 46325 and HTTP 46380; pid file and log in `TASKOID_STATE_DIR` (default
  `$XDG_STATE_HOME/taskoid`, else `~/.local/state/taskoid`). A pid is trusted
  (reported as running, or stopped by `db:down`) only while that process is
  the configured Mailpit binary; any other pid file is removed as stale.

`DB_PORT`, `MAILPIT_SMTP_PORT` and `MAILPIT_API_PORT` move the ports in both
modes. When changing them, point the dev server at the matching `DATABASE_URL`
and `SMTP_PORT`. The test harnesses ignore `SMTP_PORT`: they send to
`MAILPIT_SMTP_PORT` and read `MAILPIT_API_URL` or build it from
`MAILPIT_API_PORT`. The instance is created once, without root, from the
`@embedded-postgres/linux-x64@16.15.0-beta.19` npm package:

```bash
base=~/.local/share/taskoid-pg
mkdir -p "$base/pkg" "$base/run" && cd "$base/pkg"
npm pack @embedded-postgres/linux-x64@16.15.0-beta.19
tar -xzf embedded-postgres-linux-x64-16.15.0-beta.19.tgz
node -e "const fs=require('fs'),p=require('path');for(const l of require('./package/native/pg-symlinks.json'))fs.symlinkSync(p.basename(l.source),p.join('package',l.target))"
printf taskoid > "$base/pwfile"
package/native/bin/initdb -D "$base/data" -U taskoid --auth=scram-sha-256 --pwfile="$base/pwfile"
rm "$base/pwfile"
printf "port = 46354\nlisten_addresses = 'localhost'\nunix_socket_directories = '%s'\n" "$base/run" >> "$base/data/postgresql.conf"
```

## CLI — the agent feedback loop

```bash
pnpm --silent run cli login --email demo@taskoid.test --password demo-taskoid-1234
pnpm --silent run cli --workspace acme project list
pnpm --silent run cli --workspace acme project create --key WEB --name Website
pnpm --silent run cli --workspace acme status-set list --project WEB
pnpm --silent run cli --workspace acme task add Write the homepage copy --project WEB
pnpm --silent run cli --workspace acme --dry-run task complete WEB-1
pnpm --silent run cli --workspace acme --json task get WEB-1
pnpm --silent run cli logout
```

For a Tailscale single-owner server, use `origin use <url> --auth-mode tailscale-single-owner` instead of `login`. Set `--actor` / `TASKOID_ACTOR` and `--session` / `TASKOID_SESSION` for writes. See the [Tailscale CLI setup](tailscale-single-owner.md#cli-bez-logowania).

On a machine that must never hold an API token, select the [ztab transport](#cli-without-a-token-the-ztab-transport) instead of `login`.

Command tree (PRD §24.6 names for the M1 resources; the older name stays as an
alias):

| Group | Commands |
|---|---|
| projects | `project list\|get\|create\|update\|archive\|unarchive\|delete\|restore` (aliases `show`, `add`) |
| statuses | `status-set list\|get\|create\|update\|delete --project <KEY\|prj_>` (group alias `status`; `show`, `add`; `--project-id` still accepted) |
| sections | `section list\|get\|create\|update\|archive\|delete --project <KEY\|prj_>` (aliases `show`, `add`) |

| tasks | `task list\|get\|add\|update\|move\|complete\|reopen\|cancel\|delete\|restore\|bulk` (alias `show`; `task add --quick "<text>"`) |
| comments | `task comment add <ref> <body…> [--kind <kind>]`, `task comment list <ref>`, `comment edit\|delete\|restore <cmt_…>` |
| labels | `label list\|create\|update\|delete\|restore`, plus `label rename <id> <name>` (alias `add`) |
| audit, trash | `audit list\|revert <aud_…>`, `trash list` |
| identity | `me`, `whoami`, `workspace show\|update`, `version`, `health` |
| diagnostics | bare `status` (the `status-set` alias without a verb), `doctor [--server]`, `schema <command>\|--list` (`GET /llms.txt` points agents at them; session workflow: [taskoid-sync skill](skills/taskoid-sync/SKILL.md)) |
| auth, origins | `register`, `login`, `login-link`, `logout`, `account change-password\|request-password-reset`, `origin list\|use` |
| foundation | `tenant list\|create\|switch`, `todo list\|add`, `card list\|add\|move`, `member …`, `staff …`, `domain …`, `public profile` |

`--project` is required on `list` and `create`. On the other status and section
verbs it is optional; when given, the command refuses (`validation`, exit 2)
a status or section that belongs to another project, and lets the server answer
when the entity no longer exists, so an idempotent retry of a delete still replays.

The `comment edit`, `comment delete` and `comment restore` commands require either
comment authorship or a human workspace owner with an active session. Agent
attribution to the owner’s account does not grant the owner exception, and agent
deletions still require a human-approved proposal.

Global flags work before or after the command: `--json` (exactly one envelope
on stdout), `--origin <url>` (alias `--api-url`), `--workspace <slug>` (alias
`--tenant`), `--dry-run` (every write that has a server preview; any other
command refuses it with `validation`, exit 2, and sends nothing), `--idempotency-key <key>`
and `--quiet` (no success line in human mode; errors and `--json` still print).
`TASKOID_ORIGIN` and `TASKOID_WORKSPACE` take precedence over the older
`TASKOID_API_URL` and `TASKOID_TENANT`.

Every command supports `--json` and exits with a code mapped from the error
taxonomy (`validation`=2, `unauthorized`=3, `forbidden`=4, `not_found`=5,
`conflict`=6, `workspace_not_found`=7, `internal`=10).

### CLI without a token: the ztab transport

Optional. With it the CLI and `taskoid mcp` start `ztab call` from
[zero-trust-ai-bridge](https://github.com/chomamateusz/zero-trust-ai-bridge) for
every request; that broker makes the HTTP request and adds the token. The CLI
needs no login, ignores any stored credential and sends no `Authorization` header.

```bash
taskoid origin use https://taskoid.example.com --transport ztab:example-pool/taskoid
taskoid --workspace acme task list
taskoid origin use https://taskoid.example.com --transport none   # connect directly again
```

`TASKOID_TRANSPORT=ztab:<pool>/<secret>` does the same for one process and wins over
the profile; `none` selects a direct connection. Any other value is refused
(`validation`, exit 2), never replaced by a direct request. A profile that still
stores a credential must be signed out first. `ztab` must be on `PATH`; it runs
without a shell and gets the environment without any `TASKOID_*` variable, so its own
settings apply and no Taskoid credential reaches it. A token that you keep in a variable
with another name (`login --token-env <name>`) is not recognised; do not set one. The
request body goes to its stdin; the URL (including a search text) and the headers
below are arguments, visible in the local process list.

Inside the Taskoid checkout the CLI selects the local dev server by itself. While the
active origin uses a broker, it refuses that change (`validation`, exit 2) instead of
connecting directly: pass `--origin <url>` or set `TASKOID_ORIGIN`, for the broker origin
or for the local server. `origin list`, `origin use` and `version` send nothing and still
work.

**What the owner of the secret allows.** The host of the origin, the methods `GET`,
`POST`, `PUT`, `PATCH` and `DELETE`, paths under `/api/` (`/api/v1/` covers the
resources; `status`, `doctor` and `health` also read `/api/health…`), the placement
`header:Authorization:bearer`, and approval `auto`, because a call that waits for an
approval fails (below). These request headers are the complete set:

| Request header | Sent | In the ztab secret |
|---|---|---|
| `Idempotency-Key` | every request | `--allow-header` |
| `Taskoid-Source` | every request | `--allow-header` |
| `Taskoid-Host` | every request (in Tailscale mode, writes) | `--allow-header` |
| `X-Tenant` | when a workspace is selected | `--allow-header` |
| `Taskoid-Actor`, `Taskoid-Session` | writes in Tailscale mode only | `--allow-header` |
| `If-Match` | versioned writes | always admitted |
| `Content-Type` | set by ztab for a JSON body | always admitted |

`taskoid mcp` sends `Idempotency-Key` on writes only, and `public profile` sends none
of these headers. Of the response headers the CLI needs `Content-Type`. It also reads
`Idempotent-Replayed`, which ztab does not return, so `idempotentReplayed` is missing
from the output of a replayed write. Versions come from the body, not from `ETag`.

One command can make several requests, and ztab counts each against the secret's
per-minute and per-day limits.

**Errors.** Broker failures are ordinary problems with `details.broker: "ztab"` and
`details.reason`:

| Situation | `code` | Exit |
|---|---|---|
| `ztab` missing, not startable, timed out (75 s) or unable to reach the server | `unavailable` | 8 |
| refused by policy, secret not granted, header not admitted, request rejected by the owner | `forbidden` | 4 |
| waits for an owner approval (`reason: broker_approval_pending`, with `projectId`) | `conflict` | 6 |
| ztab credential missing or expired | `unauthorized` | 3 |
| ztab rate limit | `rate_limited` | 9 |
| request body over the ztab limit | `payload_too_large` | 2 |
| response body that ztab leaves out: over its limit (`reason: response_too_large`), or of a type or encoding it does not deliver (`reason: response_not_delivered`) | `internal` | 10 |
| output that is not a ztab answer | `internal` | 10 |

An answer that has no body, such as a 204, is a normal success.

**Retries.** The CLI starts one command per request and never repeats it. For a failed
write, `details.idempotencyKey` is the key it used and `details.mayHaveRun` says
whether Taskoid may have received it, or still will after an approval. Repeat such a
write only with `--idempotency-key <that key>`; a plain rerun generates a new key and
can apply the change twice.

**Ending.** On its own deadline, a cancelled request, or `SIGINT`, `SIGTERM` or `SIGHUP`,
the CLI ends `ztab` and every process it started: `SIGTERM`, then `SIGKILL` after one
second. Only a `SIGKILL` of the CLI itself cannot do that; `ztab` then stops waiting after
45 s. On Windows only the `ztab` process itself is ended.

**What does not work.** `login`, `login-link`, `register`, `logout`, `account …`,
`token create` and `token rotate` are refused (`validation`, exit 2): each needs or
prints a credential. `hook` and `wrap` record no session (`reason: "transport"` in
`hook --json`), because one broker call takes longer than the hook budget; use
`taskoid worklog …` or the MCP tools. The CLI and MCP server never open the live event
stream, so nothing else depends on it. `import todoist` still reads Todoist directly
with its own token file; only its Taskoid requests go through ztab.

Every command's `--json` output and exit code is pinned by a golden in
`packages/cli/goldens/` (NFR-17). `pnpm run test:integration` replays the
scenario in `server/app/cli-goldens.integration.test.ts` with the bundled CLI
against a freshly seeded server and compares each envelope after the one
normalizer in `scripts/cli-goldens.ts`; `check` fails while any command lacks
a golden that calls it by its canonical name (an alias invocation does not
count) or any alias lacks one of its own. Goldens change only through
`pnpm run cli:goldens:update` (needs `db:up`).

The normalizer rewrites only values that differ between two runs of the same
scenario against a freshly seeded server; every other byte of the envelope is
compared exactly:

- the scenario's temporary work directory, as created and as its resolved real
  path (macOS `/var` → `/private/var`), becomes `<work-dir>`, so the local
  `repo resolve` and `migrate todoist-json` goldens pin paths below it;
- the server origin (an ephemeral port) becomes `<origin>`;
- public ids (`prj_…`), UUIDs (dashed, or 32 bare hex digits as in a personal
  workspace slug) and Better Auth ids become `<prj#n>`, `<uuid#n>` and
  `<auth-id#n>`, numbered per kind in first-seen order across the whole run, so
  a later golden that repeats an id still shows it is the same entity; a Better
  Auth id is recognised only as a whole string value or after `personal-`,
  never inside prose;
- ISO-8601 instants become `<timestamp>` (calendar dates stay);
- the values of the own keys `token`, `host` (the CLI machine's hostname),
  `requestId`, `nextCursor` (when not null), `contentVersion` and `today` (the
  portfolio's server-side date) are masked,
  and a semver `version` becomes `<version>` so a release bump does not
  rewrite the corpus (integer entity versions stay);
- a string value that is itself a JSON object or array (the `text` of an MCP
  tool result) is parsed, normalized by these same rules and re-serialized, so
  its ids, `nextCursor` and other volatile values are masked as well.

The published package runs a bundle, not the sources
([ADR-0017](decisions/0017-cli-bundle-and-single-file-binary.md)):

```bash
pnpm run build:cli          # packages/cli/dist/taskoid.cjs (esbuild, CommonJS)
pnpm run build:cli-binary   # dist/taskoid, a Node SEA single-file executable
pnpm run cli:bench          # cold-start medians of the tsx, bundle, SEA and bun variants
```

`pnpm pack` in `packages/cli` rebuilds the bundle in `prepack`, so a clean
checkout packs a working artifact. The bundle already contains the workspace
packages, so the CLI lists them as `devDependencies` (each carries the
placeholder version `0.0.0` that pack needs to rewrite `workspace:*`); only
real npm modules stay runtime dependencies.

Release preparation runs `pnpm run release -- <major|minor|patch>` on a
`release/vX.Y.Z` branch; it bumps the root and `packages/cli` manifests together
and inserts the changelog marker without committing, tagging or pushing. The
CLI reports its own manifest's version, and `doc-lint` fails when the two
manifests disagree.

## CLI state, lock cutover and hook recovery

Use a private local state directory on one host (macOS or Linux, Node 24.15.0 or a newer 24.x build with `node:sqlite` and `unix-excl`). Do not share, sync or mount CLI state over the network. SQLite holds an uncommitted write transaction on a permanent file under `locks/`; the file holds no credentials or queued data. Never unlink, replace or open these sidecars with other tools while commands can run. Death releases the lock, not the file. A suspended command remains the owner. Config updates wait at most 15 seconds for admission (`unavailable`, exit 8); hooks defer within their own budget.

**Upgrade together.** Drain writers, scheduled hooks and `wrap`, stop long-running `taskoid mcp` processes (including pending saves), then replace all launchers and restart them. A legacy `oauth-refresh.lock` or hook `locks/*.lock` blocks upgraded writers regardless of age. Preserve any abandoned legacy lock outside that namespace only during a verified offline cutover. Its absence cannot stop an old binary from starting later. Never mix versions on shared state: use separate homes, outboxes and independent sign-ins if necessary. Drain again before downgrading. Older flushers cannot see new `.v3` entries and older config readers may reject the grant fingerprint saved during OAuth refresh. Use a separate home and sign in again rather than editing the config. No cleanup is needed after a crash of an upgraded client.

`taskoid status` and `taskoid doctor` include local outbox counts even offline. `pending` in these counts includes delayed and authentication-deferred entries; `parked` needs attention, and `blocked` includes unreadable entries and damaged or divergent session state. A `session` reason isolates that session without discarding its records or stopping other sessions. Recovery syncs the session directory before clearing an interrupted admission. `hook --json` retains its destination-wide pending count (including parked records); retained work is not `dropped`. All commands below also accept `--outbox-dir <path>`; otherwise they use `TASKOID_OUTBOX_DIR`, then `$XDG_STATE_HOME/taskoid/outbox` (default `~/.local/state/taskoid/outbox`).

```sh
taskoid sync --list
taskoid sync
taskoid --origin https://example.test --workspace acme sync --replay <digest>
taskoid --origin https://example.test --workspace acme sync --replay <digest> --confirm-log <wl_id>
```

Listing is local and read-only; it shows full digests, not payloads. Bare sync retries eligible work, not parked records. Each pass recovers once, rotates its starting destination and serves up to four destinations at a time. Manual sync can refresh OAuth under the config lock during the identity check; background hooks do not refresh. Authentication deferral still returns exit 3 on repeated sync; a busy lock returns exit 8.

Hook sync never sends through ztab or falls back to a direct request. A skipped broker destination stays pending. If nothing else fails, sync still exits 0 and reports the skipped count, reason and action (`data.skipped` in JSON). Use an authorized direct profile for that destination before retrying.

A plan admitted while signed out binds to the first sign-in for its origin and workspace. Otherwise, a replacement token or new OAuth grant parks an unsent plan with reason `scope`, even for the same account. `sync --list` and `doctor` show the scoped recovery command. Check the recipient and workspace with `whoami`; only if they are the intended recipient, substitute `data.userId` and the listed digest below:

```sh
taskoid --origin https://example.test --workspace acme --json whoami
taskoid --origin https://example.test --workspace acme sync --replay <digest> --confirm-user <userId>
taskoid sync
```

Replay checks the current server identity and releases only that digest. The final sync delivers the following events in order. A missing or mismatched recipient cannot authorize a change of sign-in (exit 6). `--confirm-user` requires explicit origin, workspace and digest. It cannot be combined with `--confirm-log` or applied after a PUT may have been sent (exit 2). Rotating the same OAuth grant preserves the admission binding, not permission to repeat an ambiguous PUT.

A confirmed PUT is never repeated: its saved WorkLog ID is used to post the original event, even after 24 hours. Children can use that ID before the parent event succeeds. A newer confirmed sequence replaces a stale ID; an older acknowledgement cannot roll it back. An unanswered PUT may be retried with the identical key and credential only before 24 hours. A retained receipt, clock reversal or uncertain old PUT is not proof of delivery. For an unknown target (including pre-upgrade `.json` entries), first independently verify the historical WorkLog ID and account. `--confirm-log` requires read access, verifies the installation, harness, thread/session and agent, then sends **only** the event. A matching current session alone cannot prove the historical ID. If unsure, leave the record parked. This does not resolve eventless updates with an unknown outcome.

There is no background daemon or age eviction. After 12 transient failures at one stage the entry parks. Pending, parked, legacy and malformed files share 1,000 slots and a 64 MiB delivery budget (256 KiB record ceiling, with transition space reserved). New work that will not fit returns `skipped` / `outbox-full`, `queued: false`; earlier work is not evicted. Keep the directory private: entries include work metadata. Preserve unreadable bytes, restore access or repair from a verified backup offline. The guarantee starts with local publication; interruption before admission, disk failure, power loss and remote effects of already dispatched requests are not covered by process exclusion.

## Swift API fixtures

Run `pnpm run db:up` then `pnpm run apple:fixtures:update` after an intentional
change to an Apple allow-listed response or to the error or sync code lists.
The recorder boots a freshly seeded `taskoid_apple_fixtures` database and
captures HTTP status, envelope and any ETag or replay header. It reuses the
CLI normalizer and fails on any timestamp that is not millisecond UTC
(`YYYY-MM-DDTHH:MM:SS.mmmZ`). Every fixture gets one placeholder instant
except `tasksQuick.json`, which keeps the dates the server computed from the
fixed reference clock. Normal integration runs compare these files and fail on
a fixture that no request recorded; update mode deletes such files. `check`
checks operation coverage and the code lists without Postgres. Commit the regenerated JSON alongside
its source change and run `apple/scripts/gate.sh spm` to exercise the Swift
client against it. See [the Apple README](../apple/README.md#recorded-api-fixtures).

## The two gates

```bash
pnpm run check   # static gate: typecheck + lint + lock-lint + depcruise + license-check + apple:license-check + knip + doc-lint + coverage + probes
pnpm run smoke   # runtime gate: real server boots, CLI drives the full flow
```

- **`check`** runs typecheck, ESLint (layer boundaries), `lock-lint`,
  dependency-cruiser, `license-check` (every Apache package under `packages/`
  declares Apache-2.0, carries its text, and pulls in only allow-listed licenses
  across its whole production dependency closure), `apple:license-check` (every
  pin in the `apple/` `Package.resolved` files maps to an allow-listed licence,
  [ADR-0020](decisions/0020-native-clients.md)), `knip`, `doc-lint` (docs ↔ enforcer config, injected
  counts, release-version regions and manifest versions, env schema ↔ `.env.example`, dead links),
  vitest with coverage (`node`/`web`/`config`), and then the compiler/gate probes (`pnpm run test:probes`)
  in a separate single-fork run without coverage across **<!--count:test-files-->353<!--/count--> test files**; coverage thresholds are
  a ratchet floor, so a regression fails the gate. Besides Node and pnpm,
  `check` needs GnuPG (`gpg`, `gpgconf`) and coreutils `sha256sum` on `PATH`:
  `scripts/backup-scripts.test.ts` runs the backup and restore scripts against
  the real tools and stops with a prerequisite error when one is missing.
- **`smoke`** recreates an isolated `taskoid_smoke` database, boots the
  real server (`entry.node.ts`) and drives health → sign-in → todos →
  unauthorized through the CLI, asserting taxonomy exit codes, then builds the
  single-file binary and checks `--version`, `health --json` and an
  authenticated `task list --json` within the NFR-6 budget times 3. **Done =
  `check` green AND `smoke` green.**

CI asks Docker to choose free host ports for Postgres and Mailpit, avoiding
collisions with Linux's ephemeral ports ([#75](https://github.com/coderoadpl/taskoid/issues/75)).
The test harnesses receive those endpoints through the environment; local defaults are unchanged.

Two more levels run outside `check` (browser + Postgres) —
<!--count:integration-tests-->520<!--/count--> integration tests against a real
Postgres (the backup-snapshot integration also requires `psql` on `PATH`) and <!--count:e2e-tests-->56<!--/count--> Playwright tests across
<!--count:e2e-specs-->22<!--/count--> spec files. `task-relations.spec.ts`
links a blocker from a task row, checks the blocker marker on the list and
board, and verifies that unlinking clears relation-only blocking without
removing an independent manual lock. `quick-add.spec.ts` runs the two US-025
checks against a pinned browser clock (`page.clock`), and `day-views.spec.ts`
renders Today and Upcoming from tasks created on fixed days. `task-board.spec.ts`
runs the two US-026 checks: a pointer drag to Review sends exactly one `PATCH`
carrying the status and the rank anchors, and the WIP header reads
`visible / full · limit` and turns amber past the limit without blocking the
move; a third test drives the keyboard drag and its Undo. `inspector.spec.ts`
opens a task in the inspector at 1440, 1000 and 600 pixels (docked, overlay,
full screen), adds a comment and changes the priority, then checks that the
comment, the audit line and a real work log, linked to the task through the
work log API, sit in one oldest-first timeline and that a reload keeps the task
open. `projects.spec.ts` creates a top-level project and a nested subproject
from the sidebar, the page header and the command palette, then renames,
recolors and reparents one and checks the hierarchy after a reload; a second
test opens the edit dialog at 390 pixels. `shortcuts.spec.ts` presses
every available shortcut on a pinned browser clock (so the `g` sequence
timeout is deterministic), walks the board column by column past a collapsed
Done column and drives both #35 sequences; `palette.spec.ts` runs every
command palette group and command, including the language switch to Polish
and back, the Tab scope cycle, the copy commands, the F6 focus cycle and the
key hints wrapping at phone width.
`live.spec.ts` covers US-028: a card created from a second browser context
appears on an open board within 2 s, and an agent edit written straight into
the `taskoid_e2e` audit log (there is no agent sign-in path yet) shows the
amber agent pulse on the card and on the sidebar project count.
`overview-portfolio.spec.ts` seeds a pillar, a subproject, an epic with a
completed and a blocked task and an active work log through the API, then checks
the overview hierarchy, rollups, epic percentage, the inspector opening from
"Needs attention" and the Open thread link at 1440 and 390 px, and the portfolio
bar and phone cards without horizontal overflow.
`oauth-connected-apps.spec.ts` boots its own server with `OAUTH_SERVER=on` on
port 29393 against `taskoid_e2e`, follows an unauthenticated authorize request
through login (`returnTo`) and consent, exchanges the code, then revokes the
grant from Settings → Connected apps and checks the access token is refused.

`together-sign-in.spec.ts` covers the Together sign-in (ADR-0022). Playwright
boots a second server, `scripts/e2e-together-server.ts`, on port 29391 with its
own `taskoid_e2e_together` database, the `TOGETHER_OIDC_*` block, the seeded
demo owner linked through `db:link-owner`, and `scripts/mock-oidc-issuer.ts`
listening on port 29392. The spec checks that the dormant harness shows no
Together button, that the linked owner lands on `/app`, that another subject is
denied and sees only its own id, and that a replayed callback URL fails even
with the original binder cookie.

`closed-registration.spec.ts` covers `SIGN_IN_POLICY=closed-registration` without
mail (ADR-0023). It creates `taskoid_e2e_closed`, runs `db:first-account` with
`FIRST_ACCOUNT_HOST` and boots its own server on port 29394. It checks that sign-up
and mailed reset are gone, sets the password through the link of
`db:password-link`, checks that the link does not work twice, signs in and creates
an API token bound to an agent.

```bash
pnpm run test:integration   # repositories, against a real Postgres
pnpm run e2e                # real Chromium over the real stack
```

<!--count:config-regression-->180<!--/count--> config-regression probes guard the
boundary (the license boundary between `packages/` and `server/` included), license allow-list, island-core and migration rules — most feed a violating fixture and
assert the gate still goes red
([ADR-0004](foundation/decisions/0004-no-exceptions-enforcement.md)).

## Live updates

Every signed-in tab opens one `GET /api/v1/events/stream` (server-sent events)
and turns each `change` into TanStack Query invalidations, batched per 100 ms;
events carry ids and sequence numbers, never entity state. The island lives in
`web/src/features/live/` (`core/` is the pure state machine): it reconnects
with `Last-Event-ID`, backs off from 1 s to 30 s, falls back to polling
`GET /api/v1/changes` every 15 s after three failed opens, and closes the
stream once a tab has been hidden for 30 s (a refetch of everything follows
when it is shown again). A `reset` event, an expired cursor or a resume
refetches every query. Vercel functions cannot hold a stream, so there the
stream answers `unavailable` and the tabs poll. Another actor's change flashes
the row or card for 180 ms; an agent's change adds an amber dot to the row,
the card and the sidebar project count for 60 s.

## Snapshot replay

`@taskoid/client` exposes `createSyncClient` and `createSyncTransport`. Bind an
instance to the account and workspace IDs from `/api/me`, an HTTPS origin,
a fixed authorization header and a workspace selector. Plain HTTP is only
for loopback development (`localhost`, `127.0.0.1`, `[::1]`). The transport
checks the resolved account and workspace before each sync; it omits cookies
and does not follow redirects. Create a new transport when credentials change.

A `SyncStore` gives each canonical origin/account/workspace its own snapshot,
cursor and ordered outbox. The store returns detached state and preserves the
markers written by the client. `update` may wait for storage before or after
an atomic commit; it must apply the transform to the latest state at the point
of commit, with no asynchronous gap between the transform and the commit.
`withSyncLock` serializes syncs for that scope but is not a transaction held over
HTTP: enqueues can commit during sync. Use the same `SyncStore` object for all
reference clients that share a store in one runtime.

A new client exposes no cached projection until it verifies the scope online
and installs its own authorized snapshot, even with the same receipt binding.
An established client keeps its confirmed projection through a transient
disconnect or until a routine refresh commits its replacement. A confirmed
scope loss clears the matching stored projection without removing the outbox,
even if a reset already hid the projection. An ambiguous task write denial
(forbidden, insufficient scope or not found) blocks that command. If the sync
is still current, it rechecks snapshot access: the read denial, not the write
rejection alone, clears the projection. Otherwise the latest sync does its own
authorization without an extra read by the superseded sync.

Use `sync(true)` for an explicit reset. It hides the shared scope's projection
before waiting for the sync lock; a known cursor's 410 also hides it and starts
fresh in the same sync, without adopting the feed's cursor. The old projection
stays hidden until a fresh authorized snapshot commits. A newer explicit reset
cancels older work with `phase: 'superseded'` rather than a version conflict;
cursor expiry and confirmed scope loss do not cancel queued ordinary syncs.
A submitted write still records an acknowledgment or definitive rejection; a
terminal rejection is returned as `phase: 'replay'`, even after a reset. No
further command starts in the superseded sync. A successful snapshot replaces
the projection and removes reconciled acknowledgments atomically. The sequence
is not an access revision: every authorized online sync fetches a full snapshot
even at an unchanged sequence, plus one after successful replay. When pending
work has a visible cursor, one small feed request also checks for expiration.

Replay supports adding a comment and updating a task with its original
`If-Match`. Generate each command ID once. The client records the first
possible dispatch before sending; retries preserve the ID, payload, first
attempt and precondition. An uncertain command becomes blocked at 24 hours or
on a clock rollback, before credential continuity is considered. Within the
window it can replay on restart only if the trusted local credential lifecycle
provides the same `receiptBinding` (a randomly generated UUIDv4, not a credential
or a credential derivative). Persist and reuse the marker only for a provably
unchanged credential/session and grant set; rotate or discard it on replacement,
sign-out, grant changes or uncertain continuity. `/api/me` confirms account and
workspace, not continuity of grants. Never derive the marker from those IDs.
The built-in transport uses an instance-only marker by default because it binds
a fixed authorization header. A custom transport that doesn't explicitly
attest continuity cannot retry an uncertain dispatch, even on the same object.
Absent or mismatched proof blocks the original entry with `receipt_binding_changed`;
its ID and payload remain in the outbox and later entries wait for reconciliation.
A blocked rejection keeps only an allow-listed error code and a fixed local
message. Reads (including cold opens) expose the same classification; legacy
rejection diagnostics are normalized when a snapshot commits or confirmed scope
loss is applied. The original locally authored command is preserved. This
client-side rule does not change server receipt lookup or authorization policy.

This TypeScript reference coordinates invalidation and publication only in one
runtime with the same store object. Durable credential binding, offline restore
after cold start, and a cross-process generation fence with atomic snapshot and
outbox reconciliation belong to the native store in US-064. This implementation
provides neither the native storage nor a reconciliation UI.

## Web language and appearance

Keep product copy in `web/src/lib/copy.ts` and interpolated messages in `web/src/lib/phrases.ts`. `no-literal-ui-copy` checks JSX text and user-facing props, including nested input accessibility labels; its allowlist is limited to shared product references and demo data. API errors are presented using translated error categories; diagnostics are sent to observability instead of being shown as untranslated server prose.

Language defaults to the current workspace locale, using the last resolved value for that user and workspace during startup. Without a known workspace locale, it falls back to the first supported browser language. The explicit override is stored per user in the browser. Theme, color scheme and density share the existing appearance record. Sidebar collapse state is scoped to the workspace on that browser.

## Adding a resource

```bash
pnpm run new:resource -- <singular-name> --prefix <registered-prefix>
pnpm run new:island -- <name>               # e.g. personal-board
```

The resource scaffolder generates the files a resource owns and prints an
ordered checklist for the shared files you wire by hand; the island scaffolder
creates a rung-1 island core
([ADR-0005](foundation/decisions/0005-client-application-state.md)). Full
walkthrough: [foundation/first-feature.md](foundation/first-feature.md).

## Tenant resolution

Per request: (1) exact custom-domain match in `tenant_domains`, (2) subdomain of
`APP_BASE_DOMAIN` (subdomain = tenant slug), (3) `X-Tenant` header (CLI).
Membership is verified in every case.

## Self-host with Docker

```bash
cp .env.example .env     # set BETTER_AUTH_SECRET; for real TLS also set APP_BASE_URL
                         # (https), APP_BASE_DOMAIN and SECURE_COOKIES=true
docker compose -f docker-compose.prod.yml up -d --build
#  -> postgres + app; the entrypoint migrates on startup, then serves API + SPA
#     on http://localhost:46317. Add SEED_ON_START=true to .env for demo data.
docker compose -f docker-compose.prod.yml --profile edge up -d --build   # + Caddy on-demand TLS
```

Backup and restore for this target live in [`ops/backup/`](../ops/backup/README.md):
create `secrets/backup-passphrase`, then add `--profile backup` (hourly encrypted
`pg_dump`, verified before it is published) and optionally
`--profile backup-offsite` (S3-compatible copy). `RESTORE_CONFIRM=<database>
./ops/backup/restore.sh <artifact>.dump.gpg` restores. `pnpm run dr:drill`
times the whole backup-and-restore cycle on the dev stack; `pnpm run demo:m1`
is the M1 agent demo ([demo-m1.md](demo-m1.md)).

### Upgrade

1. Back up the database (`ops/backup/backup.sh`, or check that the `backup` profile published a fresh artifact).
2. Pull the new release.
3. Migrate: the Docker entrypoint migrates on startup; a native server needs `pnpm run db:migrate` against its `DATABASE_URL` first.
4. Start the server and wait for `GET /api/health/ready` to answer 200. It answers 503 while migrations are pending, and `/api/health` then reports `migrations.state: "pending"`.
5. Run `taskoid doctor --server`: the `migrations` check must pass.

## Taskoid error contract

Taskoid replaces the foundation error envelope with [RFC 9457 problems](errors.md)
on v1 and legacy app routes; Better Auth's own responses are excluded.
CLI `--json` prints the same problem, while successes stay `{ok: true, data}`.
The client exposes `code`, `detail`, `requestId` and optional `details`.
New Taskoid ids use UUIDv7 in storage; task responses expose lowercase
`tsk_<26-character Crockford base32>` ids. The contract converts ids, while
cursors remain opaque and repositories continue to use UUIDs.

## Workspace M1 (US-007)

`taskoid me --json` returns the current workspace, actor, and Inbox.
`taskoid workspace show --json` reads the settings, and
`taskoid workspace update --locale pl --timezone Europe/Warsaw --week-start 1 --json`
writes them through the shared pipeline. The existing CLI profile or
`--tenant <slug>` selects the workspace. `user.id` uses the public `usr_…`
format only for UUIDs; other provider ids remain opaque strings. The new
endpoints are `GET /api/v1/me` and `GET/PATCH /api/v1/workspaces/current`.
The migration and seed preserve existing tenant keys, fill in missing Inboxes
and actors, and do not delete data. See [ADR-0016](decisions/0016-personal-workspace-provisioning.md).

## Trash, revert, bulk, and background jobs (m1-09)

- `taskoid task delete <id|ref>` moves a task and its live subtasks to the trash
  in one write, with one audit event per task. `taskoid task restore
  <id|ref>` restores exactly that group. `taskoid trash list [--type task|project|label|epic|comment] [--all]`
  lists trashed items with `deletedAt` and the actor who deleted them. Projects
  and labels use `project restore` and `label restore`; comments use `comment restore`.
- `taskoid audit revert <aud_…>` restores the event's `before` values within
  seven days, provided the entity has not changed since the event. If it has,
  the request returns 409 `stale_revert`. A bulk event that both moves a task to
  another project and deletes it returns 409 `revert_unsupported` on revert.
- `taskoid task bulk --file ops.json [--partial] [--dry-run]` sends up to 50
  operations (`create|update|complete|cancel|reopen|delete|restore`), all or none
  by default.
- Select the process role with `ROLE=web|worker|all` (default `all`). `web`
  serves HTTP; `worker` runs only the job queue (daily purges of trash older
  than 30 days and idempotency records); `all` does both. The queue is the
  Postgres `jobs` table ([ADR-0011](decisions/0011-storage-and-jobs-ports.md)).

## Quick add (m2-05a, US-025 core)

- `POST /api/v1/tasks/quick` takes `{ text, mode: "preview" | "create", referenceInstant?, timezone?, locale?, acceptOneOff? }`.
  `preview` (the default) parses and resolves names and never writes; `create` makes one task and stores the parse in
  `task_quick_adds` (original text, recognized spans, parser version, locale, reference instant, timezone).
  `Idempotency-Key` and `?dryRun=true` behave as on `POST /api/v1/tasks`; a preview ignores both.
- Relative dates use `referenceInstant` (default: the server clock) in `timezone` (default: the workspace timezone).
- `#project`, `/section`, `@label`/`%label` and `assign:agent:<name>` resolve against live, unarchived names; an unknown
  or ambiguous name is a blocker in the preview and `create` returns 400 `validation` with
  `details.reason: "quick_add_unresolved"`. Nothing is created implicitly.
- A recurrence phrase is a blocker until recurring series ship (M5): recognized (`co tydzień`, `every! 2 weeks`) or not
  (`co drugi czwartek miesiąca`, kept in the title). `acceptOneOff: true` creates it as a one-off.
- CLI: `taskoid task add --quick "<text>" [--preview] [--accept-one-off] [--dry-run]`.
- `GET /api/v1/tasks` adds `dueFrom`, `dueTo`, `deadlineFrom`, `deadlineTo` (local days; an instant counts in its own
  zone), `hasDue` and `open` for the Inbox, Today and Upcoming views.
- The parser lives in `packages/domain/src/quick-add*.ts`; its golden corpus is `quick-add-corpus.json`.
