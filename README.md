# Taskoid

An open-source, AI-first task cockpit for solo developers: AI coding agents (Claude Code, T3 Code, Codex) create, query and drive tasks through API, CLI, MCP and hooks; one human gets a clean cross-project Overview of Projects, Epics, Kanban and WorkLogs on web (PWA) and a native iOS app with Home/Lock Screen widgets. Self-hosted first (Docker Compose, bring your own Postgres), with a paid hosted plan after personal dogfooding.

Status: M2 in progress (M0, M1 and M2 PRs 1–9 merged). The product requirements document is the contract: [docs/PRD.md](docs/PRD.md) (v0.3, 2026-12-03 — AI-First + Human Overview + iOS). Research inputs live in [docs/research/](docs/research/); the drafting brief in [docs/BRIEF.md](docs/BRIEF.md).

Built on [agentproofarch](https://github.com/chomamateusz/agentproofarch): the fork, its upstream commit and the foundation-owned paths are recorded in [FOUNDATION.md](FOUNDATION.md). Quickstart, gates and the dev stack: [docs/development.md](docs/development.md). Agent rules: [CLAUDE.md](CLAUDE.md). Delivery plan and agent operating rules: PRD section 20.

## License

Taskoid is split by package (PRD §11.1, §13.1); each directory below carries its own `LICENSE`.

| Path | License |
|---|---|
| `packages/` (`domain`, `contract`, `client`, `auth-client`, `cli`) | Apache-2.0 |
| `server/`, `web/`, `ops/` and every other path without its own `LICENSE` | AGPL-3.0-only ([LICENSE](LICENSE)) |
| `docs/` | CC-BY-4.0 ([docs/LICENSE](docs/LICENSE)); the upstream copies in `docs/foundation/` keep the foundation's MIT license ([docs/foundation/LICENSE](docs/foundation/LICENSE)) |
