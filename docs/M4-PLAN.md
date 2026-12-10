# Taskoid M4 — Native Apple App (shared SwiftUI macOS + iOS) and Raycast: execution plan

Status: plan for implementation units, written 2026-12-07 against `main` at `8f66053`.
Scope: US-064, US-066, US-067, US-068, US-069, US-086, US-070, US-071, US-072, US-087, US-074 ·
FR-59, FR-81..FR-87, FR-90, FR-119..FR-121.
Ground rules this plan inherits: web UI frozen at M2-09; first auth mode = Tailscale single-owner zero-login
(ADR-0019, `docs/tailscale-single-owner.md`); agents never hold Apple signing material; the agent token has no
`workflow` scope, so new CI goes to `.github/workflows-staged/`.

## 0. Summary for the orchestrator

- **19 PR slices** (M4-01 … M4-19), each one story or less, in execution order (section 3).
- Two tracks after M4-05: the macOS track (M4-07 … M4-13) and the iOS track (M4-14 … M4-18). They share
  `apple/project.yml` and `TaskoidKit`, so merges are serialized (rebase onto `main` before each merge).
- The critical risk of the milestone is retired first: M4-04 holds the two-process GRDB/WAL prototype that
  US-064 asks for. M4-02 is a codegen spike with a written fallback to hand-written DTOs.
- One small server slice (M4-06: `epicId` filter on `GET /api/v1/worklogs`) is needed by the epic inspector.
  It touches `packages/contract`, `server` and the CLI. It does not touch `web/`.
- The owner is needed for five things: a paid Apple Developer team, signing in to Xcode once, the App Store
  Connect app record, the TestFlight upload OK, and optionally moving the staged workflow. Every one is
  prepared down to one action (section 5). Until then everything builds and tests ad-hoc signed or
  in the simulator.

## Findings that shape the plan

1. **The quick-add endpoint differs from the PRD.** US-067 cites `/api/v1/quick-add/preview`. The contract
   has `POST /api/v1/tasks/quick` (operationId `tasksQuick`) with `mode: "preview" | "create"`. Its other
   fields are `text`, `referenceInstant`, `timezone`, `locale`, `acceptOneOff`, `projectId`, `sectionId` and
   `epicId`. Blocker codes: `unknown_name`, `ambiguous_name`, `recurrence_recognized`,
   `recurrence_not_recognized`, `empty_title`, `title_too_long`, `project_required`. The plan uses
   `tasksQuick`. The PRD line gets a one-line errata in M4-01.
2. **No live stream in Tailscale mode.** In Tailscale single-owner mode SSE and the web app are not exposed
   (ADR-0019), so the native apps poll `GET /api/v1/changes?since=<seq>&limit=1`.
3. **`GET /api/v1/worklogs` has no `epicId` filter.** Its filters are `projectId`, `state`, `unrouted`,
   `agentKind` and `taskId`. The epic inspector ("Open thread" on a WorkLog of the epic) needs one, so
   M4-06 adds it.
4. **No server search for tasks.** `GET /api/v1/tasks` filters by project, status, label, epic, due,
   deadline and open, but has no `q`. `SearchTasksIntent` and the Raycast "Open in Taskoid" command
   therefore search locally: the Apple apps use GRDB FTS5 over the synced projection; Raycast filters the
   paginated `GET /tasks?open=true` result in its own list.
5. **No Reminder or notification resource in the contract.** FR-90 (synced notification centre) and FR-87
   (APNs, email) have no server surface, and the push relay is M6 (US-073). M4 derives local reminders
   from `due` values of kind `instant` (FR-119). FR-87 and FR-90 are covered only to the extent US-069
   demands: a native notification with deep-link actions. The rest is recorded as deferred.
6. **The OpenAPI document is large and deeply inlined.** `packages/contract/openapi.json` is OpenAPI
   3.1.0, about 2.7 MB, with 56 paths, 132 component schemas and no `securitySchemes`. Schemas carry
   nested `$schema` keys, 108 `additionalProperties: false`, 644 `const`, 1 555 `anyOf`, 187 `oneOf` and
   long regex `pattern`s on dates. Feeding it to swift-openapi-generator as-is is the main codegen risk.
   M4-02 derives a filtered, normalised Swift-facing document.
7. **The Xcode version differs from the PRD.** PRD §20.1 names Xcode 27.2. This MacBook has Xcode 26.6
   (17F113), Swift 6.3.3 and macOS 26.6.2. The Xcode version on mac-pro-m1 is not recorded
   (`~/fleet/machines/mac-pro-m1.md`). The plan targets the iOS 26 / macOS 26 SDK; M4-01 probes mac-pro-m1.
8. **No usable paid Apple team on this Mac.** Xcode's account list has a free Personal Team and one
   company team that belongs to a different business. TestFlight and App Groups shared with signed widgets
   on a real device need a paid Apple Developer Program team that the owner chooses (section 5, O1).
9. **The sandbox blocks `xcrun simctl`** (a CoreSimulatorService connection error). The simulator gates run
   from the main thread's unsandboxed Bash on this MacBook or on mac-pro-m1, never inside a sandboxed GPT
   unit.
10. **Missing tools.** XcodeGen, Tuist, SwiftLint and swift-format are not installed. The plan adds none of
    them globally: XcodeGen runs pinned through SwiftPM (section 1.2).
11. **react is banned in `packages/*`.** The Raycast extension is React, so it cannot live under
    `packages/` and needs its own workspace path plus lint, knip, dependency-cruiser and license-check
    wiring. Those are foundation-owned files, so the change goes through ADR-0020.

---

## 1. Repo layout

### 1.1 Paths

```
apple/                                  Apache-2.0 (own LICENSE), outside the pnpm workspace
  LICENSE
  README.md                             bootstrap, gates, hosts; doc-lint checks its links
  project.yml                           XcodeGen spec: TaskoidMac, TaskoidIOS, extensions
  Config/
    Base.xcconfig                       deployment targets, Swift 6, warnings as errors
    Signing.xcconfig                    bundle ids, App Group id; includes Local.xcconfig if present
    Local.xcconfig.example              DEVELOPMENT_TEAM = <owner team>; the real file is gitignored
    Unsigned.xcconfig                   ad-hoc / no-signing overrides used by gates
    ExportOptions-TestFlight.plist
    Entitlements/                       one .entitlements per target
  Apps/
    TaskoidMac/                         @main App, MenuBarExtra, hotkey, AppDelegate glue
    TaskoidIOS/                         @main App, BGTask registration
    TaskoidWidgets/                     WidgetKit bundle shared by both platforms (two targets in project.yml)
    TaskoidShare/                       iOS share extension
    TaskoidIntents/                     App Intents extension (if intents must run out of the app process)
  TaskoidKit/                           one local SwiftPM package
    Package.swift
    Package.resolved                    committed; exact pins
    Sources/
      TaskoidAPI/                       generated client (build plugin) + thin wrapper
        openapi.json                    Swift-facing document, written by `pnpm run openapi:generate`
        openapi-generator-config.yaml
      TaskoidStore/                     GRDB store, records, outbox, widget projection
      TaskoidSync/                      sync engine actor, reconciliation, replay
      TaskoidFeatures/                  shared SwiftUI features (portfolio, lists, board, detail, capture)
      TaskoidSystem/                    deep links, reminders, notifications, intents glue, hotkey
      TaskoidStoreProbe/                executable used only by the two-process store test
    Tests/
      TaskoidAPITests/Fixtures/         recorded server responses (written by a TS integration test)
      TaskoidStoreTests/
      TaskoidSyncTests/
      TaskoidFeaturesTests/
      TaskoidSystemTests/
  Tools/
    Package.swift                       pins XcodeGen; `swift run --package-path apple/Tools xcodegen`
    Package.resolved
  scripts/
    bootstrap.sh                        generates apple/Taskoid.xcodeproj
    gate.sh                             spm | mac | ios | all
    pick-sim.sh                         prints the UDID of an available iPhone simulator
    archive.sh                          owner-run signing and export (M4-19)

raycast/                                Apache-2.0 (own LICENSE), pnpm workspace member `@taskoid/raycast`
  LICENSE
  package.json                          Raycast manifest (commands, preferences) + scripts
  tsconfig.json
  src/quick-add.tsx
  src/overview.tsx
  src/open-task.tsx
  src/core/                             pure TS (client setup, preview mapping); vitest-tested
  assets/icon.png

scripts/openapi.ts                      extended: also writes/checks apple/…/TaskoidAPI/openapi.json
scripts/openapi-swift.ts                pure transform: contract document -> Swift-facing document
scripts/apple-license-check.ts          checks both Package.resolved files against an allow-list
server/app/apple-fixtures.integration.test.ts   records fixtures for TaskoidAPITests
docs/decisions/0020-native-clients.md   ADR-0020
.github/workflows-staged/apple.yml      staged macOS CI (not a required check)
```

`apple/` is not under `packages/`, because `packages/*` are pnpm workspace members and TypeScript
packages, and the Apple code is neither. `raycast/` is not under `packages/`, because react is banned
there by ESLint (Finding 11). Both sit at the root, next to `plugins/taskoid/`, which is the precedent for a
root directory that is not TypeScript.

### 1.2 Swift package vs Xcode project

- **All logic lives in one local SwiftPM package, `apple/TaskoidKit`.** It has the five library products the
  PRD §11.1 names: TaskoidAPI, TaskoidStore, TaskoidSync, TaskoidFeatures and TaskoidSystem. Most tests run
  with `swift test` on macOS, with no simulator and no signing. That is the fast loop every unit runs.
- **SwiftPM target dependencies are the Swift layer rules.** An illegal import fails to compile:
  - `TaskoidAPI`: depends on `OpenAPIRuntime`, `OpenAPIURLSession` and `HTTPTypes`; nothing internal.
  - `TaskoidStore`: depends on `GRDB` only. It owns its record types, so the widget extension links GRDB plus
    Store and never the generated client (this matters for the widget memory budget).
  - `TaskoidSync`: depends on `TaskoidAPI` and `TaskoidStore`. It maps API DTOs to Store records.
  - `TaskoidFeatures`: depends on `TaskoidSync`, `TaskoidStore` and SwiftUI.
  - `TaskoidSystem`: depends on `TaskoidStore` and `TaskoidSync`, plus UserNotifications, WidgetKit,
    AppIntents and Carbon on macOS (`#if os(macOS)`).
  - Widget targets link `TaskoidStore` and a small view file set; intent code that must write links
    `TaskoidStore` only (outbox insert, no network).
- **The app, widget, share-extension and intents targets cannot be SwiftPM targets**, so they live in an
  Xcode project. They stay thin: entry points, entitlements, Info.plist keys and composition.
- **The Xcode project is generated, not committed.** `apple/project.yml` (XcodeGen) is the reviewed source.
  `apple/scripts/bootstrap.sh` runs `swift run --package-path apple/Tools xcodegen generate --spec
  apple/project.yml --project apple`. `apple/Taskoid.xcodeproj` is gitignored. `gate.sh` regenerates the
  project on every run, so a stale project cannot hide a spec error. The PRD §20.3 commands
  (`-project "$PROJECT/Taskoid.xcodeproj"`, schemes `TaskoidMac`/`TaskoidIOS`) stay valid with
  `PROJECT=apple`.
- **Signing settings live in xcconfig files, never in `project.yml` literals.**
  - `Signing.xcconfig` carries the bundle IDs and the App Group ID, then `#include? "Local.xcconfig"`.
  - `Local.xcconfig` (gitignored) holds only `DEVELOPMENT_TEAM`. A team ID is not a secret, but keeping it
    out of the repo keeps the public Apache directory free of account details.
  - `Unsigned.xcconfig` sets `CODE_SIGN_IDENTITY = -`, `CODE_SIGN_STYLE = Manual` and an empty
    `DEVELOPMENT_TEAM` for gates.
- **Swift settings.**
  - Swift 6 language mode in every target (`swiftLanguageModes: [.v6]`, `SWIFT_VERSION = 6.0`).
  - Strict concurrency complete; `SWIFT_TREAT_WARNINGS_AS_ERRORS = YES` in the xcconfig; `swift build
    -Xswiftc -warnings-as-errors` in `gate.sh`.
  - Deployment targets iOS 26.0 and macOS 26.0. iPad uses the iOS target; no Mac Catalyst.
- **Dependencies are exact pins with a committed `Package.resolved`.**
  - Initial set: GRDB.swift (MIT); swift-openapi-generator, swift-openapi-runtime, swift-openapi-urlsession
    and swift-http-types (Apache-2.0); XcodeGen (MIT, build tool only, in `apple/Tools`).
  - Versions are read from each project's latest release in M4-01, the same turn, not from memory.
  - `xcodebuild` runs with `-onlyUsePackageVersionsFromResolvedFile`, and `swift` commands run with
    `--force-resolved-versions`, so a lockfile drift fails.
- **Lint for Swift without new tools.** `gate.sh` runs a grep step that fails on:
  - `@unchecked Sendable`, `nonisolated(unsafe)`, `try!`, `as!` and `fatalError(` outside tests;
  - `import JavaScriptCore`;
  - any `print(` in `Sources/`.

  That enforces PRD §11.4 without SwiftLint. swift-format can come later through `apple/Tools` if
  formatting drift becomes a review cost (decision D-11).

### 1.3 License boundary (PRD §13.1)

- `apple/` and `raycast/` each carry an Apache-2.0 `LICENSE`. `apple/README.md` and `raycast/package.json`
  (`"license": "Apache-2.0"`) state it. Dependency direction is `apps → shared` only: Swift code reaches the
  server over HTTP through `TaskoidAPI`, and nothing in `apple/` reads AGPL source.
- **The Swift-facing `openapi.json` is generated from the Apache `packages/contract`** by a root (AGPL)
  build script. The script is a dev tool and is not shipped in the app; the generated document is
  contract data, not server code. ADR-0020 records this.
- **Swift dependency licences are enforced in `check`** by `scripts/apple-license-check.ts`. It parses
  `apple/TaskoidKit/Package.resolved` and `apple/Tools/Package.resolved`, maps every pin identity to a
  licence through an explicit table in the script, and fails on an unknown identity or a licence outside
  the existing allow-list in `scripts/license-policy.ts` (MIT, Apache-2.0, BSD). Adding a Swift dependency
  without a table entry fails `pnpm run check` on Linux CI, with no Xcode needed.
- **Raycast** joins the Apache package list in `scripts/license-policy.ts`, so `pnpm run license-check`
  walks its production closure (`@raycast/api`, `@raycast/utils`, react, `@taskoid/client`,
  `@taskoid/contract`, `@taskoid/domain`). The Raycast store may require an MIT licence (unverified). That
  matters only for a store submission, which is deferred (D-17).

### 1.4 How the JS gates treat the new directories

| Gate | `apple/` | `raycast/` |
| --- | --- | --- |
| ESLint | Not matched: no `.ts/.tsx` files. Add `apple/**` to `ignores` as a guard against future JS tooling files. | New flat-config block: react and react-hooks rules as in `web/`; `no-restricted-imports` allows `@taskoid/client`, `@taskoid/contract`, `@taskoid/domain`, `@raycast/*`, react, node builtins; bans `server/**`, `web/**`, `#core/*`, `#adapters/*`. |
| typecheck (`tsconfig.json` include) | Not included. | `raycast` added to the root include, or a project reference to `raycast/tsconfig.json` if Raycast's JSX settings differ. |
| dependency-cruiser | Not scanned. | `raycast` appended to `depcruise packages server web scripts api`; rule `raycast-only-shared`: from `^raycast/` to `^(server\|web\|scripts\|api)/` is forbidden. |
| knip | Not a workspace; the root project globs stay TS-only. Add `apple/**` to `ignore`. | New workspace `raycast` with `entry: ["src/quick-add.tsx", "src/overview.tsx", "src/open-task.tsx", "src/**/*.test.ts"]`, `project: ["src/**/*.{ts,tsx}"]`. |
| vitest | Not included. | `raycast/src/**/*.test.ts` added to the node project (pure `src/core/` only). |
| license-check | `scripts/apple-license-check.ts` (new, in `check`). | Added to the Apache list in `license-policy.ts`. |
| lock-lint | n/a | Covered automatically once `raycast` is in `pnpm-workspace.yaml`. |
| doc-lint | Checks every tracked `*.md`: `apple/README.md` and any doc links must resolve. No count tokens are added. | `raycast/README.md` is checked the same way. |
| openapi:check | Also checks `apple/TaskoidKit/Sources/TaskoidAPI/openapi.json` for drift (M4-02). | n/a |

Foundation-owned files touched: `eslint.config.js`, `.dependency-cruiser.cjs`, `knip.jsonc`, `vitest.config.ts`,
`scripts/license-policy.ts`, and the `check`/`depcruise` scripts in the root `package.json`. Per `FOUNDATION.md`
this needs an ADR. **ADR-0020 "Native clients: `apple/` and `raycast/`"** (written in M4-01) names the
foundation rules it amends:

- the workspace layout;
- the gate composition (`apple:license-check` joins `check`);
- the extra lint scope.

It also records that `apple/` is a non-TS tree outside every JS gate except doc-lint and the licence check.
The raycast part of the config edits lands in M4-11, under the same ADR.

`.gitignore` additions (M4-01):

```
apple/Taskoid.xcodeproj/
apple/**/.build/
apple/**/.swiftpm/
apple/Config/Local.xcconfig
apple/build/
raycast/dist/
```

---

## 2. Keeping the Swift client in step with `packages/contract`

### 2.1 Input to swift-openapi-generator

- **One source of truth.** `packages/contract` stays the single source. `scripts/openapi.ts` already writes
  `packages/contract/openapi.json` via `serializeOpenApiDocument(pkg.version)` and checks it with `--check`
  inside `pnpm run check` (`openapi:check`). M4-02 extends the same script to write a second file,
  `apple/TaskoidKit/Sources/TaskoidAPI/openapi.json`, produced by a pure function in
  `scripts/openapi-swift.ts` from the generated document. `openapi:generate` writes both files and
  `openapi:check` byte-compares both. A contract change that forgets the Swift document fails `check` on
  Linux CI, with no Xcode involved.
- **The transform (`toSwiftDocument`)** is deterministic, pure and unit-tested. In order:
  1. Keep only an allow-list of operationIds. Reads: `currentMe`, `workspace`, `syncSnapshot`, `changes`,
     `portfolio`, `overview`, `tasks`, `taskGet`, `epicGet`, `epics`, `workLogs`, `workLogGet`,
     `agentFeed`, `taskComments`. Writes: `tasksQuick`, `tasksCreate`, `taskUpdate`, `taskComplete`,
     `taskReopen`, `commentCreate`, `workLogRoute`. Then drop unreachable schemas.
  2. Remove every nested `$schema` key.
  3. In **response** schemas only, drop `additionalProperties: false`. swift-openapi-generator turns it into
     `ensureNoAdditionalProperties`, which would make an older app binary reject a newer server that added
     a field. Request schemas keep it.
  4. Strip `pattern` from strings that carry `format: date-time` or `format: date`; the formats stay. Dates
     are validated by the server; the regexes only inflate generated code.
  5. Widen closed string enums in responses that can grow to plain `string`. The list lives in the
     transform as `openEnums`: WorkLog `state`, `agentKind`, status `category`, change `entity`,
     `startSource`/`endSource`, and `open.kind` of the server-derived `open` object. `TaskoidSync` maps
     them to Swift enums with an `unknown(String)` case. Request enums stay closed.
  6. Rewrite `anyOf: [X, {type: "null"}]` to `X` with `type: [.., "null"]` where the generator needs it
     (decided in the spike; the transform keeps the rule list explicit).
- **Generation path.**
  - The swift-openapi-generator **build plugin** on the `TaskoidAPI` target reads `openapi.json` and
    `openapi-generator-config.yaml` (`generate: [types, client]`, `accessModifier: package`,
    `namingStrategy: idiomatic`).
  - Generated code is not committed. `xcodebuild` runs with `-skipPackagePluginValidation`. Opening the
    project in Xcode once shows a "Trust & Enable" prompt for the plugin; that is the only GUI step, and it
    is not needed for any gate (D-06).
  - Dates use `ISO8601DateTranscoder(options: [.withInternetDateTime, .withFractionalSeconds])`, with a
    fallback decoder for timestamps without fraction. A fixture test covers both shapes plus `+01:00`
    offsets.
- **Thin wrapper `TaskoidClient`** (in `TaskoidAPI`, hand-written) provides:
  - envelope unwrapping (`{ok:true, data}`);
  - the error envelope mapped to a Swift `TaskoidError` that mirrors `ERROR_CODES`;
  - headers:
    - `Idempotency-Key` (from `clientMutationId`);
    - `If-Match`;
    - `x-tenant` (pinned workspace slug);
    - Tailscale write attribution (`Taskoid-Actor: human`, `Taskoid-Session`, `Taskoid-Host`);
  - reading `Idempotent-Replayed` and `ETag`.

  A `ClientMiddleware` adds the headers, so generated call sites stay untouched.
- **Spike fallback.** M4-02 has a stop point: if the generator still fails on the transformed document
  after two transform iterations, the unit records the exact errors and switches `TaskoidAPI` to
  hand-written `Codable` DTOs for the allow-listed operations (about 21). The same fixtures (2.2) then
  verify them. The drift check stays: the Swift document is still generated and checked, and the
  fixtures pin the wire shape (D-05).

### 2.2 Drift check across languages: recorded fixtures

- `server/app/apple-fixtures.integration.test.ts` boots the seeded server the same way
  `cli-goldens.integration.test.ts` does. It calls every allow-listed operation (Tailscale single-owner
  mode and the regular dev mode where they differ) and writes normalised responses (ids, timestamps, seq
  replaced by the golden normaliser) to `apple/TaskoidKit/Tests/TaskoidAPITests/Fixtures/<operationId>[--<case>].json`.
- Fixtures are written only by `pnpm run apple:fixtures:update` (sets the update flag, like
  `cli:goldens:update`); a normal integration run compares and fails on drift.
- `scripts/apple-fixtures.test.ts` (in `check`, static) fails when an allow-listed operation has no fixture.
- `TaskoidAPITests` decodes every fixture through the generated types and the wrapper with `swift test`.
- Net effect: a contract change produces a drift in the Swift document (static `check`), a fixture diff
  (integration job) and a Swift decode failure if the shape broke (Apple gate).

### 2.3 GRDB store in the App Group

**Location and keying (FR-81).**
- The App Group container holds `Library/Application Support/Taskoid/stores/<key>.sqlite`. Here `<key>` is
  the hex SHA-256 of `origin|principalId|workspaceId`: origin + account + workspace, per PRD §10.
- The active key is stored in `UserDefaults(suiteName: appGroup)` under `activeStoreKey`; widgets and
  extensions read it there.
- Revocation purge = close the pool and delete the store files for that key.
- When there is no group container (an ad-hoc signed debug build), the store falls back to the app's own
  Application Support directory. It logs that widgets are unavailable and never crashes.

**Connection setup.**
- The app uses `DatabasePool` (WAL).
- Configuration:
  - `busyMode = .timeout(5)`;
  - `observesSuspensionNotifications = true`;
  - `prepareDatabase` sets `PRAGMA foreign_keys = ON` and `PRAGMA synchronous = NORMAL`.
- The app posts `Database.suspendNotification` when it moves to the background and `resumeNotification` on
  activation, following GRDB's shared-database guidance. This avoids the `0xdead10cc` termination for
  holding a lock in a shared container while suspended.
- Database creation and migration run inside an `NSFileCoordinator` write. That way two processes starting
  together cannot both migrate.
- Widgets open a `DatabasePool` with `readonly = true`, under the same coordinator read, and only read the
  `widget_*` tables.
- App Intent and share-extension writers open a `DatabaseQueue`-style short-lived pool, do one write
  transaction and close it.

**Tables (version 1 migrations).**

| table | purpose |
| --- | --- |
| `meta` | `schemaVersion`, `cursorSeq` (TEXT, int64 decimal string), `snapshotAt`, `installId`, `receiptBinding`, `origin`, `principalId`, `workspaceId`, `workspaceSlug` |
| `project`, `status`, `section`, `label`, `task`, `epic`, `comment`, `task_relation`, `task_label` | projection of `GET /sync/snapshot`. Each row has indexed columns (`id`, foreign ids, `rank`, `statusCategory`, `dueDate`, `dueAt`, `dueTz`, `updatedAt`) plus `json BLOB` with the wire object |
| `task_fts` | FTS5 over task title and description, for `SearchTasksIntent` and local search |
| `read_model` | `(kind, key) → json, fetchedAt` for `portfolio:<from>:<to>`, `overview`, `worklogs:epic:<id>`, `agent_feed`, so the Gantt and inspector work offline |
| `outbox` | `id`, `clientMutationId` (UUID, = `Idempotency-Key`), `kind` (`quickCapture`, `createTask`, `updateTask`, `completeTask`, `reopenTask`, `addComment`), `payload` json, `rawText`, `state` (`queued`, `attempted`, `acknowledged`, `blocked`, `needsReview`), `blockReason`, `attempts`, `firstAttemptAt`, `leaseOwner`, `leaseUntil`, `lastErrorCode`, `createdAt`, `ackResult` json |
| `widget_today`, `widget_needs_decision`, `widget_next_task`, `widget_agents`, `widget_epics`, `widget_project` | small, pre-rendered rows (≤ 10 per table, ≤ 5 for epics) written by the app in the same transaction as the projection update |
| `reminder_schedule` | `taskId`, `notificationId`, `fireAt`, `contentHash`, so rescheduling is a diff and not a wipe |

**Transaction rules.**
- Every local write (an optimistic projection change plus its outbox row plus the widget rows it affects)
  runs in **one** short write transaction. A snapshot refresh replaces the projection, recomputes the widget
  tables and moves `cursorSeq` in one transaction (PRD §10.2/10.4).
- No transaction spans a network call.

**US-064 prototype (M4-04).** It lives in `TaskoidStoreTests` plus the `TaskoidStoreProbe` executable:

1. The test creates a store in a temp directory and launches `TaskoidStoreProbe read --path … --seconds 10`
   as a child `Process`.
2. The parent runs 2 000 write transactions. Each one changes a task, writes an outbox row and rewrites
   `widget_today`.
3. In the same period the child reads `widget_today` and `meta` in a loop.
4. The test asserts all of the following:
   - the child reports zero `SQLITE_BUSY` surfaced to callers;
   - every child read sees an internally consistent snapshot (an invariant column checksum across
     `widget_today` and `meta.cursorSeq` written together);
   - the child exits 0;
   - the WAL file stays bounded after the parent's final `checkpoint(.truncate)`.
5. A second case runs the child as a **writer** (an App Intent stand-in): two processes insert outbox rows
   concurrently with the same busy timeout. The test asserts that all rows land and each
   `clientMutationId` is unique.
6. A third case posts `suspendNotification` in the parent mid-run. It asserts that the child is not blocked
   and the parent resumes.

The real WidgetKit process is proven later, in the simulator (M4-17) and on a signed Mac (M4-10, O2). If
the prototype fails (lock contention or `0xdead10cc` in the simulator), the fallback is decided ahead (D-09):
the app writes one small JSON file per widget kind atomically (`Data.write(options: .atomic)`) into the
App Group, and widgets never open SQLite. The outbox stays in GRDB, written only by the app and the
extensions.

### 2.4 Sync engine (`TaskoidSync`), mirroring `packages/client/src/sync.ts`

- `SyncEngine` is an `actor`. Within a process, the actor is the sync lock. Across processes, each outbox
  row is **claimed** with a compare-and-set before it is sent:

  ```sql
  UPDATE outbox SET state = 'attempted', leaseOwner = ?, leaseUntil = ?, firstAttemptAt = COALESCE(firstAttemptAt, ?), attempts = attempts + 1
  WHERE id = ? AND (state = 'queued' OR (state = 'attempted' AND leaseUntil < ?))
  ```

  A process sends only the rows it claimed. The `Idempotency-Key` makes a duplicate send after a lease
  expiry harmless (ADR-0006).
- States and reasons keep the TypeScript names, so the two implementations stay comparable:
  - `queued`;
  - `attempted` (`firstAttemptAt`, `receiptBinding`);
  - `acknowledged`;
  - `blocked`, with reason `receipt_window_elapsed`, `receipt_binding_changed` or `rejected:<code>`.

  Swift adds `needsReview` for offline raw captures whose preview returns blockers (2.5).
- Constants mirror TypeScript: replay window 24 h. Retryable codes: `idempotency_in_progress`, `internal`,
  `unavailable`, `rate_limited`, `unauthorized`, `auth_required`. Access-lost codes: `unauthorized`,
  `auth_required`, `workspace_not_found`. Ambiguous denial: `forbidden`, `insufficient_scope`, `not_found`.
  A Swift test pins these lists against a JSON fixture exported by a TS test, so they cannot drift silently.
- **`sync()` order.**
  1. `verifyScope` via `GET /me`.
  2. If there are pending writes, run a cursor check: `GET /changes?since=<cursorSeq>&limit=1`. On 410
     `cursor_expired`, drop the projection and read models but **keep the outbox**.
  3. Replay the claimed outbox rows in creation order.
  4. Take a full `GET /sync/snapshot`, then refresh the read models (`portfolio` for the visible window,
     `overview`). The snapshot, projection, widget tables and `cursorSeq` commit in one transaction.
  5. Reschedule reminders (2.6) and call `WidgetCenter.shared.reloadAllTimelines()` when the widget rows
     changed (content hash).
- **Polling (FR-59 in Tailscale mode).**
  - While the app is active it calls `/changes?since=<cursorSeq>&limit=1` every 15 s and on every
    activation. Any returned change triggers `sync()`.
  - In the background on iOS, `BGAppRefreshTask` runs `sync()` (M4-18). On macOS the menu bar app keeps
    the timer running at 60 s while no window is key.
  - An SSE client for M5 auth mode is designed later (`LiveTransport` protocol, polling implementation only).
- **Access lost** (`unauthorized`/`auth_required` after `/me` fails, or `workspace_not_found`):
  - purge the projection, read models, widget tables and reminders for that key;
  - keep the outbox rows, marked `blocked`, and show them in the "Unsynced changes" sheet with "Copy text"
    and "Discard" (D-13);
  - after the onboarding check, clear `activeStoreKey`.
- **Receipt binding** = `origin|principalId` from `/me`. A replay attempted under a different binding is
  blocked `receipt_binding_changed` and never sent.
- **HTTPS is required** outside loopback. `http://127.0.0.1` and `http://localhost` are allowed only in
  Debug builds (ATS exception scoped to those hosts in the Debug Info.plist only).
- **Write attribution in Tailscale mode.**
  - `Taskoid-Actor: human`.
  - `Taskoid-Session`: a UUID per app launch (per extension invocation for extensions).
  - `Taskoid-Host`: `taskoid-mac-<sanitized local host name>` or `taskoid-ios-<first 8 of installId>`, cut
    to the server's `[A-Za-z0-9._-]{1,255}`.
  - A 503 "Tailnet identity is unavailable" maps to an offline state with the documented explanation, and
    the writes stay queued.

### 2.5 Offline quick capture

- **Online:** the composer calls `tasksQuick` with `mode: "preview"` while typing (debounced 250 ms), using
  `referenceInstant = now`, `timezone = TimeZone.current.identifier` and `locale = "pl-PL"` or `"en"` from
  app settings. It shows the parsed chips and the blockers. Save calls `mode: "create"` with an
  `Idempotency-Key`.
- **Offline:** save inserts `outbox(kind: quickCapture, rawText, referenceInstant, timezone, locale,
  projectId?)` and an optimistic Inbox row titled with the raw text, marked "not parsed yet" (PRD §11.4: raw
  text kept, parsed on sync).
- **Replay:** run `mode: "preview"` with the **original** `referenceInstant` first.
  - No blockers: `mode: "create"` with the stored `clientMutationId`.
  - Blockers: the row becomes `needsReview`. The Unsynced sheet then shows it with "Fix" (opens the
    composer, prefilled) and "Save as plain Inbox title" (`tasksCreate` with the raw text as the title).
  - A recurrence blocker (`recurrence_not_recognized`) never auto-accepts a one-off; `acceptOneOff` comes
    only from a human tap.

### 2.6 Local reminders (FR-119)

- **Source:**
  - a reminder exists for every open task whose `due` is `{kind: "instant", at, tz}` and whose instant is
    in the future;
  - date-only dues get no reminder in M4 (D-14).
- **Scheduler:**
  - `ReminderPlanner` is a pure function: it takes the projection rows, `now` and a `limit`, and returns
    `[PlannedReminder(id: "task.<taskId>.<dueAtHash>", fireAt, dateComponents, tz)]`;
  - `ReminderScheduler` diffs that plan against `reminder_schedule` and calls `UNUserNotificationCenter`
    (`add` / `removePendingNotificationRequests(withIdentifiers:)`);
  - the identifiers are deterministic;
  - the triggers are `UNCalendarNotificationTrigger` with `DateComponents` built in the task's `tz`, so a
    DST change keeps the wall-clock time the owner set.
- **Limit:** iOS keeps at most 64 pending local notifications. The planner keeps the nearest 60 and
  leaves 4 for snooze actions. A test asserts the cap.
- **Triggers for rescheduling:**
  - after every `sync()`;
  - after every local edit of `due` (in the same code path that writes the outbox row);
  - after app launch;
  - in `BGAppRefreshTask` on iOS.
- **Actions (category `TASK_DUE`):** "Open task" (`taskoid://task/<id>`), "Open thread" (shown when the
  task's latest WorkLog has `open.url`) and "Snooze 15 min" (a one-off local notification; no server write).

---

## 3. PR slices in execution order

Conventions used in every slice:

- **G-JS:** `pnpm run check`. Add `pnpm run smoke` whenever `packages/`, `server/` or `scripts/` change.
  Add `VITEST_INTEGRATION=1 pnpm run test:integration` when an integration test is added or touched. `e2e`
  and `docker-smoke` must stay green in CI; no slice touches `web/`.
- **G-SPM:** `apple/scripts/gate.sh spm`, which runs:
  1. `bun scripts/apple-license-check.ts` (or `pnpm exec tsx scripts/apple-license-check.ts`);
  2. the Swift grep lint;
  3. `swift build --package-path apple/TaskoidKit --force-resolved-versions -Xswiftc -warnings-as-errors`;
  4. `swift test --package-path apple/TaskoidKit --force-resolved-versions --parallel`.
- **G-MAC:** `apple/scripts/gate.sh mac`, which runs `bootstrap.sh`, then:

  ```
  xcodebuild -project apple/Taskoid.xcodeproj -scheme TaskoidMac -destination 'platform=macOS,arch=arm64' -xcconfig apple/Config/Unsigned.xcconfig -skipPackagePluginValidation -onlyUsePackageVersionsFromResolvedFile -derivedDataPath apple/build/dd test
  ```

- **G-IOS:** `apple/scripts/gate.sh ios`, which runs `bootstrap.sh`, then:

  ```
  xcodebuild -project apple/Taskoid.xcodeproj -scheme TaskoidIOS -destination "platform=iOS Simulator,id=$(apple/scripts/pick-sim.sh)" -xcconfig apple/Config/Unsigned.xcconfig -skipPackagePluginValidation -onlyUsePackageVersionsFromResolvedFile -derivedDataPath apple/build/dd-ios test
  ```

- **G-LINK:** `xcrun simctl openurl booted '<taskoid:// url>'` (PRD §20.3) on the booted simulator, plus
  `open '<taskoid:// url>'` on macOS. Both run from an unsandboxed shell.
- **Hosts:**
  - **MB** = this MacBook Pro (Xcode 26.6). It runs G-SPM inside the sandbox once packages are fetched, and
    G-MAC/G-IOS/G-LINK from the main thread's unsandboxed Bash.
  - **M1** = mac-pro-m1, reached over SSH from the main thread. It runs G-IOS and heavy G-MAC runs with
    `-jobs 4`, one `xcodebuild` at a time because of its memory-overload history. M1 has no owner Apple ID
    and its login keychain is locked over SSH, so it never signs.
- **Evidence:** every PR body carries a "Gates" block: each command, its exit code, the test count, the
  served model and the host that ran it. `ai-review` and the four CI checks apply as today.

Summary:

| # | Slice | Stories / FRs | Lane | Extra review |
| --- | --- | --- | --- | --- |
| M4-01 | Apple scaffold, ADR-0020, toolchain probe, staged CI | US-064 (prep), US-074 (prep) | Opus | — |
| M4-02 | Swift-facing OpenAPI document + TaskoidAPI codegen spike | US-064 (TaskoidAPI) | Opus | — |
| M4-03 | Recorded fixtures + `TaskoidClient` wrapper | US-064 (TaskoidAPI), FR-81 | sol | — |
| M4-04 | TaskoidStore + two-process WAL prototype | US-064 (TaskoidStore), FR-81 | Opus | concurrency (Opus + Astra) |
| M4-05 | TaskoidSync engine | US-064 (TaskoidSync), FR-81, FR-59 | Opus | concurrency + security (Opus + Astra) |
| M4-06 | Server: `epicId` filter on `GET /worklogs` | US-066 prerequisite | sol (mech-eligible) | — |
| M4-07 | macOS shell, onboarding, portfolio Gantt, epic inspector | US-066 (part 1), FR-82 | Opus | — |
| M4-08 | macOS secondary screens, shortcuts, Unsynced sheet | US-066 (part 2), FR-82, FR-81 | sol | Opus taste review |
| M4-09 | Menu bar quick add, ⌃⌥Space, offline capture | US-067 (part 1), FR-82 | sol | — |
| M4-10 | Deep-link router + macOS widgets | US-068, FR-84, FR-86 | sol | security (Opus + Astra) |
| M4-11 | Raycast extension | US-067 (part 2) | sol | Opus review of the config/ADR part |
| M4-12 | Local reminders (macOS + iOS) | US-086, FR-119 | sol | — |
| M4-13 | macOS notifications with actions | US-069, FR-87 (partial), FR-90 (partial) | sol | — |
| M4-14 | iOS shell, portfolio tab, Overview, Epics | US-070 (part 1), FR-83 | Opus | — |
| M4-15 | iOS Inbox, Today, Upcoming, List, Board, Task Detail | US-070 (part 2), FR-83 | sol | Opus taste review |
| M4-16 | iOS share extension + quick capture | US-071, FR-83, FR-81 | sol | security + concurrency (Opus + Astra) |
| M4-17 | Widgets (iOS + macOS) + App Intents + interactive completion | US-072, FR-84, FR-85 | sol | concurrency (Opus + Astra) |
| M4-18 | ControlWidget + background refresh | US-087, FR-120 (baseline), FR-121 | sol | — |
| M4-19 | Distribution: signed Mac build, iOS archive, TestFlight | US-074 | sol | security (Opus + Astra) |

### M4-01 — Apple scaffold, ADR-0020, toolchain probe, staged CI

- **Covers:** the groundwork for US-064 and US-074. No feature code.
- **Touches:**
  - New: `apple/` (LICENSE, README, `project.yml`, `Config/*`, `Apps/TaskoidMac` and `Apps/TaskoidIOS`
    with placeholder root views, empty `TaskoidKit` targets each with one smoke test, `Tools/`,
    `scripts/bootstrap.sh`, `gate.sh`, `pick-sim.sh`); `scripts/apple-license-check.ts` and its vitest test;
    `docs/decisions/0020-native-clients.md`; `.github/workflows-staged/apple.yml` plus a row in the
    staged README.
  - Edited: `docs/decisions/README.md` (index row); the root `package.json` (`apple:license-check` added to
    `check`); `.gitignore`; `knip.jsonc` and `eslint.config.js` (`apple/**` ignore).
  - `docs/PRD.md` errata lines (quick-add endpoint, Xcode version), done the way PRD edits are done in the
    repo, as tracked diffs.
- **The staged `apple.yml`:**
  - triggers: `workflow_dispatch`, plus `pull_request` with the path filter `apple/**`,
    `packages/contract/openapi.json`, `scripts/openapi*.ts`;
  - runs on `macos-26` (the label is checked against GitHub's runner list in the same turn; if absent, the
    newest `macos-*` with Xcode 26);
  - steps: G-SPM, then G-MAC; G-IOS only on `workflow_dispatch`, to save macOS minutes;
  - it is never a required check.
- **Toolchain probe** (recorded in the PR body and in `apple/README.md`):
  - on MB: `xcodebuild -version`, `swift --version`, `xcrun simctl list runtimes`;
  - on M1, over SSH: the same three commands. If M1's Xcode is older than 26.6, the README records "M1:
    G-SPM only until upgraded", and a Todo goes to the fleet machine file through the orchestrator.
- **Done:**
  - `pnpm run check` is green, including `apple:license-check` and doc-lint over the new READMEs;
  - `gate.sh spm` and `gate.sh mac` are green on MB;
  - `gate.sh ios` is green on M1 or on MB unsandboxed;
  - both placeholder apps launch: `open apple/build/dd/Build/Products/Debug/Taskoid.app`, and `xcrun simctl
    launch booted <ios bundle id>`.
- **Verify:** G-JS, G-SPM, G-MAC, G-IOS.
- **Host:** MB for everything; M1 for G-IOS and the probe.
- **Risks:**
  - XcodeGen through SwiftPM needs network access to github.com for the first resolve (the sandbox network
    allowlist); run it from the main thread if the unit's sandbox refuses it;
  - the `macos-26` runner label may not exist (fallback above);
  - the ADR scope must stay narrow (Apple part only; the raycast config lands in M4-11).

### M4-02 — Swift-facing OpenAPI document + TaskoidAPI codegen spike

- **Covers:** US-064 (TaskoidAPI generation).
- **Touches:**
  - `scripts/openapi.ts` (second output and check);
  - new: `scripts/openapi-swift.ts` and `scripts/openapi-swift.test.ts`;
  - generated: `apple/TaskoidKit/Sources/TaskoidAPI/openapi.json`;
  - `openapi-generator-config.yaml`; `apple/TaskoidKit/Package.swift` (generator plugin, runtime,
    urlsession, http-types pins);
  - one `TaskoidAPITests` compile test that references the generated `Client` and the
    `Operations.tasksQuick` types.
- **Done:**
  - `pnpm run openapi:generate` writes both files, and `pnpm run openapi:check` fails when either drifts
    (a test edits a byte and expects the error);
  - transform unit tests cover each rule in 2.1, with a fixture document per rule;
  - `swift build` succeeds with the generated client;
  - the generated source size and build time are recorded in the PR body;
  - if the generator fails after two transform iterations, the stop point fires: the unit records the
    errors, switches to hand-written DTOs (D-05) and says so in its report.
- **Verify:** G-JS (incl. `smoke`, since `scripts/` changed), G-SPM, G-MAC.
- **Host:** MB.
- **Risks:**
  - OpenAPIKit support for 3.1 `const` and nested `oneOf` (the spike exists for this);
  - long build times from the plugin on every build (measure; if over 60 s incremental, commit generated
    sources with a regenerate-and-diff check instead, D-06).

### M4-03 — Recorded fixtures + `TaskoidClient` wrapper

- **Covers:** US-064 (TaskoidAPI wrapper); FR-81 (idempotency headers).
- **Touches:**
  - new: `server/app/apple-fixtures.integration.test.ts`; the `apple:fixtures:update` script in the root
    `package.json`; `scripts/apple-fixtures.test.ts`; `apple/TaskoidKit/Tests/TaskoidAPITests/Fixtures/*`;
  - `Sources/TaskoidAPI/{TaskoidClient,Middleware,TaskoidError,DateTranscoding}.swift` plus tests;
  - a TS test exporting the retryable, access-lost and ambiguous code lists to
    `apple/TaskoidKit/Tests/TaskoidSyncTests/Fixtures/sync-codes.json`.
- **Done:**
  - every allow-listed operation has a fixture;
  - Swift decodes every fixture;
  - the middleware sets `Idempotency-Key`, `If-Match`, `x-tenant` and the three Tailscale headers (tested
    with a URLProtocol stub);
  - `Idempotent-Replayed` and `ETag` are surfaced;
  - error envelopes map to every `ERROR_CODES` value (the test iterates the exported list);
  - the 503 tailnet-identity case maps to `TaskoidError.tailnetIdentityUnavailable`.
- **Verify:** G-JS with `VITEST_INTEGRATION=1 pnpm run test:integration` (needs `pnpm run db:up`), G-SPM.
- **Host:** MB (Postgres native dev stack or Colima).
- **Risks:**
  - nondeterministic fixture fields (reuse the CLI golden normaliser);
  - fixture size (cap the list responses at the seeded data).

### M4-04 — TaskoidStore + two-process WAL prototype

- **Covers:** US-064 (TaskoidStore; acceptance "a widget process reads the projection while the app
  writes"); FR-81 (one transaction with the projection).
- **Touches:**
  - `Sources/TaskoidStore/*`: `StoreLocation`, `StoreKey`, `TaskoidStore` protocol, `GRDBTaskoidStore`,
    migrations, records, `OutboxRepository` with the CAS claim, `WidgetProjectionWriter`,
    `WidgetProjectionReader`, FTS5;
  - `Sources/TaskoidStoreProbe/main.swift`;
  - `Tests/TaskoidStoreTests/*`;
  - the GRDB pin in `Package.swift`.
- **Done:**
  - the three prototype cases of 2.3 pass 20 times in a row (`swift test --filter
    TaskoidStoreTests.MultiProcess` in a loop of 20, the count recorded in the PR body);
  - migration tests cover a fresh DB and an idempotent re-run;
  - the CAS claim test runs two in-process actors and one child process against one row: exactly one claim
    succeeds per lease period;
  - purge deletes the `.sqlite`, `-wal` and `-shm` files;
  - the fallback-container path is tested.
- **Verify:** G-SPM, G-MAC.
- **Host:** MB; repeat the loop on M1 for a second CPU profile.
- **Risks:**
  - flakiness in multi-process timing (per the flake doctrine, a flake is a P1 and never rerun to green;
    the test asserts invariants, not timings);
  - the gap between a macOS temp dir and the real iOS App Group (closed in M4-17).
- **Review:** concurrency review, Opus + gpt-6.2-astra, on the transaction boundaries, the CAS lease, the
  suspension handling and the coordinator use.

### M4-05 — TaskoidSync engine

- **Covers:** US-064 (both acceptance lines: offline create, then reconnect, syncs exactly once; a 410
  reload keeps the pending outbox); FR-81; FR-59 (polling form).
- **Touches:**
  - `Sources/TaskoidSync/*`: `SyncEngine` actor, `SyncTransport` protocol + `HTTPSyncTransport`, `Poller`,
    `OutboxReplayer`, `QuickCaptureReplayer`, DTO→record mappers, `UnsyncedChanges` model, `AccessGuard`;
  - `Tests/TaskoidSyncTests/*` with a fake transport, plus one live test against the dev server, skipped
    unless `TASKOID_LIVE_URL` is set.
- **Done.** Tests prove:
  1. an offline `createTask` → reconnect → exactly one `POST` reaches the server; a forced retry after a
     timeout reuses the key and gets `Idempotent-Replayed: true` (live test against the dev server);
  2. on 410 `cursor_expired`, the projection and read models drop, the outbox rows survive and replay, and
     the snapshot reloads;
  3. the 24 h window: an attempt older than the replay window → `blocked(receipt_window_elapsed)`;
  4. a binding change → `blocked(receipt_binding_changed)`, never sent;
  5. access lost → purge, with the outbox kept as `blocked`;
  6. offline quick capture → replay preview → `needsReview` on blockers;
  7. the code lists equal the TS export;
  8. HTTPS enforcement outside loopback.
- **Verify:**
  - G-SPM;
  - G-MAC;
  - live: `pnpm run db:up && pnpm run db:migrate && pnpm run db:seed`, then `pnpm run dev:server`, then
    `TASKOID_LIVE_URL=http://127.0.0.1:46317 swift test --package-path apple/TaskoidKit --filter LiveSync`.
- **Host:** MB.
- **Risks:**
  - the semantics drifting from `sync.ts` (a review compares both side by side);
  - the clock in the receipt window (an injected `Clock`).
- **Review:** concurrency + security, Opus + gpt-6.2-astra: lease expiry vs ack ordering, the purge on
  revocation, the binding check, and no credentials in logs.

### M4-06 — Server: `epicId` filter on `GET /api/v1/worklogs`

- **Covers:** the US-066 prerequisite (the epic inspector lists the epic's WorkLogs).
- **Touches:**
  - `packages/contract/src/work-log.ts` (`workLogsQuerySchema.epicId`);
  - the server WorkLog use-case and repository (filter through the WorkLog ↔ task links whose task has
    that `epicId`; tenant-scoped, authorize first);
  - the CLI `worklog list --epic <id>`;
  - the golden step in `server/app/cli-goldens.integration.test.ts` and
    `packages/cli/goldens/worklog-list--epic.json`;
  - regenerated `openapi.json` and the Swift document;
  - the TaskoidAPI fixture `workLogs--epic.json`;
  - no `web/` change.
- **Done:**
  - a use-case test with WorkLogs linked to tasks in two epics;
  - a contract test;
  - `pnpm run cli:goldens:update` output committed;
  - `check` and `smoke` green.
- **Verify:** G-JS with `smoke` and the integration run; G-SPM for the fixture decode.
- **Host:** MB.
- **Risks:**
  - the query plan on large WorkLog tables (use an index on the link table; check `EXPLAIN` in the
    integration test DB);
  - this is the only server change in M4, so it must not slip into `web/`.

### M4-07 — macOS shell, onboarding, portfolio Gantt, epic inspector

- **Covers:** US-066, first acceptance line (the owner's two-click check: Gantt → epic → Open thread);
  FR-82 (partial).
- **Touches:**
  - `Apps/TaskoidMac/*`: App scene, `NavigationSplitView` sidebar placeholder, onboarding sheet, settings;
  - `Sources/TaskoidFeatures/Portfolio/*`:
    - `PortfolioTimelineView`, drawn with SwiftUI `Canvas`: project groups, bars, dashed derived ends,
      percent, blocked marker, WorkLog ticks, today line;
    - zoom week/month/quarter;
    - `t` jumps to today; keyboard focus;
  - `EpicInspector`: epic detail, task list, WorkLogs via `workLogs?epicId=`, "Open thread" and "Copy resume
    command";
  - `Sources/TaskoidFeatures/Onboarding/*`: the origin URL, then a `/me` check, workspace pin and Tailscale
    mode explanation.
- **Behaviour:**
  - "Open thread" opens `open.url` with `NSWorkspace.shared.open`;
  - a `terminal` argv is only copied to the pasteboard (never executed);
  - a `copy` value is copied;
  - the portfolio window is fetched for the visible zoom range plus one screen each side and cached in
    `read_model`, so the Gantt renders offline.
- **Done:**
  - with the dev server seeded and then stopped, the app shows the cached Gantt;
  - with it running, clicking a bar opens the inspector, and "Open thread" calls the opener with the
    WorkLog's `open.url` (a UI test with an injected opener asserts the URL);
  - snapshot tests of `PortfolioLayout` (pure geometry: dates → x, rows → y) cover the three zoom levels and
    the dashed ends;
  - a manual read-back screenshot attached to the PR.
- **Verify:**
  - G-SPM;
  - G-MAC (incl. an XCUITest `PortfolioFlowUITests` against a stub transport);
  - the live run on MB: `pnpm run dev:server`, launch the app, onboard to `http://127.0.0.1:46317`
    (Debug), then screenshot.
- **Host:** MB.
- **Risks:**
  - `Canvas` hit-testing for bars (keep a parallel geometry index for clicks);
  - performance with about 618 imported tasks and many epics (measure frame time with the seeded large
    fixture);
  - the T3 desktop app's handling of `https://app.t3.codes/threads/...` links (verified by the owner in
    the dogfood gate; the fallback is a browser open).

### M4-08 — macOS secondary screens, shortcuts, Unsynced sheet

- **Covers:** US-066, second acceptance line; FR-82; FR-81 (Unsynced sheet).
- **Touches:** `Sources/TaskoidFeatures/{Sidebar,Inbox,Today,Upcoming,ProjectList,Board,TaskDetail,
  WorkLogTimeline,Overview,Unsynced}/*` and `Apps/TaskoidMac/Commands.swift`. The shortcuts follow the web
  set where it makes sense: `q` quick add, `g` sequences, `j/k`, `x`, `e`, `⌘K` command palette.
- **Writes through the outbox:**
  - complete and reopen;
  - title and due edits (`updateTask` with `If-Match` from the projection's ETag);
  - comment add;
  - board moves as `updateTask` status changes.

  On a 412, the projection is refreshed and the owner sees the current version (FR-52 behaviour mirrored).
- **Done:**
  - XCUITests for each screen against a stub transport, plus one live run;
  - the Unsynced sheet lists `blocked` and `needsReview` rows with their actions;
  - keyboard tests use `XCUIElement.typeKey`.
- **Verify:** G-SPM, G-MAC.
- **Host:** MB.
- **Risks:**
  - scope creep into parity with the web (the slice lists the screens; anything beyond them is a follow-up);
  - board drag and drop on macOS (Transferable task ids).

### M4-09 — Menu bar quick add, ⌃⌥Space, offline raw capture

- **Covers:** US-067, first acceptance line; FR-82.
- **Touches:**
  - `Apps/TaskoidMac/MenuBar/*` (`MenuBarExtra` with `.window` style);
  - `Sources/TaskoidSystem/Hotkey/CarbonHotKey.swift`: about 80 lines, `RegisterEventHotKey` for
    ⌃⌥Space, no third-party dependency;
  - `Sources/TaskoidFeatures/QuickAdd/*`: composer with live `tasksQuick` preview chips, blocker messages,
    the one-off confirmation chip and the offline banner.
- **Done:**
  - the hotkey opens the panel from any app (a manual check with screenshot, plus a unit test of the
    registration wrapper's key mapping);
  - typing `Kupić uszczelkę jutro o 10 #Kamper p2` shows the same chips as the web e2e case (same input,
    pinned reference instant), and the test compares against the TS fixture;
  - offline save queues `quickCapture` and returns at once;
  - on reconnect exactly one task is created, or the row goes to `needsReview`;
  - VoiceInk-style input (long dictated text with punctuation) passes as one string; the parser lives on
    the server.
- **Verify:** G-SPM, G-MAC, the live run on MB.
- **Host:** MB.
- **Risks:**
  - a hotkey conflict with Raycast or VoiceInk bindings on the owner's Mac (the shortcut is configurable in
    settings; the default stays ⌃⌥Space per PRD);
  - Carbon API availability in Swift 6 strict concurrency (wrap it in a `@MainActor` class).

### M4-10 — Deep-link router + macOS widgets

- **Covers:** US-068; FR-86 (the `taskoid://` scheme); FR-84 (macOS widget display; interactive completion
  comes in M4-17).
- **Touches:**
  - `Sources/TaskoidSystem/DeepLink/{DeepLink,DeepLinkParser,DeepLinkRouter}.swift`;
  - `Apps/TaskoidMac` URL scheme registration;
  - `Apps/TaskoidWidgets/*`: the "Today", "Needs decision" and "Epiki w toku" (5 epics) widgets in
    `systemSmall/Medium/Large`, read-only from the `widget_*` tables, with `widgetURL` and `Link` rows to
    `taskoid://`;
  - `project.yml` (the macOS widget extension target, the App Group entitlement).
- **Parser rules:**
  - accepted: `task/{id}`, `epic/{id}`, `project/{id}`, `worklog/{id}`, `view/{today|inbox|upcoming|portfolio}`
    and `add?title=&project=&due=`;
  - an id is accepted as a public id (`^(tsk|epc|prj|wlg)_[0-7][0-9a-hjkmnp-tv-z]{25}$`, taken from the
    domain regexes, not guessed) or as a `KEY-123` task reference;
  - `title` ≤ the domain title limit, `project` is a key or a public id, `due` ≤ 64 chars;
  - anything else is dropped;
  - any `origin`, `token`, `url` or unknown query key → the link is rejected with a toast;
  - `add` **always** opens a prefilled composer and never saves silently (PRD §11.6).
- **Done:**
  - a parser property test with a malformed-input corpus;
  - router tests for each target;
  - `open 'taskoid://task/<seeded id>'` focuses the task in the running app (UI test plus manual read-back);
  - widget timelines render from a fixture store (snapshot tests of the entry views);
  - widget refresh budget: `TimelineReloadPolicy.after(15 min)` plus a reload on sync when the content hash
    changes.
- **Verify:**
  - G-SPM;
  - G-MAC;
  - G-LINK on macOS. A real widget **with the App Group** needs a signed build (O2). Until then widgets are
    verified through previews and snapshot tests, and the App Group read path is verified in the iOS
    simulator in M4-17.
- **Host:** MB.
- **Risks:**
  - macOS widget sandboxing without a team: an ad-hoc build cannot share the App Group, so the PR states
    "widget data path not verified on macOS until O2" and M4-19 closes it;
  - URL injection (the security review).
- **Review:** security, Opus + gpt-6.2-astra: parameter validation, no silent writes, no tokens or origins
  in links.

### M4-11 — Raycast extension

- **Covers:** US-067, second acceptance line.
- **Touches:**
  - new: `raycast/` (`package.json` as the Raycast manifest with commands `quick-add`, `overview`,
    `open-task`; preferences `origin` (text), `workspace` (text) and `host` (text, default from
    `os.hostname()`));
  - `src/core/client.ts`: builds `@taskoid/client` in Tailscale single-owner mode, with write attribution
    `Taskoid-Actor: human`, `Taskoid-Host: raycast-<host>` and a per-command session id;
  - `src/core/*.test.ts`;
  - the root config edits under ADR-0020 (section 1.4): `pnpm-workspace.yaml`, `eslint.config.js`,
    `.dependency-cruiser.cjs` plus the `depcruise` script argument, `knip.jsonc`, `vitest.config.ts`,
    `tsconfig.json`, `scripts/license-policy.ts`;
  - the ADR-0020 amendment section "raycast".
- **Commands:**
  - **Quick Add:** a form with a debounced `tasksQuick` preview. The detail panel shows the chips and
    blockers; submit creates the task with an `Idempotency-Key`. Success shows a toast with "Open in
    Taskoid", which runs `open('taskoid://task/<id>')`.
  - **Overview / Epics:** a list from `overview` and `portfolio` (the current quarter), sorted by risk.
    Actions: Open in Taskoid (`taskoid://epic/<id>`) and Copy link.
  - **Open in Taskoid:** a list of `GET /tasks?open=true` pages, cached with `useCachedPromise`, filtered by
    Raycast's built-in search, with the action `taskoid://task/<id>`.
  - Raycast clipboard history is the owner's tool; the extension never writes the clipboard except on an
    explicit "Copy" action.
- **Done:**
  - `pnpm run check` is green with the new workspace (lint, knip, depcruise, license-check, vitest);
  - `pnpm --filter @taskoid/raycast run build` (`ray build -e dist`) succeeds;
  - a live run (`pnpm --filter @taskoid/raycast run dev`) against the dev server shows all three commands
    (screenshot read-back; the run is in O5 if the sandbox blocks Raycast's dev mode).
- **Verify:** G-JS (with `smoke`; the workspace change affects the lockfile), the build command above, and
  the manual check.
- **Host:** MB (Raycast is installed there).
- **Risks:**
  - `minimumReleaseAge: 4320` may hold back a fresh `@raycast/api` (pin a release older than three days);
  - a react version clash with `web/` (pnpm isolates it; check there is a single react in the raycast
    closure);
  - Raycast's manifest validator may insist on `"license": "MIT"` (D-17);
  - `@raycast/api` might need a lifecycle script (add it to `onlyBuiltDependencies` only if the gate fails
    without it).
- **Review:** Opus reviews the foundation-config and ADR delta; the extension code gets the normal pair
  review.

### M4-12 — Local reminders (macOS + iOS)

- **Covers:** US-086; FR-119.
- **Touches:**
  - `Sources/TaskoidSystem/Reminders/{ReminderPlanner,ReminderScheduler,NotificationCenterClient}.swift`;
  - hooks in `SyncEngine` and the local edit path;
  - the authorization request in both app targets (asked on the first due-date edit, never at launch);
  - `Tests/TaskoidSystemTests/Reminders*`.
- **Done:**
  - planner tests: the nearest-60 cap; an edited due replaces the identifier; a completed task removes it;
    date-only dues are skipped;
  - a **DST case**: a task due `2027-03-28T02:30` in `Europe/Warsaw` (the non-existent hour) and one at
    `2027-10-31T02:30` (the ambiguous hour) produce the documented trigger components;
  - macOS UI test: offline, set due = now + 2 min, and the notification is delivered (the
    `UNUserNotificationCenter` delegate records delivery);
  - the iOS simulator test does the same through `TaskoidIOS` UI tests;
  - editing the due date reschedules (the pending request's trigger date changes).
- **Verify:** G-SPM, G-MAC, G-IOS.
- **Host:** MB (macOS); M1 or MB unsandboxed (iOS).
- **Risks:**
  - the notification permission prompt in UI tests (on iOS pre-grant with `xcrun simctl privacy booted
    grant notifications <bundle id>`; on macOS the test uses an injected center fake plus one manual
    delivery check);
  - exactly how a nonexistent DST time maps (tested, not assumed).

### M4-13 — macOS notifications with actions

- **Covers:** US-069; FR-87 and FR-90 only to the extent the story demands (Finding 5).
- **Touches:**
  - `Sources/TaskoidSystem/Notifications/{Categories,NotificationResponder}.swift`;
  - `Apps/TaskoidMac` delegate wiring;
  - "Open thread" resolves the task's latest WorkLog `open` from the projection or read model (fetched on
    demand when online).
- **Done:**
  - tapping the notification opens `taskoid://task/<id>` in the app;
  - "Open thread" calls the opener with the WorkLog `open.url`, or copies the resume command;
  - "Snooze 15 min" schedules a one-off;
  - all three are covered by responder unit tests plus one manual check with screenshot.
- **Verify:** G-SPM, G-MAC.
- **Host:** MB.
- **Risks:** the notification banner style depends on the owner's macOS settings (out of scope; documented
  in the README).

### M4-14 — iOS shell, portfolio tab, Overview, Epics

- **Covers:** US-070, first part; FR-83.
- **Touches:**
  - `Apps/TaskoidIOS/*`: `TabView` with Portfolio first, Overview, Inbox, Projects, Settings; onboarding;
    URL scheme;
  - `Sources/TaskoidFeatures/Portfolio/CompactPortfolioList.swift`: a vertical list with compact bars,
    reusing `PortfolioLayout`;
  - `EpicInspector` as a sheet on iPhone and a column on iPad;
  - "Open thread" goes through `openURL`, which hands the `https://app.t3.codes/threads/...` URL to the T3
    Code iOS app when it is installed (universal link), else Safari.
- **Done:**
  - XCUITests on an iPhone and an iPad simulator: the Portfolio tab shows cached data offline, a bar opens
    the inspector, and "Open thread" calls the opener with the URL;
  - the G-LINK `taskoid://epic/<id>` opens the inspector.
- **Verify:** G-SPM, G-IOS (iPhone plus `pick-sim.sh --ipad`), G-LINK.
- **Host:** M1 or MB unsandboxed.
- **Risks:**
  - compact layout readability with long project names (taste review);
  - the T3 iOS universal link (verified by the owner in the dogfood gate).

### M4-15 — iOS Inbox, Today, Upcoming, List, Board, Task Detail

- **Covers:** US-070, second part; FR-83 (Overview, Inbox, Today, Upcoming, list, board, task detail,
  agenda).
- **Touches:** shared `TaskoidFeatures` screens from M4-08, adapted with size-class layouts; iOS-only
  swipe actions (complete, schedule); the WorkLog timeline in Task Detail.
- **Done:** XCUITests per screen; complete and reopen through the outbox offline, then sync once online
  (live test).
- **Verify:** G-SPM, G-IOS, G-MAC (shared code must not break macOS).
- **Host:** M1 or MB unsandboxed.
- **Risks:** shared view divergence (keep platform branches in thin wrappers, not inside features).

### M4-16 — iOS share extension + quick capture

- **Covers:** US-071; FR-83 (capture); FR-81 (offline outbox from an extension).
- **Touches:**
  - `Apps/TaskoidShare/*`: `NSExtensionActivationRule` for URL and text. The UI is the shared `QuickAdd`
    composer. A page title + URL become the raw text `"<title> <url>"`;
  - the App Group entitlement;
  - `Apps/TaskoidIOS` Quick Capture screen and `taskoid://add` handling;
  - `TaskoidStore` extension-writer path.
- **Behaviour:**
  - online: preview, then create, within the extension's lifetime;
  - offline, or on a timeout over 3 s: insert `quickCapture` into the outbox, close the extension, and the
    app replays it on its next sync;
  - the extension never holds a DB connection after `completeRequest`.
- **Done:**
  - a UI test on the simulator sharing a URL from Safari (or a test host app using
    `UIActivityViewController`) creates a task online and queues one offline;
  - the app then syncs it exactly once (the live test counts the POSTs);
  - extension memory is recorded (Xcode memory gauge reading in the PR body, measured, not estimated).
- **Verify:** G-SPM, G-IOS, G-LINK (`taskoid://add?title=Test`).
- **Host:** M1 or MB unsandboxed.
- **Risks:**
  - the extension being killed mid-write (a short transaction; the CAS claim lets the app recover a stuck
    `attempted` row after the lease);
  - shared content carrying private data (stays local plus Taskoid server only).
- **Review:** security + concurrency, Opus + gpt-6.2-astra: extension input handling, the App Group write
  from a second process, no network credentials stored in the extension.

### M4-17 — Widgets (iOS + macOS) + App Intents + interactive completion

- **Covers:** US-072; FR-84 (the §11.6 widgets in the listed families, intent-based completion); FR-85.
- **Touches:**
  - `Apps/TaskoidWidgets/*` for iOS (Home Screen `systemSmall/Medium/Large`, Lock Screen
    `accessoryRectangular/Inline/Circular`):
    - the Today, Needs decision, Next task, Agents working, Project and "Epiki w toku" widgets;
    - interactive `Button(intent: CompleteTaskIntent)`;
  - `Sources/TaskoidSystem/Intents/{CreateTaskIntent,CompleteTaskIntent,SearchTasksIntent,OpenTaskIntent,
    TaskEntity,TaskQuery,AppShortcuts}.swift`.
- **How the intents work:**
  - `TaskEntity` and its query are backed by the local store and FTS5;
  - `CompleteTaskIntent.perform()` runs, in **one** transaction, the outbox insert, the projection update
    and the widget row removal. It returns before any network call (PRD §11.6), then calls
    `WidgetCenter.shared.reloadTimelines(ofKind:)`;
  - `CreateTaskIntent` ("Add task" in Shortcuts) takes a title parameter, writes a `quickCapture` outbox row
    and does not open the app;
  - on macOS the same widgets compile with the families macOS supports.
- **Done:**
  - on the iOS simulator, a widget reads the App Group store while the app writes (the real-process
    version of the M4-04 prototype: a UI test toggles 50 completions while the widget timeline reloads);
    no crash, and the widget shows the change after reload;
  - Shortcuts "Add task" creates a task without opening the app (an intent test plus a manual Shortcuts
    run on the simulator);
  - `SearchTasksIntent` returns FTS results;
  - widget memory is measured on the simulator (gauge reading recorded) and kept under the budget the
    measurement shows.
- **Verify:** G-SPM, G-IOS, G-MAC.
- **Host:** M1 or MB unsandboxed.
- **Risks:**
  - the WidgetKit memory budget (the widget links only TaskoidStore and reads at most 10 rows);
  - `0xdead10cc` if an intent's transaction outlives its process (short transactions, coordinator);
  - App Group behaviour in the simulator with ad-hoc signing (if refused, the iOS gate uses a development
    signed build after O2).
- **Review:** concurrency, Opus + gpt-6.2-astra: an intent writing from the widget process, the ordering
  against app sync, and the lease and claim of rows created by intents.

### M4-18 — ControlWidget + background refresh

- **Covers:** US-087; FR-121; FR-120 baseline (timeline reloads on sync; APNs push deferred to M6 US-073).
- **Touches:**
  - `Apps/TaskoidWidgets/AddTaskControl.swift`: a `ControlWidget` with `ControlWidgetButton` running an
    `OpenIntent` that opens Quick Capture (`taskoid://add`), on iOS and macOS;
  - `Apps/TaskoidIOS` `BGAppRefreshTask` registration (`BGTaskSchedulerPermittedIdentifiers`), which
    reschedules after each run;
  - the sync path calls `WidgetCenter.reloadTimelines(ofKind:)` only for kinds whose content hash changed
    (the 40–70 refreshes a day budget).
- **Done:**
  - the control appears in the simulator's Control Center gallery (screenshot) and opens capture;
  - the background task runs through `e -l objc -- (void)[[BGTaskScheduler sharedScheduler]
    _simulateLaunchForTaskWithIdentifier:@"<id>"]` in an lldb session on the simulator (documented in the
    README; the result is a sync plus a widget reload in the log);
  - a unit test for the content-hash reload filter.
- **Verify:** G-SPM, G-IOS, G-MAC.
- **Host:** M1 or MB unsandboxed.
- **Risks:**
  - the background refresh cadence is not under app control (documented; timelines stay the baseline);
  - macOS ControlWidget placement differences.

### M4-19 — Distribution: signed Mac build, iOS archive, TestFlight

- **Covers:** US-074.
- **Touches:**
  - `apple/scripts/archive.sh` (`mac-local`, `ios-archive`, `ios-upload`);
  - `apple/Config/ExportOptions-TestFlight.plist` (`method: app-store-connect`, `destination: upload`,
    `signingStyle: automatic`, no team literal: read from `Local.xcconfig`);
  - `apple/Config/ExportOptions-MacDeveloper.plist` (`method: debugging` or `developer-id` per D-18);
  - README "Install on the owner's machines";
  - `.github/workflows-staged/README.md` row update.
- **Commands the script wraps** (owner-run where signing is involved):
  - `xcodebuild -project apple/Taskoid.xcodeproj -scheme TaskoidMac -configuration Release -allowProvisioningUpdates -archivePath apple/build/TaskoidMac.xcarchive archive`,
    then `-exportArchive` to `~/Applications/Taskoid.app`;
  - `xcodebuild -project apple/Taskoid.xcodeproj -scheme TaskoidIOS -configuration Release -destination 'generic/platform=iOS' -allowProvisioningUpdates -archivePath apple/build/TaskoidIOS.xcarchive archive`;
  - `xcodebuild -exportArchive -archivePath apple/build/TaskoidIOS.xcarchive -exportOptionsPlist apple/Config/ExportOptions-TestFlight.plist -exportPath apple/build/export -allowProvisioningUpdates`.
    This is the TestFlight **upload**, Explicit OK (O4).
- **Done:**
  - the agent part: `archive.sh` has a `--dry-run` that prints the exact commands; the script refuses to
    run `ios-upload` without `TASKOID_UPLOAD_OK=1` set by the owner; `shellcheck` is clean if available,
    else `bash -n`;
  - the owner part: a signed Mac app runs daily from `~/Applications`, the TestFlight build is installed on
    the iPhone, and the iPhone reaches the server over Tailscale;
  - read-back: the app's onboarding shows "Connected as …" on both devices.
- **Verify:**
  - `bash -n apple/scripts/archive.sh`;
  - `apple/scripts/archive.sh --dry-run all`;
  - the G-MAC Release build unsigned (`-configuration Release` with `Unsigned.xcconfig`);
  - after O1–O3, the owner runs the signed commands (section 5).
- **Host:** MB only. Signing needs the owner's Xcode account and keychain; never M1.
- **Risks:**
  - the paid team (O1);
  - the App Group identifier on macOS 15+ (the `group.` prefix needs a provisioning profile on macOS;
    automatic signing handles it once the team is set; verify at O2);
  - Developer ID notarization for a non-App-Store Mac build (deferred: a development-signed build is
    enough for "runs daily on MacBook Pro", D-18).
- **Review:** security, Opus + gpt-6.2-astra: no team IDs, certificates or API keys in the repo; the upload
  gate; export options.

---

## 4. Model lanes and reviews

| Slice | Lane | Why |
| --- | --- | --- |
| M4-01 | `claude:opus` | Architecture-bearing: layout, ADR-0020, gate design. |
| M4-02 | `claude:opus` | Design-bearing transform and spike with a fallback decision. |
| M4-03 | `sol` (gpt-6.2-sol @high) | Bounded: fixtures and wrapper against a fixed design. |
| M4-04 | `claude:opus` | Design-bearing concurrency core (WAL, CAS lease, suspension). |
| M4-05 | `claude:opus` | Design-bearing port of the sync algorithm across languages. |
| M4-06 | `sol`; `mech` (gpt-6.1-terra) eligible | Exact spec: one query filter plus the 12-step chain where it applies. Terra first, sol after a miss. |
| M4-07 | `claude:opus` | Taste and UI: the Gantt is the home screen. |
| M4-08 | `sol` | Bounded screens on the M4-07 patterns; Opus taste review. |
| M4-09 | `sol` | Bounded: composer plus the Carbon wrapper. |
| M4-10 | `sol` | Bounded parser, router and widgets; Opus + Astra security review. |
| M4-11 | `sol` | Bounded extension; Opus reviews the foundation-config and ADR delta. |
| M4-12 | `sol` | Bounded; the DST tests are the spec. |
| M4-13 | `sol` | Bounded. |
| M4-14 | `claude:opus` | Taste: the compact portfolio and iPad layout. |
| M4-15 | `sol` | Bounded; Opus taste review. |
| M4-16 | `sol` | Bounded; Opus + Astra security and concurrency review. |
| M4-17 | `sol` | Bounded on the M4-04 primitives; Opus + Astra concurrency review. |
| M4-18 | `sol` | Bounded. |
| M4-19 | `sol` | Bounded scripts; Opus + Astra security review. |

- **Standard review for every slice:** Opus as the Claude-side finder plus gpt-6.2-sol as the
  cross-family finder; findings verified against the diff; at most 3 fix rounds per wave.
- **Concurrency and security reviews (Opus + gpt-6.2-astra):** M4-04, M4-05, M4-10, M4-16, M4-17, M4-19.
  PRD §20.3 lists US-064 for Astra review; this plan extends it to every slice that writes the shared
  store from a second process or parses external input.
- **Host constraint for GPT units:**
  - G-SPM and G-MAC can run inside a unit's sandbox only if SwiftPM's package fetch and `xcodebuild`
    work there. M4-01 records whether they do;
  - G-IOS and G-LINK always run from the main thread (unsandboxed) or on M1 over SSH;
  - the orchestrator runs those gates after the unit returns and pastes the evidence into the PR body.
- **Parallelism:**
  - M4-06 can run in parallel with M4-02 … M4-05;
  - M4-11 can start after M4-10 (it needs the `taskoid://` contract, not the code);
  - the macOS track and the iOS track can each run one slice at a time in parallel after M4-05, with
    merges serialized;
  - M4-19's agent part can start any time after M4-01.

---

## 5. What needs the owner

Everything below is prepared to one action. Everything else in M4 runs without the owner. Until O1–O2 are
done, apps are ad-hoc signed on macOS and unsigned in the simulator; macOS widgets with real App Group data
and the device install wait for O2.

**Do first, without the owner:** M4-01 … M4-18 complete, plus the agent part of M4-19. Specifically:

- all code, tests and the simulator verification;
- the macOS app run ad-hoc;
- the Raycast extension built;
- the staged workflow written;
- `archive.sh --dry-run` printing the exact commands.

**O1. A paid Apple Developer Program team** (needed for App Groups on signed builds, device installs and
TestFlight).
- The finding: Xcode on this MacBook knows only a free Personal Team and a company team that belongs to a
  different business; neither fits Taskoid.
- The one action: in the browser, open https://developer.apple.com/account and check "Membership details"
  for the team that should own Taskoid. If no such membership exists, enrol there ("Enroll" → individual or
  organization). That is a payment, so it is the owner's decision.
- The result the agent needs: the 10-character Team ID shown on that page. It is not a secret; write it
  into `apple/Config/Local.xcconfig` as `DEVELOPMENT_TEAM = <id>`, or tell the agent and it writes it.

**O2. Sign in to Xcode once with that team's Apple ID** (so `-allowProvisioningUpdates` can register the
bundle IDs and the App Group).
- The one action: Xcode → Settings → Accounts → "+" → Apple ID. Then, in Terminal at the repo root:

```
apple/scripts/archive.sh mac-local
```

- This registers `pl.coderoad.taskoid` and its extension IDs and creates `group.pl.coderoad.taskoid` under
  the team (D-15), then installs the signed Mac app to `~/Applications/Taskoid.app`. It is reversible: the
  identifiers can be removed in the developer portal while no App Store record uses them.

**O3. App Store Connect app record** (needed before the first TestFlight upload).
- The one action: in the browser, https://appstoreconnect.apple.com/apps → "+" → New App → platform iOS,
  name "Taskoid", bundle ID `pl.coderoad.taskoid` (it appears after O2), SKU `taskoid-ios`.
- Explicit-OK class: a store record's bundle ID cannot be changed afterwards.

**O4. TestFlight upload** (Explicit OK: a store upload). The command is ready:

```
TASKOID_UPLOAD_OK=1 apple/scripts/archive.sh ios-upload
```

- Then, on the iPhone: install the build from the TestFlight app. Tailscale must be connected on the
  iPhone. Open Taskoid and enter the tailnet origin URL; onboarding shows "Connected as …".

**O5. Raycast extension import** (only if the agent's sandbox cannot start Raycast's dev mode).
- The one action: in Terminal at the repo root:

```
pnpm --filter @taskoid/raycast run dev
```

- Raycast picks up the three commands; stop the process with Ctrl+C after the first load and the
  extension stays imported.

**O6. Optional: arm the staged Apple CI.**
- The one action, from a fresh clone of the branch on the owner's machine:

```
git mv .github/workflows-staged/apple.yml .github/workflows/apple.yml
```

- Then commit and push. It costs GitHub macOS runner minutes on a private repo, which is why it is
  optional and never a required check. The local `gate.sh` evidence in PR bodies is authoritative.

**Deferred, not requested in M4:**
- the Raycast store submission (Explicit OK: an external post; D-17);
- Developer ID notarization of the Mac app (D-18);
- APNs keys (M6).

---

## 6. Decided for you

| ID | Decision | Revert phrase |
| --- | --- | --- |
| D-01 | Apple code lives in `apple/` at the root, Apache-2.0, outside the pnpm workspace. | `cofnij katalog apple/ w korzeniu` |
| D-02 | One local SwiftPM package `TaskoidKit` holding the five PRD modules as targets, plus thin Xcode app and extension targets. | `cofnij jeden pakiet TaskoidKit` |
| D-03 | The Xcode project is generated by XcodeGen (pinned through `apple/Tools`) and gitignored; `project.yml` is the reviewed source. | `cofnij generowany projekt Xcode` |
| D-04 | A Swift-facing OpenAPI document is derived by `scripts/openapi-swift.ts` (operation allow-list, `$schema` stripped, tolerant responses, open enums), and its drift is checked by `openapi:check`. | `cofnij osobny dokument OpenAPI dla Swifta` |
| D-05 | swift-openapi-generator first; after two failed transform iterations, switch to hand-written Codable DTOs checked by the same fixtures. | `cofnij fallback na ręczne DTO` |
| D-06 | Generated Swift code comes from the build plugin and is not committed (`-skipPackagePluginValidation` in gates). If incremental builds exceed 60 s, switch to committed sources with a regenerate-and-diff check. | `cofnij plugin generatora zamiast commitowanego kodu` |
| D-07 | Cross-language drift is caught by server-recorded fixtures under `apple/TaskoidKit/Tests/TaskoidAPITests/Fixtures`, written only by `pnpm run apple:fixtures:update`. | `cofnij fixtury nagrywane z serwera` |
| D-08 | Store: GRDB `DatabasePool` in WAL, one file per origin + account + workspace in the App Group, read-only widgets, suspension notifications, NSFileCoordinator for setup and migration. | `cofnij projekt magazynu GRDB` |
| D-09 | If the two-process prototype or the simulator widget check fails, widgets read atomic JSON files instead of SQLite; the outbox stays in GRDB. | `cofnij fallback widżetów na JSON` |
| D-10 | Any process may flush the outbox through a CAS claim with a lease; duplicates are made harmless by `Idempotency-Key`. | `cofnij wieloprocesowy flush outboxa` |
| D-11 | No SwiftLint or swift-format in M4; a grep lint in `gate.sh` enforces PRD §11.4 bans. | `cofnij lint Swifta grepem` |
| D-12 | Live updates in Tailscale mode poll `/changes?limit=1` every 15 s in the foreground (60 s on macOS without a key window) plus `BGAppRefreshTask` on iOS. | `cofnij polling co 15 sekund` |
| D-13 | On lost workspace access the projection, read models, widgets and reminders are purged, but outbox rows are kept as blocked for "Copy text" or "Discard". | `cofnij zachowanie outboxa po utracie dostępu` |
| D-14 | Local reminders come only from `due` of kind `instant`; date-only dues get no reminder in M4; the nearest 60 are scheduled. | `cofnij przypomnienia tylko dla due z godziną` |
| D-15 | Bundle ID prefix `pl.coderoad.taskoid` (extensions `.widgets`, `.share`, `.intents`) and App Group `group.pl.coderoad.taskoid` on both platforms. | `cofnij identyfikatory pl.coderoad.taskoid` |
| D-16 | The Raycast extension is a pnpm workspace member at `raycast/` (Apache-2.0), wired into ESLint, knip, depcruise, vitest, tsconfig and license-check under ADR-0020. | `cofnij Raycast jako członek workspace` |
| D-17 | Raycast ships as a local or private extension; the store submission is deferred. If Raycast tooling demands `"license": "MIT"`, `raycast/` is dual-licensed MIT OR Apache-2.0. | `cofnij Raycast tylko lokalnie` |
| D-18 | The Mac build for daily use is development-signed and installed to `~/Applications`; Developer ID notarization is deferred. | `cofnij build Mac bez notaryzacji` |
| D-19 | One ADR-0020 covers both native client trees and the gate changes; the Raycast config lands in M4-11 as an amendment section. | `cofnij jeden ADR-0020 dla klientów natywnych` |
| D-20 | M4 adds one server change: an `epicId` filter on `GET /api/v1/worklogs` with a CLI `--epic` flag and golden. `web/` stays frozen. | `cofnij filtr epicId w worklogach` |
| D-21 | Quick add uses `POST /api/v1/tasks/quick` (`mode: preview\|create`); the PRD path `/api/v1/quick-add/preview` gets an errata note. | `cofnij errata ścieżki quick-add` |
| D-22 | Offline captures replay through a preview first; blockers move the row to `needsReview` with "Fix" and "Save as plain Inbox title"; a one-off recurrence is never auto-accepted. | `cofnij przegląd przechwyceń z blokadami` |
| D-23 | Task search for `SearchTasksIntent` and Raycast is local (GRDB FTS5, or Raycast list filtering); no server search endpoint is added in M4. | `cofnij lokalne wyszukiwanie zadań` |
| D-24 | Toolchain target is Xcode 26.6 / iOS 26 and macOS 26 SDKs with deployment targets 26.0; the PRD's "Xcode 27.2" gets an errata note. | `cofnij Xcode 26.6 jako bazę` |
| D-25 | The staged `apple.yml` is optional and never a required check; the local `gate.sh` evidence in PR bodies is authoritative. | `cofnij lokalną bramkę Apple jako nadrzędną` |
| D-26 | Write attribution in Tailscale mode: `Taskoid-Actor: human`, a session UUID per launch, `Taskoid-Host` = `taskoid-mac-<host>` / `taskoid-ios-<install id prefix>` / `raycast-<host>`. | `cofnij nazwy hostów w atrybucji zapisów` |
| D-27 | The global hotkey uses a small Carbon `RegisterEventHotKey` wrapper, configurable, default ⌃⌥Space; no third-party package. | `cofnij własny skrót globalny na Carbon` |
| D-28 | The FR-87 (APNs, email) and FR-90 (synced notification centre) parts beyond US-069 are deferred to M6; M4 covers local notifications with deep-link actions. | `cofnij odłożenie APNs i centrum powiadomień` |
| D-29 | Five concurrency and security review slices pair Opus + gpt-6.2-astra (M4-04, M4-05, M4-10, M4-16, M4-17), plus M4-19 for signing. | `cofnij rozszerzone przeglądy Astra` |
| D-30 | Debug builds allow plain HTTP only to `127.0.0.1` and `localhost`; every other origin must be HTTPS (the tailnet `*.ts.net` certificate). | `cofnij HTTP tylko dla loopbacku w Debug` |
