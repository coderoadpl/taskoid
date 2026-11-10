# Owner pain points with Todoist (mined from local transcripts, skills, archive; 2026-11-09)

Source: Explore subagent sweep over ~/.claude--personal/projects transcripts, claude-archive, 17 `.claude/todoist.json` files, skill `todoist-sync`, hooks. Transcript ids are session ids under ~/.claude--personal/projects/. Quotes are the owner's, in Polish, verbatim.

## A. Pain points

### API / auth
1. Hosted MCP OAuth token expired within hours, blocking a running workflow; owner had to re-authenticate by hand. (d45c0452, 2026-07-11: "Jakim cudem token wygasł po kilku godzinach? … To ma działać automatycznie… Strasznie mi się to nie podoba."; 2026-07-12: "Todoist zwrócił błąd: token wygasł… a mialo juz dzialac zawsze :/")
2. MCP server repeatedly dead/disconnected; removed entirely 2026-09-01. (SKILL.md: "removed as faulty (repeated cold-start and connection failures)… Never re-add"; CONNECTION_CLOSED 8714e4bc; "MCP nie wstał po restarcie" 019e6c3a; "integracja z MCP prawie nie istniała i była wadliwa")
3. REST path awkward for agents: raw curl + keychain token needs an unsandboxed Bash call; old v2 endpoints return 410 (hit again 2026-11-07, 03c39fd6); one permanent full-access token, no scoping.
4. Moving a task between sections non-obvious: POST /tasks/<id> with section_id → 400, must use /move. (fe51d2c4, 2026-09-08)
5. Unreadable create responses forced duplicate checks. (5c9d91ef, 2026-09-05)
6. Rate limits: no incident found; sweeper spec only designs defensively (stop on 429, request budget 400 calls).

### Agent ergonomics
7. Stop-hook nagging: forced sync turn at end of each turn, message injected 294 times in the corpus (cc-retro 2026-07); "Stop hook error" visible 2026-07-19; narrowed by ruling 2026-09-22 (only Workflow or ≥3 edits).
8. Owner cannot trust the sync; keeps asking whether Todoist is up to date. ("stan w Todoist jest aktualny, zgadza się?" 2026-07-12; "Czy mamy wszystko zapisane w Todoist?" 2026-07-26; "czy mamy wszystkie info o tej sesji artefakty session id itp w todoist? chciałbym zamknąć tę kartę w cmux" 2026-09-07; "moze brak syncu z Todoist?" 2026-08-01; "w podsumowaniu nie wrzucasz taska do Todoist" 2026-07-21)
9. Hook fired in the wrong directory (cwd vs project root), offered to map an already-mapped repo. (d45c0452)
10. Wrong project routing in a shared cwd: "totalnie idiotyczny projekt. Skąd ci się wzięło, że to powinno pójść do Apps Restorming?" (c01f7d2f, 2026-07-21). Mapping is a hand-maintained todoist.json with a `themes` guess.
11. Stale-task rot: agents create many tasks, nobody grooms them. ("Todoist: 85 → 33 tasków" 2026-09-08; triage of ~242 tasks with 15 agents 2026-07-11; result: `sweep` CLI with dry-run plan + approval.)

### Data model gaps
12. Sections used as statuses (Backlog / In progress / Blocked / Done); "Done" = move + close = two calls. Board vs list view is a per-user display setting that the API cannot set. ("w tutaj dojście żaden projekt nie jest boardem… Każdy z nich jest listą")
13. Comments as the session log: a pinned uncompletable "📓 Session log" task; convention, not a feature.
14. Ownership/audit hand-rolled: every bot action leaves a "🤖 …" comment with session id + host.
15. No file/directory attachments by agent. ("Jesteśmy w stanie w Todoist zapisać katalog jako załącznik do taska" 2026-08-12)
16. Custom fields: no evidence found (no custom fields exist in Todoist).

### Human overview / UI
17. Links do not open in the native app. (28ebd9ba, 2026-09-09)
18. Overview is the goal; Todoist is not AI-native. ("Chciałem mieć po prostu taki overview Kanban board, żeby śledzić postępy wszystkich projektów"; "to nie jest AI Native")
19. Tasks cannot link back to the work: "chcialbym miec pewnosc ze linka (w sensie ID) tej konwersacji mam w todoist" (2026-07-21). Hence mandatory session id + host in log entries.

### Sync / reliability
20. Worry about editing in Todoist while agents sync ("czy wtedy sie pojebie synchronizacja?") — question, not incident.
21. App outages mentioned 2026-07-11 and 2026-09-08 without evidenced cause.

### Pricing / lock-in / privacy
22. Paid-seat model: Todoist Pro ~15–24 zł per user per month; sharing with partner doubles it; free tier caps projects; "Za listę zakupów nie jestem w stanie zapłacić tych 20 zł"; "Na pewno na 100% nie mam zamiaru płacić żadnych pieniędzy za takie proste narzędzie".
23. Third-party SaaS, no E2E encryption → `sensitive` flag, generic-only text for finance repos; "odrobinę boję się o wycieczkę danych."

## B. What worked and must be preserved
- Excellent desktop + mobile apps and widgets ("Todoist ma świetną aplikację desktopową, świetną aplikację mobilną"; about Plane: "nie ma w appce opcji widgetow - to dupa").
- Shared life projects with partner (DOM, Kamper, shop); shopping list is the valued shared use.
- Dated tasks as reminders and as "resume this conversation" prompts ("ustawić to na jutro np na 10 rano").
- Stable ids across renames; cursor pagination.
- The 🤖 audit-comment pattern and the board model with statuses ("wszystkie sesje oraz wszystkie taski… mają mieć statusy").
- "Show completed" on boards.
- Dry-run plan → owner approval → apply cleanup (sweeper).

## C. How the owner uses Todoist today
- Per-repo `.claude/todoist.json`: projectId, projectName, sessionLogTaskId, sections {backlog,inProgress,blocked,done}, sensitive; optional displayName, sharedCwd + alternatives[{themes}], defaultLabels; `{"declined": true, "askedAt"}` for opt-out.
- 17 mapped dev projects (ai-video-cataloger, bookkeeping (sensitive), coderoad-pro, courses, docu-signer, fleet, kursy, t3code, versionpad, zamieszkajwkamperze-pl (+ig-archiwum), zbudujsamkampera-pl--book, togethercommunity-app, shared-cwd ~/repositories with alternatives: Apps brainstorming, Together, Strzelectwo, agentproofarch). Worktree repos copy the parent's ids.
- Life projects: Inbox, 🚐 Kamper (sections), 🏠 DOM, 🛒 shop (flat), 💡 Pomysły (sections), 🗂 Life admin; five shared with partner.
- Labels essentially unused.
- Session-log format: `YYYY-MM-DD — 1-3 sentences — id: SESSION_ID — host: HOSTNAME — claude --resume SESSION_ID`, one comment per session.
- Audit comments on create/move/complete/edit, all prefixed 🤖.
- Hooks: UserPromptSubmit nudge once per session; Stop hook blocks turn-end once when substantive; `/summary` ends with the Todoist link + session id.
- Hard rules: agents never create/archive/delete projects; sensitive projects generic text only; Todoist unreachable → do the work, report skipped sync; one write batch per turn-end.
- Project names come from the owner's workspace names, never folder names.

## D. Owner statements about the replacement
- 2026-11-09 (this request): AI-native Todoist clone; agents create tasks; very pretty human overview; native for Claude Code, T3 Code and Codex; API with scoped tokens mandatory; Kanban, Scrum, various boards, maximum multifunctionality; open source, bring your own database/file storage, self-hosted, paid hosted plan; native Mac, iOS and web with a shared core; agentproofarch approach; solo projects for now.
- 2026-07-11: "Chciałbym, żeby to Claude przez API bądź serwer MCP w łatwy sposób zarządzał zadaniami, tak jak mogę to robić na przykład w Jirze, ale Jira jest overkillem dla jednej osoby."; "najbardziej zależy mi na overview… na wizualizacji całych projektów i planowaniu ich… zapisywaniu wszystkich — bezwzględnie wszystkich — konwersacji."; each project has its own description with all sessions in order with IDs and the machine holding the conversation; cloud-only data is a worry for finance content.
- 2026-08-16: wants comments on tasks as a first-class feature.
