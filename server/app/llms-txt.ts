import { API_ROUTES } from '@taskoid/contract';

export const ROOT_OPENAPI_PATH = '/openapi.json';
export const LLMS_TXT_PATH = '/llms.txt';
export const DISCOVERY_PATHS: ReadonlySet<string> = new Set([API_ROUTES.openapi.path, ROOT_OPENAPI_PATH, LLMS_TXT_PATH]);

export const LLMS_TXT = `# Taskoid

> Taskoid is a self-hosted task and project manager built for people who work with AI agents. Agents read and write the same projects, epics, tasks and WorkLogs as humans, through the REST API and the \`taskoid\` CLI, and every write lands in the audit log.

Every instance serves its machine-readable contract as OpenAPI 3.1. CLI commands print one JSON envelope on stdout with \`--json\` and exit with a stable code per error kind. The CLI signs in with \`taskoid login\` (a session token) or, on a Tailscale single-owner instance, with no login at all.

## API

- [OpenAPI document](${ROOT_OPENAPI_PATH}): the full contract of this instance
- [OpenAPI document (versioned path)](${API_ROUTES.openapi.path}): the same document under the API prefix
- [This file](${LLMS_TXT_PATH}): the agent entry point of this instance

## CLI

- \`taskoid schema <command>\`: JSON Schema of a command's input, query and output, derived from the OpenAPI document (\`taskoid schema --list\` lists the commands)
- \`taskoid status\`: the repository route, server reachability and readiness, the current WorkLog and its last sync
- \`taskoid doctor [--server]\`: configuration, reachability, readiness, migrations and auth checks, each failure with a fix

## Planned

Not served by this release; use the CLI or the REST API.

- An MCP server (remote Streamable HTTP and local stdio)
- Personal access tokens with scopes and an expiry
`;
