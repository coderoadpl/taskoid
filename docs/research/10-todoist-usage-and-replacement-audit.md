# Research 10 — Live Todoist Usage Audit & 100% Replacement Spec (2026-12-03)

Sources: Read-only audit of the owner's live Todoist account via REST API v1 (metadata and structural counts only; no sensitive task bodies read), direct inspection of 15 `.claude/todoist.json` files, `~/fleet` hooks/skills/rulings/daily-run manifests, `~/.claude/hooks/{stop-guard,status-line-guard}.ts`, `~/repositories/todoist-sweeper`, `~/repositories/claude-archive` (`cc-retro-2026-07`, `skills-split`, `claude-md-review`, `niedokonczone-projekty`), and existing Raycast extensions (`~/repositories/raycast-*`).

## 1. Live Todoist Account Inventory (2026-12-03)

- **Totals:** `28` projects · `101` sections · `618` active tasks · `17` labels.
- **Project split:**
  - **20 AI-managed board projects** with pinned uncompletable `* 📓 Session log` tasks (`uncompletablePrefixStar = 20`):
    - 17 standard 4-section status boards (`Backlog | In progress | Blocked | Done`).
    - 3 custom-section AI boards: `👬 Together` (`Backlog | Issues (tests) | In progress | Blocked | Done`, `shared=true`), `🧨 Zamknięcie Contabo` (`To do | Blocked | Done`), `🎯 Strzelectwo` (`⛔ Zablokowane | 📥 Backlog | 📚 Baza wiedzy | 🛠 W trakcie | ✅ Zrobione`).
  - **8 personal / life projects:** 4 flat lists (`Inbox`, `🛒 Shop`, `👀🚐 Kampery do zobaczenia`, `🛍 Black Friday 2026`) and 4 topic-sectioned boards (`🏠 DOM`, `🚐 Kamper` [`shared=true`], `💡 Pomysły`, `Życie` [`shared=true`, 9 life-area sections]).
  - **Shared with partner/collaborator:** 3 projects currently have `is_shared = true` (`🚐 Kamper`, `👬 Together`, `Życie`).
- **Actual feature utilization across 618 active tasks:**
  - Descriptions: **395 (64%)**
  - Non-default priority (`p1`–`p3`): **335 (54%)**
  - Due dates: **113 (18%)** (only `3` include a time-of-day; only `2` are recurring)
  - Subtasks (`parent_id`): **59 (10%)**
  - Deadlines: **8 (1.3%)**
  - Labels: **7 (1.1%)**
  - Duration: **0 (0%)**
- **Who wrote these fields (owner clarification 2026-12-03):** the agents, not the owner. The owner rarely opens Todoist because it has no overview of projects, epics and progress. These counts size the importer and the agent-facing API; they say nothing about what the human needs. The human need is the portfolio timeline with links into agent threads (PRD §7.7, §8.9.1).

## 2. Critical Importer Findings & Gotchas (Verified on Live API v1)

1. **`note_count` is always `0` on `GET /api/v1/tasks`:** Verified on live dev projects (`🖥 Fleet` session log had `note_count: 0` while `GET /comments?task_id=...` returned **42** comments; `T3 Code (fork)` returned **17** comments; 9/10 sampled Fleet tasks and 10/10 sampled T3 Code tasks had comments). Note: this is also a latent bug in `todoist-sweeper` (`sweep.ts:118`). **Requirement:** `US-039` importer MUST fetch comments for every imported task (never skip when `note_count === 0`) and respect API v1 pagination/rate limits.
2. **Three real-world `📓 Session log` comment formats exist:**
   - **Current (Nov/Dec 2026):** `🤖 YYYY-MM-DD — summary — T3 thread: THREAD_ID — session: SESSION_ID — host: HOSTNAME — claude --resume SESSION_ID`
   - **Legacy (pre-Nov 18):** `🤖 YYYY-MM-DD — summary — id: SESSION_ID — host: HOSTNAME — claude --resume SESSION_ID`
   - **Hand-edited / condensed history:** e.g. `2026-11-29/30 · topic: summary...` (missing `🤖`) or `🤖 PROJECT HISTORY — ...` / `🤖 ARC (condensed...)` (no session ID).
   - **Requirement:** Importer parses structured fields when present and imports unstructured/condensed session-log entries as `WorkLog` notes (`kind: "imported_note"`) or preserved comments with original timestamps — zero history loss.
3. **Structured `🤖` audit comments vs discussion comments:** ~55–60% of regular task comments are bot audit entries (`🤖 Task created by Claude…`, `🤖 Moved to…`, `🤖 Completed…`, `🤖 Edited:…`, `🤖 sweep:…`); the rest are human/agent notes. Importer preserves both with timestamps and bot attribution.
4. **Dual section semantics:** Importer MUST classify sections per project:
   - Workflow-status sections (`Backlog`, `To do`, `📥 Backlog`, `In progress`, `🛠 W trakcie`, `Blocked`, `⛔ Zablokowane`, `Done`, `✅ Zrobione`) map to **Taskoid Statuses** (and `blocked = true` for Blocked).
   - Non-status grouping sections (`Issues (tests)`, `📚 Baza wiedzy`, `Zakupy domowe`, `Content i blog`, `vanlife`, `🗺️ Podróż`, etc.) stay **Taskoid Sections** with default status.
5. **Priority direction probe:** Todoist v1 docs contradict themselves on `priority` direction; live API returns `1=p4 (normal) .. 4=p1 (urgent)`. Importer maps `4→p1, 3→p2, 2→p3, 1→p4` and verifies against fixture/live probe.
6. **`.claude/todoist.json` schema drift across 20 repo files:**
   - 12 single-project mappings, 2 `sharedCwd` configs with `alternatives[]` (`~/repositories`, `~/repositories/bookkeeping`), 1 opt-out (`~/repositories/print3d`: `{"declined": true, "askedAt": "2026-11-07"}`), plus clones/worktrees sharing `projectId`.
   - `alternatives[].themes` is a plain `string` in `~/repositories/.claude/todoist.json` and a `string[]` in `~/repositories/bookkeeping/.claude/todoist.json`.
   - `projectName` and `sensitive` are omitted on some `alternatives[]` entries; `zbudujsamkampera-pl--book` includes extra `repositoryUrl` and `workspaceRoot`.
   - **Requirement:** `taskoid migrate todoist-json` normalizes both `string` and `string[]` themes, optional fields, `declined`/`askedAt`, deduplicates shared `projectId`s, and walks up to `git-common-dir` for worktrees.

## 3. Fleet AI Workflow Touchpoints to Replace

| Current Todoist Component | Scope Today | Replacement in Taskoid v0.4 |
|---|---|---|
| `todoist-sync` skill (`curl` + macOS Keychain) | **MacBook Pro only** (4 other fleet hosts have zero sync!) | `taskoid-sync` skill + MCP/CLI over **Tailscale** across all 5 fleet hosts (MacBook Pro, EliteDesk, M1, ThinkCentre, Air) |
| `~/.claude/settings.json` `UserPromptSubmit` hook | MacBook Pro only, blind to worktrees | `taskoid hook` resolving `.taskoid.json` via `git-common-dir`, zero-block |
| `~/.claude/hooks/stop-guard.ts` (`Stop` hook) | MacBook Pro only, forces extra model turn once/session | Non-blocking `taskoid hook` (≤ 1.5s, local outbox, never blocks turn) for **Claude Code, Codex, and Antigravity** |
| `T3CODE_THREAD_ID` + `Session` capture | Manual text formatting in comment | Native env capture (`T3CODE_THREAD_ID`, Claude `Session`, Antigravity `conversationId`, `hostname -s`) directly into `WorkLog` |
| `/summary` banner link | Web URL `app.todoist.com` (never opens native app) | Native deep link `taskoid://...` (opens macOS/iOS app directly) + fallback web URL |
| `todoist-sweeper` (`~/.bun/bin/sweep`) | MacBook Pro only, broken `note_count` gate | AI grooming via MCP (`find_tasks` / stale filter) + `taskoid status`/`doctor` (structured `Plans` engine deferred to v2) |
| Daily run (`🤖💫 Dzienny przebieg`) | Zero Todoist jobs (keychain trap) | Tailscale-reachable Taskoid API allows fleet hosts to report daily summaries/tasks |

## 4. Native Apple & Raycast Requirements (Owner 2026-12-03)

- **Native macOS + iOS SwiftUI first** (web UI stays frozen at M2-09 until after Todoist replacement dogfooding). Local MacBook Pro already has **Xcode 26.6 / Swift 6.3.3** (`arm64-apple-macosx26.0`).
- **Spoken / Natural Polish Quick Add:** Taskoid's `packages/domain/src/quick-add*.ts` and `/api/v1/quick-add/preview` are ALREADY merged on `main` (PR #29). Native macOS (`⌃⌥Space` MenuBarExtra), iOS Quick Capture, and Raycast reuse this parser for instant Polish natural-language dates, `#Project`, `p1`–`p4` (VoiceInk dictation-friendly), with offline raw-text queuing in GRDB outbox.
- **Raycast integration:** Owner actively builds and uses local Raycast extensions (`raycast-voiceink-notes`, `raycast-clean-folders`, `raycast-screenshot-paste`). Taskoid ships a thin Raycast extension (`packages/raycast` or companion extension) calling Taskoid REST/CLI + `taskoid://` deep links for instant Quick Add, Inbox/Overview glance, and opening tasks in the native Mac app.
- **Tailscale-first, zero-login Phase 1:** Running Taskoid in single-owner tailnet mode (`TASKOID_AUTH_MODE=tailscale-single-owner`) removes the entire M4 OAuth/PAT/OIDC login barrier from Phase 1 dogfooding while preserving per-agent actor attribution (`X-Taskoid-Actor` / `agentKind` / `host` / `session`).
- **Partner shared lists note:** 3 live Todoist projects (`🚐 Kamper`, `👬 Together`, `Życie`) have `is_shared = true`. Full import brings all 28 projects into Taskoid for testing; before fully canceling Todoist for partner life lists, lightweight 2-person sharing (or keeping those 3 on Todoist Free) is evaluated during the dogfood gate.
