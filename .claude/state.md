# taskoid — run state

Repo bootstrapped 2026-11-10 from the PRD topic (claude-tmp/taskoid-prd). Service integrity class: SIL-0 while there is no hosted production (private repo coderoadpl/taskoid until the owner opens it); the hosted plan becomes a separate SIL-3 system per PRD §13.6.

## Phases (PRD §20.2)
- [ ] M0 Bootstrap from agentproofarch (US-001–005): copy `demo/` of chomamateusz/agentproofarch, rename, FOUNDATION.md, ADRs D1–D14, new ports (API 47100 → pick free random high ports, never 3000/8080/8000/5000/4200/5173/3001), `check` + `smoke` green, empty `task` resource through the `new:resource` path. Demo: `taskoid task add "Pierwsze zadanie" --json` returns `ok:true` on local Docker.
- [ ] M1 Core domain, API, CLI, migrations, backups (US-006–023)
- [ ] M2 Web shell, list, board, task detail, live updates, Overview (US-024–031, US-083)
- [ ] M3 WorkLog, hooks, `.taskoid.json`, MCP stdio + remote, Claude Code/Codex/T3, importer, attachments
- [ ] M4 Tokens, scopes, device login, Plans, guardrails, sweep, sensitive, rate limits, webhooks
- [ ] M5 TQL, saved views, table, custom fields, calendar, sprints, recurrence, templates, export
- [ ] M6 macOS app (needs a Mac: mac-pro-m1) · M7 iOS app · M8 hosted beta

## Owner decisions (PRD §23)
Unanswered as of 2026-11-10; work proceeds on the ★ recommendations. Every ★ assumption used in code is listed here with its question number when it first matters.

## Hosts
- Linux executor: elitedesk-800-g5 (HP). Known risk: silent hardware freezes 2026-10-25 and 2026-11-05; commit and push often.
- Apple builds: mac-pro-m1.
- Owner decision 2026-11-18: build and test the whole web product (M0–M5) on elitedesk-800-g5 first; the macOS and iOS apps start on mac-pro-m1 only after that.
- elitedesk-800-g5 (checked 2026-11-18): Node 24.22, pnpm 10.34, gh as chomamateusz-agent; no Docker and no passwordless sudo, so local Postgres runs rootless in user space and CI proves the Docker Compose path.
