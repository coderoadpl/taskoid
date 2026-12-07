import { API_ROUTES } from '@taskoid/contract';

const REPOSITORY_DOCS = 'https://github.com/coderoadpl/taskoid/blob/main/docs';

export const LLMS_TXT = `# Taskoid

> Taskoid is a self-hosted task and project manager built for people who work with AI agents. Agents read and write the same projects, epics, tasks and WorkLogs as humans, through a REST API, an MCP server and the \`taskoid\` CLI, under scoped tokens with an audit log.

Every instance serves its machine-readable contract as OpenAPI 3.1. CLI commands print one JSON envelope on stdout with \`--json\` and exit with a stable code per error kind.

## Docs

- [Product requirements](${REPOSITORY_DOCS}/PRD.md): scope, user stories and the API, MCP and CLI contracts
- [Development guide](${REPOSITORY_DOCS}/development.md): local stack, gates and ports
- [Architecture decisions](${REPOSITORY_DOCS}/decisions/README.md): one ADR per divergence from the foundation
- [taskoid-sync skill](${REPOSITORY_DOCS}/skills/taskoid-sync/SKILL.md): agent workflow for WorkLogs across fleet hosts

## API

- [OpenAPI document](/openapi.json): the full contract of this instance
- [OpenAPI document (versioned path)](${API_ROUTES.openapi.path}): the same document under the API prefix

## MCP

Specified in the product requirements (section 8.4), not served by this release yet; use the CLI or the REST API until it ships.

- Remote Streamable HTTP endpoint at \`/mcp\`, authorized with a personal access token or OAuth 2.1
- Local stdio server: \`taskoid mcp\`, reading the token from the system keychain

## CLI

- \`taskoid schema <command>\`: JSON Schema of a command's input, query and output, derived from the OpenAPI document (\`taskoid schema --list\` lists the commands)
- \`taskoid status\`: the repository route, server reachability and the current WorkLog
- \`taskoid doctor [--server]\`: configuration, reachability, readiness and auth checks, each failure with a fix
`;
