# Taskoid

A source-available, native-first, AI-first task cockpit for solo developers: AI coding agents (Claude Code, T3 Code, Codex, Antigravity) create, query and drive tasks across the whole fleet through API, CLI, MCP and hooks; one human gets a Todoist-fast native macOS & iOS SwiftUI app (with spoken Polish Quick Add, Raycast extension, Home/Lock Screen widgets, local reminders, and cross-project Overview of Projects, Epics and WorkLogs). Tailscale self-hosted first (zero-login Phase 1 for 100% Todoist replacement); OAuth 2.1 sign-in (PKCE and device flow), scoped personal access tokens and the MCP server (remote Streamable HTTP at `/mcp` and local stdio through `taskoid mcp`) already ship, with web polish and a paid hosted plan after personal dogfooding. Agents start at `/llms.txt` on any instance.

Status: M2 PRs 1–9 merged (`ed17df0`); pivoting to Native-First + Tailscale Todoist Replacement. The product requirements document is the contract: [docs/PRD.md](docs/PRD.md) (v0.4, 2026-12-03). Research inputs live in [docs/research/](docs/research/) (including the 2026-12-03 live Todoist replacement audit [10-todoist-usage-and-replacement-audit.md](docs/research/10-todoist-usage-and-replacement-audit.md)); the drafting brief in [docs/BRIEF.md](docs/BRIEF.md); design specs in [docs/design/ui-direction.md](docs/design/ui-direction.md) and [docs/design/fleet-board.md](docs/design/fleet-board.md).

Built on [agentproofarch](https://github.com/chomamateusz/agentproofarch): the fork, its upstream commit and the foundation-owned paths are recorded in [FOUNDATION.md](FOUNDATION.md). Quickstart, gates and the dev stack: [docs/development.md](docs/development.md). Agent rules: [CLAUDE.md](CLAUDE.md). Delivery plan and agent operating rules: PRD section 20.

## License

Taskoid is split by package (PRD §11.1, §13.1; [ADR-0021](docs/decisions/0021-fsl-1-1-alv2-license.md)).

| Path | License |
|---|---|
| `packages/` (`domain`, `contract`, `client`, `auth-client`, `cli`, `mcp`) | Apache-2.0 |
| `raycast/` | Apache-2.0 ([raycast/LICENSE](raycast/LICENSE)) |
| `apple/` | Apache-2.0 ([apple/LICENSE](apple/LICENSE)) |
| `server/`, `web/`, `ops/` and paths without a more specific license | FSL-1.1-ALv2 ([LICENSE](LICENSE)) |
| `docs/` | CC-BY-4.0 ([docs/LICENSE](docs/LICENSE)); the upstream copies in `docs/foundation/` keep the foundation's MIT license ([docs/foundation/LICENSE](docs/foundation/LICENSE)) |

FSL permits internal self-hosting and restricts competing use as defined in the
license. Apache 2.0 becomes available as an additional license for each FSL-covered
version two years after it is made available.
