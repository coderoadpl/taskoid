# Taskoid

An open-source, agent-native task manager: AI coding agents (Claude Code, T3 Code, Codex) create and drive tasks through API, CLI, MCP and hooks; one human gets a cross-project overview, Kanban, sprints, table and calendar on web, macOS and iOS. Self-hosted first (Docker Compose, bring your own Postgres and S3-compatible storage), with a paid hosted plan.

Status: M0 (bootstrap). The product requirements document is the contract: [docs/PRD.md](docs/PRD.md) (v0.2, 2026-11-09). Research inputs live in [docs/research/](docs/research/); the drafting brief in [docs/BRIEF.md](docs/BRIEF.md).

Built on [agentproofarch](https://github.com/chomamateusz/agentproofarch): the fork, its upstream commit and the foundation-owned paths are recorded in [FOUNDATION.md](FOUNDATION.md). Quickstart, gates and the dev stack: [docs/development.md](docs/development.md). Agent rules: [CLAUDE.md](CLAUDE.md). Delivery plan and agent operating rules: PRD section 20.

## License

Taskoid is split by package (PRD §11.1, §13.1); each directory below carries its own `LICENSE`.

| Path | License |
|---|---|
| `packages/` (`domain`, `contract`, `client`, `auth-client`, `cli`) | Apache-2.0 |
| `server/`, `web/`, `ops/` and every other path without its own `LICENSE` | AGPL-3.0-only ([LICENSE](LICENSE)) |
| `docs/` | CC-BY-4.0 ([docs/LICENSE](docs/LICENSE)); the upstream copies in `docs/foundation/` keep the foundation's MIT license ([docs/foundation/LICENSE](docs/foundation/LICENSE)) |
