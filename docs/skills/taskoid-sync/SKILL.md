---
name: taskoid-sync
description: Keep Taskoid in step with agent work on any fleet host. Load when a session starts substantive work (implementation, research, debugging, migration) in a repository whose root has a .taskoid.json, when such work ends, when a session summary is written, and when the owner names Taskoid. Records one WorkLog per agent session through the taskoid CLI, links it to the tasks it touches, and puts taskoid:// deep links into /summary.
---

# taskoid-sync

Template for the fleet skill that replaces `todoist-sync`. Copy it into the fleet skills directory and adjust the host table; the commands are the `taskoid` CLI shipped with this repository. The CLI is the only agent interface today: `/llms.txt` on the server lists what is live, and an MCP server is planned, not served.

## Reaching the server from every host

Taskoid runs once, on one host, and every fleet host reaches it over the tailnet. In `tailscale-single-owner` mode Tailscale Serve is the login: no `taskoid login`, no token ([setup](../../tailscale-single-owner.md#cli-bez-logowania)).

| host | role | agent kinds |
| --- | --- | --- |
| workstation | owner's machine; native app, Raycast | `claude-code`, `t3-code`, `antigravity` |
| orchestrator | fleet orchestrator and model proxy | `claude-code`, `codex` |
| dev executor | main Linux dev host | `claude-code`, `codex`, `t3-code` |
| build host | iOS and macOS builds | `claude-code`, `t3-code` |
| research host | marketing and research agent | `claude-code` |

Once per host:

1. Register the Serve origin as a Tailscale profile: `taskoid origin use https://<serve-name>.<tailnet>.ts.net --auth-mode tailscale-single-owner`. The saved profile stays active outside a checkout; inside a repository checkout the CLI may pick a local API instead, so every command below passes the origin explicitly (`--origin <url>` or `TASKOID_ORIGIN`).
2. `taskoid --origin <url> --workspace <slug> doctor --server` until every check passes; each failed check prints its fix.
3. `taskoid --origin <url> --workspace <slug> t3 map-host <host-label> <t3-environment>` so WorkLogs of this host open their T3 Code thread.

Writes over Tailscale carry an attribution: set `TASKOID_ACTOR=<agent-kind>` and `TASKOID_SESSION=<session-id>` for the session (or pass `--actor` and `--session`). Without both, a write fails with validation (exit 2) before anything is sent. The host label comes from the machine's hostname and must match the agent registered for it; a tagged node writes only as the agent registered for its tag, and a write from an unregistered `(agent kind, host)` pair is refused (exit 4). The session id is for the audit log only: never put a secret in it.

## Session lifecycle

All commands take `--json` and print one envelope; branch on the exit code, not on text (0 ok, 2 validation, 3 unauthorized, 4 forbidden, 5 not found, 8 unavailable). `T` below stands for `taskoid --json --origin <origin> --workspace <workspace>`.

1. **Route.** `taskoid --json repo resolve` reads `.taskoid.json` for the current directory, without a network call:
   - `project`: use its `origin` (when set), `workspaceId` as the workspace and `projectId` as the project;
   - `shared`: it lists `candidates` and never picks one; choose the project from the task at hand or leave the WorkLog unrouted;
   - `unmapped`, `declined` or `invalid`: record nothing for this repository unless the owner asks.
2. **Start.** `T status` reports the route, whether the server answers and is ready, the current WorkLog and its last sync. Offline is not an error: work on, record later.
3. **Open the WorkLog.** `T worklog upsert <agent-kind> <session-id> --project <projectId> --title "<goal>" --state active --repo-root "$(git rev-parse --show-toplevel)"`; in a shared directory pass the chosen project or `--project none`. It is idempotent per session; `T3CODE_THREAD_ID` and the Antigravity conversation id are captured from the environment, so the thread link comes for free.
4. **Find or create the task.** `T task list --project <KEY>`; when none fits, `T task add "<title>" --project <KEY>`. Check an input first with `taskoid schema task add`.
5. **Link.** `T worklog link-task <wl_…> <KEY-n>`. Linking never changes the task's status; move it yourself with `T task update <KEY-n> --status <sts_…>`.
6. **Record milestones.** `T worklog event <wl_…> pr-opened --source-event-id <unique> --data '{"url":"…"}'`. A repeated `--source-event-id` is a no-op, so retries are safe.
7. **End.** `T worklog update <wl_…> --state ended --summary "<one line>" --ended-at <iso>`.

## /summary

Add one line per WorkLog and task the session touched, using the native app's deep links:

```text
Taskoid: taskoid://worklog/<wl_…> · taskoid://task/<tsk_…>
```

The links carry ids only, never tokens. They open in the native app; they are not a CLI command.

To reopen a WorkLog's session from a terminal, use `T worklog open <wl_…>` (its T3 thread in the browser, a local resume in a trusted directory, otherwise the command to copy). Keep that separate from the `taskoid://` lines above.

## When something fails

- `T doctor [--server]` lists configuration, `.taskoid.json`, reachability, readiness, migrations, sign-in and token-expiry checks; a warning never blocks work, a failure names its fix. Token expiry reads `n/a` on Tailscale profiles, which carry no token.
- Taskoid being down never stops the session: note the WorkLog fields in the session summary and replay them with `worklog upsert` and `worklog event` when `T status` reports the server reachable again.
