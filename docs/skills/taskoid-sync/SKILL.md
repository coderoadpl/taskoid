---
name: taskoid-sync
description: Keep Taskoid in step with agent work on any fleet host. Load when a session starts substantive work (implementation, research, debugging, migration) in a repository whose root has a .taskoid.json, when such work ends, when a session summary is written, and when the owner names Taskoid. Records one WorkLog per agent session through the taskoid CLI (or the Taskoid MCP server once it ships), links it to the tasks it touches, and puts taskoid:// deep links into /summary.
---

# taskoid-sync

Template for the fleet skill that replaces `todoist-sync`. Copy it into the fleet skills directory and adjust the host table; the commands are the `taskoid` CLI shipped with this repository.

## Reaching the server from every host

Taskoid runs once, on one host, and every fleet host reaches it over the tailnet. In `tailscale-single-owner` mode Tailscale Serve is the login: no token, no password ([setup](../../tailscale-single-owner.md)).

| host | role | agent kinds |
| --- | --- | --- |
| workstation | owner's machine; native app, Raycast | `claude-code`, `t3-code`, `antigravity` |
| orchestrator | fleet orchestrator and model proxy | `claude-code`, `codex` |
| dev executor | main Linux dev host | `claude-code`, `codex`, `t3-code` |
| build host | iOS and macOS builds | `claude-code`, `t3-code` |
| research host | marketing and research agent | `claude-code` |

Once per host:

1. `taskoid origin use https://<serve-name>.<tailnet>.ts.net --auth-mode tailscale-single-owner` (or set `TASKOID_ORIGIN`), and set `TASKOID_WORKSPACE=<slug>` (or pass `--workspace <slug>`).
2. `taskoid doctor --server` until every check passes; each failed check prints its fix.
3. `taskoid t3 map-host <host-label> <t3-environment>` so WorkLogs of this host open their T3 Code thread.

A tagged node writes only as the agent registered for its tag; a write from an unregistered `(agent kind, host)` pair is refused.

## Session lifecycle

All commands take `--json` and print one envelope; branch on the exit code, not on text (0 ok, 2 validation, 3 unauthorized, 4 forbidden, 5 not found, 8 unavailable).

1. **Start.** `taskoid status --json` shows the repository route (`.taskoid.json`), whether the server answers and the current WorkLog. Offline is not an error: work on, record later.
2. **Open the WorkLog.** `taskoid --json worklog upsert <agent-kind> <session-id> --title "<goal>" --state active --repo-root "$(git rev-parse --show-toplevel)"`. It is idempotent per session; `T3CODE_THREAD_ID` and the Antigravity conversation id are captured from the environment, so the thread link comes for free. A shared directory (`mode: "shared"`) never picks a project: pass `--project <KEY>` or leave the WorkLog unrouted.
3. **Find or create the task.** `taskoid --json task list --project <KEY>`; when none fits, `taskoid --json task add "<title>" --project <KEY>`. Check an input first with `taskoid schema task.add`.
4. **Link.** `taskoid worklog link-task <wl_…> <KEY-n>`. Linking never changes the task's status; move it yourself with `taskoid task update <KEY-n> --status <sts_…>`.
5. **Record milestones.** `taskoid worklog event <wl_…> pr-opened --source-event-id <unique> --data '{"url":"…"}'`. A repeated `--source-event-id` is a no-op, so retries are safe.
6. **End.** `taskoid worklog update <wl_…> --state ended --summary "<one line>" --ended-at <iso>`.

## /summary

Add one line per WorkLog and task the session touched, using the native app's deep links:

```text
Taskoid: taskoid://worklog/<wl_…> · taskoid://task/<tsk_…>
```

The links carry ids only, never tokens. `taskoid worklog open <wl_…>` opens the same WorkLog from a terminal.

## When something fails

- `taskoid doctor [--server] --json` lists configuration, `.taskoid.json`, reachability, readiness, sign-in and token-expiry checks; a warning never blocks work, a failure names its fix.
- Taskoid being down never stops the session: note the WorkLog fields in the session summary and replay them with `worklog upsert` and `worklog event` when `taskoid status` reports the server reachable again.

## MCP

The specified MCP server (remote `/mcp`, local `taskoid mcp`) carries the same operations. Until it ships, the CLI above is the only interface; `/llms.txt` on the server lists what is live.
