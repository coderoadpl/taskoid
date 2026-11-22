# taskoid — run state

Repo bootstrapped 2026-11-10 from the PRD topic (claude-tmp/taskoid-prd). Service integrity class: SIL-0 while there is no hosted production (private repo coderoadpl/taskoid until the owner opens it); the hosted plan becomes a separate SIL-3 system per PRD §13.6.

## Phases (PRD §20.2)
- [ ] M0 Bootstrap from agentproofarch (US-001–005): copy `demo/` of chomamateusz/agentproofarch, rename, FOUNDATION.md, ADRs D1–D14, new ports (API 47100 → pick free random high ports, never 3000/8080/8000/5000/4200/5173/3001), `check` + `smoke` green, empty `task` resource through the `new:resource` path. Demo: `taskoid task add "Pierwsze zadanie" --json` returns `ok:true` on local Docker.
  - M0 progress (2026-11-18, thread on elitedesk-800-g5, session 5ed78474-fda7-4106-a596-6c67dbca9e9f): worktree `~/repositories/taskoid--wt-m0`, branch `feat/m0-bootstrap`; foundation fork from chomamateusz/agentproofarch at `19d31b1`. Workflow run `wf_46d11f3e-698` (U1 fork+rename+ports+native db:up → U2 workspace split → U3 ADRs → U4 task resource + demo → U5 CI). Resume with `resumeFromRunId`.
  - Dev ports (Taskoid, chosen 2026-11-18, checked free): API 46317, internal domain-check 46318, Vite web 46381, Postgres 46354, Mailpit SMTP 46325, Mailpit HTTP 46380, e2e harness 46390 (moved from 47990 on 2026-11-22). The foundation's 47100/47101/47180/47542/47925/47980/47990 are replaced everywhere.
  - Deviation from PRD §20.2 "local Docker": on elitedesk-800-g5 `db:up` runs a native rootless Postgres 16 (`@embedded-postgres/linux-x64@16.15.0-beta.19`, data `~/.local/share/taskoid-pg`, superuser taskoid/taskoid, scram-sha-256, port 46354) and a native Mailpit v1.21.8 (`~/.local/share/taskoid-mailpit/bin/mailpit`); the Docker Compose path is kept and proven by CI (`docker-smoke`).
  - M0 done locally (2026-11-19): fork (US-001), workspace split `packages/{domain,contract,client,auth-client,cli}` Apache + `server/`, `web/`, `ops/` AGPL (US-002), ports + native `db:up`/`db:down` (US-003), ADRs `docs/decisions/0001–0014` gated by `scripts/adr-lint.ts` (US-004), `task` resource via `new:resource` (migration 0009), CI `ci.yml` (check, smoke, e2e) + `selfhost.yml` (docker-smoke) (US-005), staged at `.github/workflows-staged/` (the agent token cannot write `.github/workflows/`; active once the owner moves them there). Locally green: check, test:integration, smoke, e2e (after U1). Not runnable here: quickstart:probe and docker-smoke (no Docker) — CI proves them. Demo `taskoid task add "Pierwsze zadanie" --json` → ok:true on the native dev stack.
  - Open for M0 exit: CI green on the PR; owner ruleset with required checks check, smoke, e2e, docker-smoke (a private repo on free GitHub may not enforce rulesets); PR review (Opus + gpt-6.1-sol).
  - Deferred with reasons in FOUNDATION.md: visual/visual-report jobs + `config-regression/visual-approval.test.ts` (baselines still show the old brand; re-render via CI), ai-review, approve-visuals, visual-baselines, dr-acceptance (M1), codeql, scorecard, docs-*, lhci, post-deploy-smoke, tag-release; `packages/mcp` and `packages/fixtures` (no code until M1/M3); compose files into `ops/`.
  - Found for M1: PRD §8.1 rule 6 (ETag/If-Match) contradicts the foundation's "no ETag on the JSON API" and has no D-number — needs ADR-0015 before US-017. Upstream drizzle-kit 1.0.0-rc.4 did not work with drizzle-orm 0.45.2; pinned drizzle-kit 0.31.8. The `taskoid` bin loads tsx at runtime (dev only until the M1 single-file binary). PRD US-003/§20.2 text still names the old ports and Docker (owner text, not edited).
- [ ] M1 Core domain, API, CLI, migrations, backups (US-006–023)
- [ ] M2 Web shell, list, board, task detail, live updates, Overview (US-024–031, US-083)
- [ ] M3 WorkLog, hooks, `.taskoid.json`, MCP stdio + remote, Claude Code/Codex/T3, importer, attachments
- [ ] M4 Tokens, scopes, device login, Plans, guardrails, sweep, sensitive, rate limits, webhooks
- [ ] M5 TQL, saved views, table, custom fields, calendar, sprints, recurrence, templates, export
- [ ] M6 macOS app (needs a Mac: mac-pro-m1) · M7 iOS app · M8 hosted beta

## Owner decisions (PRD §23)
Unanswered as of 2026-11-10; work proceeds on the ★ recommendations. Every ★ assumption used in code is listed here with its question number when it first matters.
- Q1 ★A: no product domain owned yet, so demo/test addresses use the reserved `.test` TLD (demo@taskoid.test) and docs links point at github.com/coderoadpl/taskoid (M0 rename).
- Q3 ★A (Fly FRA + Neon + R2): ADR-0002, ADR-0011, ADR-0012.
- Q4 ★A (one TS core, generated Swift client): ADR-0001, ADR-0003.
- Q6 ★A (AGPL-3.0-only server + web, Apache-2.0 packages, docs CC-BY-4.0): M0 US-002 license-split workspace, license-check gate, ADR-0010.
- Q12 ★A (agent destructive ops via Plan): ADR-0004, ADR-0005, ADR-0013.
- Q15 ★A (DCO, no CLA): ADR-0010.
- Q16 ★B (PAT default 90 days, self-host operator may raise to 365): ADR-0004, ADR-0014.

## Hosts
- Linux executor: elitedesk-800-g5 (HP). Known risk: silent hardware freezes 2026-10-25 and 2026-11-05; commit and push often.
- Apple builds: mac-pro-m1.
- Owner decision 2026-11-18: build and test the whole web product (M0–M5) on elitedesk-800-g5 first; the macOS and iOS apps start on mac-pro-m1 only after that.
- elitedesk-800-g5 (checked 2026-11-18): Node 24.22, pnpm 10.34, gh as chomamateusz-agent; no Docker and no passwordless sudo, so local Postgres runs rootless in user space and CI proves the Docker Compose path.
