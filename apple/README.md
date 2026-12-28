# Taskoid for macOS and iOS

The native SwiftUI clients for macOS and iOS/iPadOS (PRD §11.1). This
directory is licensed under the Apache License 2.0 ([LICENSE](LICENSE)), like
the TypeScript packages under `packages/`. It talks to the server only over
HTTP and does not import FSL-covered application code.
[ADR-0020](../docs/decisions/0020-native-clients.md) records the layout and the
gates.

## Layout

| Path | What it is |
|---|---|
| `TaskoidKit/` | One local SwiftPM package. It holds all the logic as five library targets: `TaskoidAPI`, `TaskoidStore`, `TaskoidSync`, `TaskoidFeatures`, `TaskoidSystem`, plus the `TaskoidStoreProbe` test executable. Target dependencies declare the layer rules; `gate.sh spm` enforces them with a layer-import lint and an explicit target-dependency import check in `swift build`. |
| `Apps/TaskoidMac`, `Apps/TaskoidIOS` | Thin app entry points. Both products are named `Taskoid` and share the bundle ID `pl.coderoad.taskoid`. |
| `AppTests/` | Hosted tests for each app. The `TaskoidMac` and `TaskoidIOS` schemes also run the platform-appropriate `TaskoidKit` tests. `TaskoidMacUI` runs the stubbed macOS UI flows; `TaskoidIOS` includes fixture-backed Portfolio and workspace UI tests. |
| `project.yml` | The XcodeGen spec. `Taskoid.xcodeproj` is generated from it and gitignored. |
| `Config/` | xcconfig layers: `Base` (Swift 6, strict concurrency, warnings as errors, deployment targets 26.0); `Signing` (bundle and App Group IDs, then the optional `Local.xcconfig`); `Unsigned` (ad-hoc signing for the gates). |
| `Tools/` | A SwiftPM package that pins XcodeGen 2.49.0 with a committed `Package.resolved`. |
| `scripts/` | `bootstrap.sh`, `gate.sh`, `pick-sim.sh` and `archive.sh`. |

`TaskoidAPI` holds the generated HTTP client (see [API codegen](#api-codegen)),
`TaskoidStore` the [local database](#local-store), and `TaskoidSync` the
[sync engine](#offline-sync). macOS opens on the [Portfolio](#macos-portfolio).
The sidebar links to the [task screens](#macos-tasks); the menu bar offers
[Quick Add](#macos-quick-add).

## iPhone and iPad workspace

On iPhone and iPad, Taskoid opens on **Portfolio**. The tab bar also includes
**Overview**, **Inbox**, **Projects**, and **Settings**. Connect to the Taskoid
HTTPS origin over Tailscale and pin the workspace using the same setup as on
macOS.

Portfolio groups epics by project. Choose Week, Month, or Quarter and use the
arrows or **Today** to move between periods. A saved window remains visible
offline while it covers the selected period. Tap an epic to open its inspector
in a sheet on iPhone or beside the list at regular width on iPad. Epic details,
linked tasks, and WorkLogs need a live connection. **Open thread** hands a
validated HTTPS URL to the system; resume commands and IDs can only be copied.

In **Overview**, tap a task, project, or epic to open it, or a WorkLog to see its
details and resume action. An epic opens its inspector in **Portfolio**.

In the **Inbox** tab, switch between Inbox, Today, and Upcoming. Today separates
past-due tasks; Upcoming shows the next seven days in the workspace time zone.
Swipe a task right to complete or reopen it, or left to schedule it. In
**Projects**, select a project and switch between List and Board. The Projects
tab uses a split view at regular widths. Drop a card in another status column or
use the card's **Move to** menu. The tab also creates projects and opens the
**Epics** list; see [Projects and epics](#projects-and-epics).

Tap **Search** in the toolbar to find tasks and projects saved on this device,
offline too. Tasks match on title, task ID, and description, projects on name.
Search ignores case and Polish diacritics.

Tap a task to edit it, add a comment, or view its WorkLogs in chronological
order. WorkLogs need a live connection. See [Task details](#task-details) for
the fields. Edits queue locally and replay when connected. A comment
that has not reached the server yet is marked **Pending sync**; a rejected one
says **Not sent, see Unsynced**. The **Unsynced** toolbar badge
counts pending and blocked writes and captures that need review. If the server
rejects a stale edit, compare the current server version with your draft before
saving again.

A task created offline with Quick Capture or the share sheet appears at once in
its project, or in Inbox when it has no project. It is marked **Pending sync** until
the server copy arrives, or **Not sent, see Unsynced** if it needs review. Tap it
to open **Unsynced**. Today, Upcoming, and search list it only after it syncs.

- `taskoid://task/<id>`, `taskoid://project/<id>`, `taskoid://worklog/<id>`, and
  `taskoid://epic/<id>` open accessible items in the active workspace.
- `taskoid://view/portfolio` and `taskoid://view/overview` switch tabs;
  `taskoid://view/inbox`, `taskoid://view/today`, and `taskoid://view/upcoming`
  open the corresponding Inbox segment.
- `taskoid://add?title=Follow%20up` opens an editable draft and does not save it.
  The draft stays bound to the workspace that opened it.

Malformed or unsupported links show a dismissible notice without replacing the
current screen or draft.

**Settings → Sign out** in both apps unpins the workspace, ends its sign-in, and
always clears its widgets and all Taskoid reminders. It also clears the local
projection, sync cursor, and cached reads. When the local store or the saved
connection cannot be read, sign-out still works, but the offline data stays on the
device until the store can be opened. The app says so and keeps that data out of
the app, widgets, and reminders. If the store was the problem, the app remembers
the workspace and finishes the cleanup once the store opens again.

Offline data is tied to the store that holds it. The app can open a different store,
for example when the App Group container is unavailable, so these rules apply:

- A saved workspace starts only on the store it was saved for. On any other store
  the app shows an error. Try again later, or sign out and connect again to use the
  store that is open now.
- Sign-out records the store before it clears anything, and drops the record only
  when the store is cleared and the saved connection is gone. A store with a readable record
  is never opened as a workspace. If the app is stopped at any point in between, the
  next launch finishes the sign-out instead of restoring the workspace.
- Widgets, App Intents and the share extension lose access to the workspace just
  before the record is written, so they stay out of it even if the app is stopped
  there. A widget that is already on screen changes when iOS or macOS reloads it.
- While a sign-out runs, no other cleanup starts. One that is requested in the
  meantime, for example when the app becomes active, runs right after the sign-out.

An unreadable pending cleanup record has its own notice. A readable saved
connection may still restore, including after an interrupted sign-out if the
unknown record covered that store. Blocking all workspaces on an unknown record
could lock the user out indefinitely; Taskoid does not guess which data to delete.
Known, readable records still block their covered store. Startup and cleanup retry
preserve unreadable bytes. **Limitation:** a later sign-out overwrites that record,
and a successful cleanup removes it; after relaunch the notice disappears and an
upgrade cannot recover the old record. Preserve it across sign-out in follow-up
[#200](https://github.com/coderoadpl/taskoid/issues/200). If this began after a
downgrade, update Taskoid before signing out or changing connections.

Switching to another workspace clears the previous one the same way, with one
difference: if the previous store cannot be cleared, the switch stops and the
previous workspace stays connected. Pinning the same workspace again keeps its
data. A new sign-in replaces the previous one only when the switch succeeds.
**Cancel** stops a switch until the app starts clearing the previous workspace;
after that the switch runs to its end.

Sign-out removes a saved grant only if its sign-in ID still matches, in the same
Keychain lock as the comparison. An unreadable Keychain item is left intact.
The confirmation explains how to revoke the old sign-in under **Connected apps**
on the web when Keychain access or the network fails. An in-memory OAuth session
can revoke its own token when Keychain access fails, but app sign-out reloads the
Keychain after ending that session, so it needs manual revocation in this case.

Decision for interrupted workspace switches: old-grant revocation remains best
effort. Taskoid does not persist a second refresh token or automatically retry
revocation after relaunch. A stop after saving the replacement can leave the old
grant valid; remove that old sign-in under **Connected apps**. The leave prompt
states this before switching to another workspace. Reconnecting to the same
workspace keeps its data and skips the switch confirmation, so this limitation
has no up-front reminder there. It also applies to an interrupted sign-out; local
cleanup does not prove server-side revocation.

Each saved connection names the sign-in it belongs to. When the stored sign-in is
a different one, the app neither uses nor revokes it and asks you to sign in again.
Connections saved by older versions keep working.

Both actions warn about unsynced edits first and never delete them. Unsynced outbox
entries stay bound to the original workspace. Reconnect to that workspace to replay
queued edits; other workspaces cannot replay them. A change exhausted while being
prepared, with no first-send receipt binding, offers **Retry** and quick-add
editing. Retry replaces it atomically with a fresh queued attempt and keeps the
original quick-add date context. A change that may have been sent keeps the
server-check warning and cannot take that path. **Copy local change** formats
task, project and epic update fields with labels in the app language. Reference
fields currently retain IDs for projects, statuses, sections, parents, epics and
labels; they do not resolve display names.
Attempts older than 24 hours are
not replayed; they appear under **Unsynced**.

## iOS Quick Capture and sharing

In a connected workspace, tap **+** in the toolbar and type or dictate a draft
using the system keyboard. Taskoid previews the parsed text online. Without a
connection, **Save offline** queues the raw text and replays it on the next
sync. An `add` link can also prefill a draft on first launch, but it cannot write
without a workspace and an explicit save.

From Safari or another app, use **Share → Taskoid** to open the same composer
with editable text. A web share starts with the page title and HTTP(S) URL;
plain text works too. Imported text is quoted so Quick Add treats it as literal
text, not task metadata. The extension strips spoofing format controls while
keeping RTL text and emoji joiners. It rejects raw input over 8,000 UTF-16 code
units before normalizing, and rejects drafts over 2,000 units after quoting.

The sheet displays the pinned workspace slug beside **Save to Taskoid**. If
the active workspace changes or access is lost, the save is refused. The
extension checks the store schema, queues the capture in the shared App Group
and closes the database before returning to the source app. It never uses the
network or stores credentials. The app replays the capture with its original
idempotency key. Cancel leaves the outbox unchanged.

When a signed iOS upgrade first opens a workspace with a legacy local store
and no shared store, it verifies a SQLite backup in the App Group before
removing the legacy database and its sidecars. Pending writes and the install
identity stay intact. The upgrade never replaces an independent shared store.

The unsigned iOS gate verifies the embedded extension and activation rules,
Quick Capture, and prefilled links. Shared-outbox tests use two independent
connections and an intercepted HTTP transport. Live Safari and App Group
verification is part of [O2](#install-on-the-owners-machines).

## macOS Portfolio

Enter the Taskoid HTTPS origin while connected to Tailscale. **Check connection**
verifies `/api/v1/me`; **Use this workspace** pins the one workspace granted in
single-owner mode. There is no Taskoid password. Change the pin in Settings.
Only Debug builds accept HTTP on loopback.

When the check is denied, the app reads the server's public `/api/config`. A
server with Together sign-in ([ADR-0022](../docs/decisions/0022-together-oidc-upstream-sign-in.md))
adds **Continue with Together in the browser**, which opens `/login` on the same
origin. Under `together-only` the notice says the app still connects through the
server's Tailscale address. The app does not sign in with Together itself: that
arrives with Taskoid's own authorization server in phase C. Without the Together
block the notice is unchanged.

The home timeline shows week, month, or quarter. Use the arrows to browse, or
press `T` while the timeline has focus to return to today. Each read includes
one adjacent period on either side. The most recent window for each zoom is
stored in SQLite and can be reopened offline while it covers the selected
period. Epic detail, linked tasks, and WorkLogs require a live connection.

Select an epic bar or its row to open the inspector. **Open thread** hands the
server-provided HTTPS URL to macOS. **Copy resume command** writes the supplied
text or shell-quoted arguments to the clipboard; Taskoid never runs them.

## macOS Quick Add

Click **Quick Add** in the menu bar or press **⌃⌥Space** from any app.
macOS Input Sources can reserve this combination for switching input sources.
If it conflicts with macOS, Raycast, or VoiceInk, open Quick Add from the menu
bar and choose another key and modifiers in **Settings → Quick Add shortcut**.
Paste or dictate into the same field and press **⌘↩** to save.

The preview comes from the server's `tasksQuick` endpoint. Unrecognized repeat
text does not become a one-off task unless you choose **Add once**. If the
preview fails or you are offline, you can still save the full text locally.
Taskoid retries when it can reach the server. Captures that the server cannot
resolve remain on this Mac and count toward **Needs review**.

To check the shortcut manually, open Taskoid, switch to another app, and press
**⌃⌥Space**. You should be able to type immediately without clicking the panel.
Repeat with a custom shortcut after setting it. Automated tests do not
register a system shortcut.

## macOS Tasks

Open Overview, Inbox, Today, Upcoming, or Projects from the sidebar. Today
separates overdue and due-today work; Upcoming groups the following seven days
in the workspace time zone. **Epics** lists every epic by state, and **New
project** is in the sidebar; see [Projects and epics](#projects-and-epics). A
project can switch between list and board. Drop a
card in another status, or select it and use **Move selected task**. Overview
rows open the task, project, epic inspector, or WorkLog they name.

Use `q` for Quick Add, `g p` / `g o` / `g i` / `g t` / `g u` to navigate,
`j` / `k` to select a task, `x` to complete or reopen, `e` to edit, and `⌘K` for
commands and saved tasks. Single-key shortcuts leave text entry alone. Task
details show the editable fields, comments, including those still waiting
to sync, and a live, oldest-first WorkLog timeline.

Edits, status moves, completion and comments are queued locally. **Unsynced**
shows pending writes, retries, definitive rejections and Quick Adds that need
review. If the task changed on the server, compare its current version with
your preserved draft before applying your edit again. Tasks that have not reached
the server yet are listed at the top of their project or Inbox.

Run `apple/scripts/gate.sh mac-ui` only in an interactive MacBook Pro session,
where you can accept the **Enable UI Automation** prompt. Do not run it on
headless `mac-pro-m1`: waiting for that prompt can also stall subsequent hosted
unit tests. Use `gate.sh spm` and `gate.sh mac` on the headless host. The UI
fixture uses a temporary database and never connects to a real workspace.

## Task details

Both apps edit the title, description, status, priority, due date, deadline,
blocked flag and reason, project, section, epic, labels, and subtasks. All of it
works offline: the task shows your version at once and after a restart, and the
change is sent when the app reconnects.

- **Project move.** The section is cleared, because sections belong to one
  project, and the task takes the matching status in the new project. Its subtasks
  move with it. A subtask moved on its own leaves its parent task.
- **Epic.** Set it on the top-level task; subtasks show their parent's epic. Only
  planned and active epics can be assigned.
- **Blocked reason.** Up to 280 characters. Clearing **Blocked** clears the reason.
- **Subtasks.** Add, complete, reopen, or open them from the parent. A task with
  open subtasks cannot be completed until they are finished.
- **Sensitive projects.** The description and blocked reason stay hidden and are
  never overwritten.

A task takes one queued edit at a time. Until that edit is sent, its fields are
read-only, but you can still add subtasks and comments.

Descriptions and comments are rendered as Markdown: headings, lists, checkboxes,
quotes, code, emphasis, and links. Only `http`, `https`, and `mailto` links open;
images are not loaded. Very long or unusual text is shown as plain text. Tap
**Edit description** to change the source.

You can edit or delete your own comments. An unsent comment is replaced or removed
on this device without reaching the server. If the app cannot tell whether a
comment was sent, it stays read-only until you decide in **Unsynced**. Comments by
other people are read-only here, even for a workspace owner.

A due date with a time names its time zone, such as `10:30 CET`, in rows, on the
board, and in the details. A date without a time has no zone.

## Projects and epics

Both apps create and edit projects and epics, offline too.

- **Project.** Name, key, description, color, icon, and parent project. The key is
  suggested from the name until you change it; it has 2 to 6 letters and is unique
  in the workspace. Projects nest up to three levels. Inbox keeps its key and place.
- **Epic.** Name, description, color, start and target dates. An epic belongs to the
  workspace, not to a project: tasks from any project join it through their **Epic**
  field. The server creates it as planned; start, complete, cancel, or reopen it in
  its form. Closing an epic with open tasks asks whether to keep or detach them.
- **Unsent.** A new project or epic is listed as **Pending sync** until the server
  copy arrives. It cannot hold tasks before that. If the server rejects it, for
  example because the key is taken, open it from the list or **Unsynced** and fix it.
- **Conflicts.** If the server copy changed first, the form keeps your fields, takes
  the other fields from the server, and shows what differs before you save again.

A project or epic takes one queued edit at a time. Sensitivity, estimate scheme,
archiving, and the epic owner are set in the web app or CLI.

## Offline sync

The engine verifies the account and workspace, checks an existing cursor before
replaying pending writes, and commits the snapshot, read models and widgets in
one transaction. Cursor expiry clears the cache without clearing the outbox.
Confirmed access loss also blocks pending writes and leaves their local text
available in `UnsyncedChanges`. The poller checks immediately, then every 15 s
in the foreground or 60 s without a key window, with capped backoff on failures.

A retry uses the original idempotency key and is never sent after the 24-hour
receipt window or when the transport's `receiptBinding` has changed, even for
the same account and workspace. `HTTPSyncTransport` generates a random UUIDv4
by default. To retry across a transport restart, the credential lifecycle must
persist and supply that marker only while the credential and grants are unchanged;
replace or discard it on sign-out, re-authentication, grant changes or uncertain
continuity. Never derive it from store identity or credential values.

Offline Quick Add previews the original text and reference time; blockers
require review. Once a capture is cleared to create, a retry replays that create
without re-previewing.
Plain HTTP is available only in debug builds and only on loopback.

The Apple gates exercise replay against a fake transport. With a seeded local
dev server, run the opt-in write test for real receipts and `If-Match` conflicts:

```bash
TASKOID_LIVE_URL=http://127.0.0.1:46317 swift test --package-path apple/TaskoidKit --filter LiveSync
```

## Local reminders

`ReminderScheduler` reads local tasks and project sensitivity in one transaction,
without a network request. It keeps the nearest 60 future timed dues on open
tasks, ordered by instant and then task ID. Date-only dues are skipped.
Only projects explicitly marked normal may expose a task title; sensitive or
unknown projects use `Taskoid reminder`, with no project name or body. The
pending system queue is diffed by identifier and `userInfo` metadata, not by
the date components returned by the notification center. Replacing a due
updates `taskoid.reminder.<storeKeyHash>.<taskId>`; unchanged requests are left
in place. `reminder_schedule` remains reserved in the schema.

Snapshot projections store timed dues as UTC instants (`...Z`). An explicit
offset also determines the instant; only floating local due-date inputs are
resolved as wall times in the task's time zone. Warsaw's missing
`2027-03-28T02:30` becomes `03:30 CEST` (`01:30Z`); the repeated
`2027-10-31T02:30` uses the first occurrence (`00:30Z`), unless the input
carries `+01:00` (`01:30Z`). The one-shot trigger uses Gregorian components and
the resolved fixed offset, so it cannot pick the other occurrence. Fractional
seconds round up to the next whole second in the trigger.

On macOS and iOS, each workspace scheduler is chained into `SyncEngine`
alongside widget reloads. Snapshot commits and pending task edits reconcile, including
timed edits while offline. Cursor expiry leaves requests in place until a fresh
snapshot commits. Confirmed access loss clears pending and delivered reminders
and snoozes for that workspace. A fresh snapshot resumes scheduling on recovery.

The app requests notification permission only after a user saves a new or edited
due date or time in the task editor, never at launch, on sync, or when clearing a
due. Tapping the body opens the task in Taskoid. **Open thread** looks up the
latest actionable WorkLog in the active workspace and opens its HTTPS URL or
copies its resume command or ID; it never runs commands. This lookup needs a
connection. **Snooze 15 min** schedules one replacement under
`taskoid.snooze.<storeKeyHash>.<taskId>` with the same actions and redaction.
Regular reconciliation leaves snoozes and other workspaces' queues alone. An
old notification cannot control a different active workspace.

On iOS, both the Schedule swipe action and the task detail editor use the same
save path for due edits. Signing out clears pending and delivered reminders.
Automated tests use an in-memory center and bypass live OS category
registration in test hosts.
For the manual MacBook Pro check, use a built macOS app and set the Taskoid alert
style to Banners or Alerts under System Settings → Notifications. Save a timed
due two minutes ahead, grant permission if prompted, and capture the delivered
notification. Repeat as needed to check the body tap, Open thread, and Snooze 15
min. Verify that a sensitive project shows only `Taskoid reminder`. Banner
delivery also depends on Focus and the system notification settings.

## macOS links

Open `taskoid://task/INB-1` to focus a task or `taskoid://view/today` to switch views.
`taskoid://add?title=Follow%20up&project=INB&due=2026-12-11` opens an editable
Quick Add sheet unless a form is already open. The draft belongs to the workspace
that opened it and saves only after **Add task**. Query values accept `+` as a
space and `%2B` as a literal plus; the optional due field accepts an ISO date or
timestamp. Other routes use public IDs, with project keys also accepted for
projects. WorkLog links emit the canonical `wl_` ID and still accept the legacy
`wlg_` alias. Task and project cache misses can refresh the snapshot at most once
every 30 seconds without sending queued changes. Unexpected query keys, fragments
and malformed routes show a dismissible banner and do not interrupt navigation.

## Widgets and Shortcuts

| Widget | Home Screen or desktop | iOS Lock Screen |
|---|---|---|
| Today | Small, medium, large, extra large where available | — |
| Needs decision | Small, medium | Rectangular, inline |
| Next task | Small | Circular, rectangular |
| Agents working | Medium | — |
| Project | Medium, large | — |
| Epiki w toku | Small, medium, large | — |

Edit the **Project** widget to choose a project. With no selection it uses the
normal Inbox, or the first normal project by name. If a selected project is no
longer available, the widget stays empty. **Today** adds a timeline entry at
midnight in the workspace time zone. **Epiki w toku** shows up to five epics.

**Today**, **Next task**, and **Project** offer a checkmark that completes the
task without opening Taskoid. The extension queues an update with the cached
ETag and removes the task from widget projections in one short SQLite
transaction. It closes the connection before asking WidgetKit to reload. Taskoid
replays the queued update on its next sync. Selecting a row instead of its
checkmark opens the corresponding item in Taskoid.

Shortcuts exposes **Add Task**, **Complete Task**, **Search Tasks**, and
**Open Task**. Add Task saves a literal title to the outbox without opening the
app; Quick Add syntax in a title is not interpreted. Search uses the local FTS5
index. Open Task validates the selected task before opening its `taskoid://`
link. Widgets and Shortcuts expose only projects explicitly marked normal in the
active workspace. They do not expose data after access is revoked. The widget
extensions do not use the network or hold credentials.

**Add Task** in the iOS and macOS Control Center gallery is a control, distinct
from the Shortcuts action of the same name. It opens `taskoid://add` in Taskoid
and shows Quick Capture; nothing is queued until you choose to save. For the
O2 gallery check, add **Add Task** from Control Center, capture the gallery
screenshot, then activate the control and verify that it opens an unsaved draft.
Use a build with App Intents metadata extraction enabled; the gates skip it.

The ad-hoc gates verify the embedded widgets and exercise fixture-backed
rendering and store access. They leave App Group sharing disabled. On
mac-pro-m1 (Xcode 27.2), the embedded Debug bundles occupy 49,984 KiB on macOS
and 49,860 KiB in the iOS simulator build (`du -sk`, including debug code,
before App Intents metadata extraction). These are disk sizes, not memory
measurements. Live sharing and process memory checks are part of
[O2](#install-on-the-owners-machines).

### iOS background refresh

With a connected workspace, Taskoid requests its next `BGAppRefreshTask` on
background entry and at the start of a refresh, at least 15 minutes after each
request. iOS controls whether and when it runs. Sign-out and revoked access
cancel pending requests; expiration or the 25-second local deadline cancels
an active refresh. With a valid revision and no outstanding writes, Taskoid
checks for changes before downloading a snapshot. Sync reloads changed widget
kinds; sign-out and revoked access invalidate all widget timelines.
The WidgetKit timelines remain the baseline; APNs push is deferred to M6 (US-073).

For the interactive O2 check, run an App Group-enabled build from Xcode on a
physical iPhone with Background App Refresh enabled, connect a test workspace,
and send Taskoid to the background. Make a change on the server that affects
one widget kind. Pause execution in Xcode and enter the following in LLDB:

```text
e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"pl.coderoad.taskoid.refresh"]
```

Continue execution and look for `background-refresh` with `synced: true` and a
`widgets` reload for the affected kind. The simulator may reject scheduling
with `BGTaskSchedulerError.unavailable`; an LLDB invocation alone does not
verify delivery.

## Local store

`TaskoidStore` keeps one SQLite database per signed-in workspace, through
[GRDB](https://github.com/groue/GRDB.swift) 7.12.1 (MIT, pinned exactly). The
app, its widgets and its extensions open the same file, so every connection
follows the same rules:

- **Location.** `<App Group container>/Library/Application Support/Taskoid/stores/<key>.sqlite`,
  with the App Group `TASKOID_APP_GROUP` (`group.pl.coderoad.taskoid`). Without a
  group container (an ad-hoc or misconfigured build) the store uses the
  app's own `Application Support/Taskoid/stores/` and reports
  `widgetsAvailable == false`; it never crashes.
- **Key.** The lowercase hex SHA-256 of `origin|principalId|workspaceId`. The
  active key lives in the App Group's `UserDefaults` under `activeStoreKey`.
  The database records its identity in `meta` and refuses to open for another
  one.
- **Connections.** A `DatabasePool` in WAL mode with persistent WAL,
  `busyMode` timeout 5 s, `foreign_keys = ON`, `synchronous = NORMAL` and
  suspension notifications observed. Opening and migrating run inside an
  `NSFileCoordinator` write; widgets open a read-only pool inside a coordinated
  read and read only the `widget_*` tables and `meta`.
- **Schema.** Migration `v1` creates `meta`, the projection tables, `task_fts`
  (FTS5, kept in step with `task` by triggers), `read_model`, `outbox`, the six
  `widget_*` tables and `reminder_schedule`. Migration `v2` retains each outbox
  entry's receipt binding and Quick Add create phase. Migration `v3` adds a
  widget project catalog and task rows keyed by project. Migration `v5` lets the
  outbox hold project, epic, and comment edits; queued rows keep their IDs. A store
  written by a newer schema refuses to open.
- **Outbox.** A sender claims a row with one compare-and-set `UPDATE`. Only the
  matching lease owner and attempt can acknowledge, release or block it, even
  when the same owner claims an expired lease again.
- **Replay.** Edits go out in order, and a failing edit never stops the pull. A
  server error, an unreadable reply or a denial that is not a Taskoid access
  error postpones the edit with a growing delay; the eighth failure blocks it so
  later edits can go. A row leased by another sender holds the rows behind it
  until the lease ends. A pull by one sender leaves another sender's lease
  valid; a sign-out, a revocation or a new session ends it, even after
  reconnecting to the same workspace.
- **Access loss.** Only a well-formed Taskoid access error, or a confirmed
  change of owner or workspace, purges local data. A bare 401 or 403, such as a
  proxy or captive-portal page, fails that sync and keeps the cache and edits.
  After three bare denials from `/me`, both apps show "Access could
  not be confirmed", identify the offline copy and its last sync time, and offer
  Retry and Connection settings. Network and unavailable errors preserve that state.
  A workspace without a snapshot says no offline copy is available; a revoked
  workspace does not show this notice. A successful `/me` in the sync engine
  clears the state even if a later data read fails. Overview and portfolio reads
  use separate access guards: their successful verification clears the notice
  only on the next engine sync (polling backs off up to 120 seconds).
  A recognised denial still clears the copy. A quiet successful poll updates the
  last sync time without rewriting the projection or refreshing widgets.
- **Widgets.** A full projection replacement clears the `widget_*` rows. Callers
  that repopulate them do so in the same transaction as the new cursor. Widget
  callers open a `WidgetProjectionReader` for each snapshot and close it as soon
  as the snapshot is read.
- **Purge.** Closes all in-process store pools for the database before deleting
  the `.sqlite`, `-wal` and `-shm` files. After purge, callers trigger a widget
  timeline reload so widgets discard the previous snapshot.

### Two-process prototype

`TaskoidStoreProbe` is a small executable the tests launch as a second process
(macOS only). It prints `ready`, waits for `go` on stdin, runs one mode and
prints a JSON report as its last line:

| Mode | What it does |
|---|---|
| `read` | Reads `widget_today` with `meta.cursorSeq` until it sees the target sequence, counting busy errors and inconsistent reads. |
| `write` | Enqueues outbox rows, each through a freshly opened store. |
| `claim` | Claims one outbox row at a given clock and lease. |

The tests find the probe next to the test bundle, so they need no host path.
The `MultiProcess` suite proves three cases: a child reader observes the
initial, midpoint and final cursors without seeing `SQLITE_BUSY` or a
half-written projection, and the WAL truncates afterwards; parent and child
writers land every row with a
unique `clientMutationId`; a suspension notification in the parent neither
blocks the child nor stops the parent after resume. Run it in a loop with:

```bash
cd apple/TaskoidKit
for i in $(seq 1 20); do swift test --force-resolved-versions --parallel --filter TaskoidStoreTests.MultiProcess || break; done
```

The store tests share one process, and a suspension notification reaches every
pool in it, so each store test takes the `storeExclusive` trait and they run
one at a time.

## API codegen

`TaskoidAPI` gets its types and client from
[swift-openapi-generator](https://github.com/apple/swift-openapi-generator),
run as a SwiftPM build plugin on every build. Its inputs sit next to the
target sources:

| File | What it is |
|---|---|
| `Sources/TaskoidAPI/openapi.json` | The Swift-facing OpenAPI document. Generated, committed, never edited by hand. |
| `Sources/TaskoidAPI/openapi-generator-config.yaml` | `generate: [types, client]`, `accessModifier: package`, `namingStrategy: idiomatic`. |

`pnpm run openapi:generate` writes the document next to
`packages/contract/openapi.json`, and `pnpm run openapi:check` (part of
`pnpm run check`) byte-compares both. The document comes from
`toSwiftDocument` in [scripts/openapi-swift.ts](../scripts/openapi-swift.ts),
which applies these rules in order:

1. Keep only the operations in `SWIFT_OPERATION_IDS`, then drop the schemas
   they no longer reach. A missing operation ID fails the script.
2. Remove nested `$schema` keys.
3. Drop `additionalProperties: false` from response schemas, so a new server
   field does not break an older app. Request schemas stay closed.
4. Drop `pattern` from `date` and `date-time` strings.
5. Widen `state` (alongside `agentKind`), `agentKind`, `category`,
   `statusCategory`, `displayState`, `entityType`, `startSource`, `endSource`,
   and `Problem.code` to plain strings in responses. Quick-add blocker and
   warning codes stay closed. Add a fallback branch to the `open` tagged
   unions so new server values decode.
6. In responses, rewrite `anyOf: [X, {type: null}]`, which the generator skips.
   A plain `X` becomes `type: [t, "null"]`; a composite `X` replaces the `anyOf`
   and its property is dropped from `required`.
   In requests, preserve explicit null with free-form schemas for:
   - `taskUpdateRequest`: `parentId`, `epicId`, `sectionId`, `due`, `deadline`,
     `start`, `durationMinutes`, `estimate`, `blockedReason`, `assigneeActorId`.
   - `projectUpdateRequest`: `icon`, `parentId`.
   - `epicUpdateRequest`: `ownerActorId`, `startOn`, `targetOn`.
   - `workLogRouteRequest`: `projectId`, which stays required.

   The other nullable fields in `tasksCreateRequest`, `projectCreateRequest`,
   and `epicCreateRequest` keep their Swift types, so `nil` omits the key. All but
   the task's `epicId` default to null, and the transform fails if one loses that
   default. `epicId` has no default, but an explicit
   null never helps: without a parent it equals omission, and with a parent
   only omission inherits the parent's epic. Unlisted nullable request
   schemas fail the transform with their JSON pointer.
7. Inline the recursive JSON-value `$defs` as `{}`, which the generator maps
   to `OpenAPIValueContainer`.
8. Reject any remaining `type: "null"` node in paths or component schemas,
   reporting its JSON pointer.

The generated Swift is not committed; it lives under `TaskoidKit/.build`.
Use `TaskoidClient` rather than the generated `Client`: it returns the data
and response metadata separately, and adds the pinned workspace and write
headers. In `TaskoidTaskPatch`, use `.set(value)` to replace a nullable field,
`.clear` to send JSON `null`, and `.unchanged` to omit the key. Use `.unrouted`
to send the required `projectId: null` when unrouting a work log. The wrapper
keeps the free-form OpenAPI containers private to request encoding.

The generator is pinned to 1.12.2. From 1.13.0 it emits `package import`
lines and silences their unused-import warning only on Swift 6.4 or newer, so
on Swift 6.3 the `-warnings-as-errors` build fails.

When Xcode first opens the project it asks you to **Trust & Enable** the
`OpenAPIGenerator` plugin. Accept once per machine. The gates pass
`-skipPackagePluginValidation`, so they never stop on the prompt.

Measured on the MacBook Pro (2026-12-07, Swift 6.3.3) with the `gate.sh spm`
flags:

| What | Result |
|---|---|
| Generated sources | 41,308 lines, 2,493,460 bytes (`Types.swift` 35,920 lines, `Client.swift` 5,388 lines) |
| Clean `swift build` (dependencies included) | 67.8 s |
| Incremental build after touching `TaskoidStore.swift` | 9.3 s |
| Incremental build after touching `TaskoidAPI.swift` | 4.6 s |

## Recorded API fixtures

Run `pnpm run db:up` then `pnpm run apple:fixtures:update` from the repository
root when changing an allow-listed response or the shared error or sync code
lists. Review and commit the regenerated fixtures in
`TaskoidKit/Tests/TaskoidAPITests/Fixtures` and
`TaskoidKit/Tests/TaskoidSyncTests/Fixtures`; do not edit the fixtures by hand.
The update run deletes every `*.json` in `TaskoidAPITests/Fixtures` that it
did not record (except `error-codes.json`), and ordinary integration runs fail
on such a file.
Ordinary integration runs compare the recorded responses; `pnpm run check`
checks the allow-list and pins both code lists. `apple/scripts/gate.sh spm`
replays the responses through `TaskoidClient` and the generated Swift types
with a stubbed `URLSession`, without a running server or network access.

The native client distinguishes a tailnet identity outage from an ordinary
503 by `code: "unavailable"` and `details.reason: "tailnet_identity_unavailable"`,
not by the human-readable problem detail.

## App icon and privacy manifests

Each app target has an `AppIcon` set in its `Assets.xcassets`: one opaque
1024 px image for iOS, and 16 to 512 pt images at 1x and 2x for macOS. The mark
is the Raycast extension's check in white on the terracotta accent `#c2410c` from
[ui-direction.md](../docs/design/ui-direction.md).

Every app and extension folder has its own `PrivacyInfo.xcprivacy`; both widget
targets share the one in `Apps/TaskoidWidgets`. The manifests declare no
tracking and no collected data, because data goes only to the workspace server
you connect to. The only required-reason API in use is `UserDefaults`: `1C8F.1`
for the App Group suite in every bundle, and `CA92.1` for app-only settings in the
two apps. If you add another
[required-reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api),
declare it in every bundle that uses it. The hosted tests check that each built
bundle contains its manifest.

## Languages

The apps, widgets, share sheet, and Shortcuts are in English and Polish and
follow the system language. Every target ships the same catalogue,
`Apps/Localization/Localizable.xcstrings`. TaskoidKit has no strings of its own:
its text resolves in the app bundle, so `swift test` sees the English keys. Siri
phrases are in `Apps/SharedIntents/AppShortcuts.xcstrings`.

To add text, write the English string in Swift as a literal in a SwiftUI view or
as `String(localized:)`, then add the key with its Polish value to the catalogue.
Use the terms from `web/src/lib/copy.ts`. Accessibility identifiers are never
translated; UI tests launch in English unless they test Polish.

`gate.sh mac` and `gate.sh ios` have the compiler emit every key it finds and run
`pnpm run apple:localization-check`, which fails on a key that is missing from the
catalogue, has no Polish value, or changes a placeholder. The hosted app tests
then check the compiled Polish tables in the app and each extension.

## Toolchain

You need Xcode 26.6 or newer with the macOS 26 and iOS 26 SDKs. You also need
an iOS 26.x simulator runtime. The apps' deployment target is 26.0, so an older
runtime such as iOS 18 cannot run them. Install the runtime with:

```bash
xcodebuild -downloadPlatform iOS
```

The JS side of the repo needs Node 24 and pnpm (see the root README), because
the gates run the Swift licence check and the localization check through `pnpm`.

## Bootstrap and gates

```bash
apple/scripts/bootstrap.sh   # generates apple/Taskoid.xcodeproj
apple/scripts/gate.sh spm    # licence check, Swift grep lint, swift build -warnings-as-errors, swift test
apple/scripts/gate.sh mac    # xcodebuild test, scheme TaskoidMac, unsigned
apple/scripts/gate.sh ios    # xcodebuild test, scheme TaskoidIOS, on the simulator pick-sim.sh picks
apple/scripts/gate.sh all
```

How the gates run:

- `gate.sh mac` and `gate.sh ios` regenerate the project first, so a stale
  project cannot hide a spec error.
- Package versions come only from the committed `Package.resolved` files:
  `swift` runs with `--force-resolved-versions`, and `xcodebuild` runs with
  `-onlyUsePackageVersionsFromResolvedFile`.
- Build output goes to `apple/build/`, which is gitignored.
- `pick-sim.sh` chooses an iPhone by default; `pick-sim.sh --ipad` chooses an
  iPad. It honours `TASKOID_SIM_UDID` and `TASKOID_SIM_MIN_IOS` (default `26.0`).
  To check both layouts, run `gate.sh ios` first with the default destination
  and again with `TASKOID_SIM_UDID="$(apple/scripts/pick-sim.sh --ipad)"`.
- The iOS UI tests use a debug fixture, not a live workspace. They verify the
  saved Portfolio offline, the inspector layout, and handoff of the exact HTTPS
  URL to SwiftUI's opener. Whether an installed T3 Code app claims that link is
  a separate on-device check.

The Swift grep lint fails on:

- `@unchecked Sendable`, `nonisolated(unsafe)`, `try!`, `as!`, `fatalError(`
  and `@_exported` in the module and app sources;
- `import JavaScriptCore` anywhere in `apple/` outside the `apple/build/`
  output;
- `print(` in `TaskoidKit/Sources`;
- a `TaskoidKit` target importing a `Taskoid*` module outside its layer
  (`TaskoidSync`: API, Store; `TaskoidFeatures`: Sync, Store, System; `TaskoidSystem`:
  Store, Sync; `TaskoidStoreProbe`: Store; the rest: none), reported with file
  and line.

The JS gate `pnpm run check` runs `pnpm run apple:license-check`
([scripts/apple-license-check.ts](../scripts/apple-license-check.ts)). It maps
every pin in both `Package.resolved` files to a licence and fails on:

- an unknown identity;
- a moved location;
- a branch pin;
- a licence outside the allow-list;
- a `Package.swift` dependency that `Package.resolved` does not pin, or pins
  from another URL;
- a path dependency, or a declaration not in the literal
  `.package(url: "…")` form, which the check cannot verify.

Declarations inside Swift comments are ignored. It needs no Xcode, so it also runs on Linux CI.

The macOS CI job is staged in
[.github/workflows-staged/apple.yml](../.github/workflows-staged/apple.yml).
It is never a required check.

## Install on the owner's machines

Run the commands below from the repository root on the Mac that owns the Xcode
signing account. The gates still use `Config/Unsigned.xcconfig`; to preview
these commands without signing or uploading, run `apple/scripts/archive.sh --dry-run all`.

1. **O1 — Set the paid Apple Developer team.** Check membership at
   [Apple Developer](https://developer.apple.com/account). If needed, create the
   gitignored file with
   `test -e apple/Config/Local.xcconfig || cp apple/Config/Local.xcconfig.example apple/Config/Local.xcconfig`.
   Set `DEVELOPMENT_TEAM = <id>` in `apple/Config/Local.xcconfig`; keep the ID out
   of Git.
2. **O2 — Sign in to Xcode and install on the Mac.** In Xcode → Settings →
   Accounts, add the Apple ID for that team. Run `apple/scripts/archive.sh mac-local`.
   This uses automatic provisioning and installs the development-signed build at
   `~/Applications/Taskoid.app`; it does not use Developer ID notarization. If an
   older copy was installed, the script prints where it saved it.

   For the iOS share check, enable the same `TASKOID_APP_GROUP` for the app
   (`pl.coderoad.taskoid`) and share target (`pl.coderoad.taskoid.share`), then
   run the development-signed `TaskoidIOS` scheme on an iPhone. Pin a test
   workspace and sync once. In Safari, share a page to Taskoid and cancel; the
   outbox must remain unchanged. Repeat with the network off after the page
   loads, tap **Save to Taskoid**, and check that the app shows one queued capture.
   Reconnect and verify that the draft produces exactly one task after sync.
   Attach Xcode to the share extension process and record the Memory Gauge
   reading while its composer is open. The unsigned simulator gate does not
   measure process memory or exercise the signed App Group.

   For the widget check, use the same App Group for each app and its `.widgets`
   target. Add Today, Next task, and a configured Project widget to a test
   workspace. Complete tasks from the widgets with Taskoid closed, then open the
   app and verify that sync replays the writes once. Check that Shortcuts can add
   a task without opening Taskoid, and that search does not show tasks from
   sensitive projects. Attach Xcode to each widget extension and record the
   Memory Gauge during repeated completion and timeline reloads.

3. **O3 — Create the iOS app record.** In [App Store Connect](https://appstoreconnect.apple.com/apps),
   choose New App → iOS, name `Taskoid`, bundle ID `pl.coderoad.taskoid`, and SKU
   `taskoid-ios`. The bundle ID cannot be changed after creation.
   Run `apple/scripts/archive.sh ios-archive` before O4; run it before creating
   the record if the bundle ID is not yet listed. Rebuild the archive after any
   team change; Xcode exports with the archive's team.
4. **O4 — Upload to TestFlight.** This is a store upload. Only when you intend to
   upload the existing iOS archive, run `TASKOID_UPLOAD_OK=1 apple/scripts/archive.sh ios-upload`.
   Install the build from TestFlight, connect the iPhone to Tailscale, and enter
   the tailnet origin URL in Taskoid. Check that onboarding says “Connected as …”
   on both devices.

## Hosts and the toolchain probe

| Host | Xcode | Swift | SDKs | iOS simulator runtimes | Gates |
|---|---|---|---|---|---|
| MacBook Pro (2026-12-07) | 26.6 (17F113) | 6.3.3 | macOS 26.5, iOS 26.5, iOS Simulator 26.5 | iOS 18.3.1 (22D8075), iOS 26.5 (23F77) | spm, mac, ios |
| mac-pro-m1 (2026-12-07) | 27.2 (27B52) | 6.4.2 | macOS 27.2, iOS 27.2, iOS Simulator 27.2 | iOS 26.4 (23E244), iOS 27.0 (24A434), iOS 27.2 (24B8117) | probe only; gates not run there yet |
| mac-mini-m6 (2026-12-24) | 27.2 (27B52) | 6.4.2 | macOS 27.2, iOS 27.2, iOS Simulator 27.2 | iOS 27.2 (24B8117) | spm, mac, ios |
| GitHub `macos-26` (arm64), runner image README | 26.6 (default) | as shipped with Xcode 26.6 | iOS Simulator 26.5 | as listed by the image | spm, mac; ios on `workflow_dispatch` |
