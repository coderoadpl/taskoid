import { API_ROUTES } from '@taskoid/contract';

import { MCP_PATH } from './mcp-path.js';
import { AS_METADATA_PATH, RESOURCE_METADATA_PATH } from './oauth-paths.js';

export const ROOT_OPENAPI_PATH = '/openapi.json';
export const LLMS_TXT_PATH = '/llms.txt';
export const DISCOVERY_PATHS: ReadonlySet<string> = new Set([API_ROUTES.openapi.path, ROOT_OPENAPI_PATH, LLMS_TXT_PATH]);

export const LLMS_TXT = `# Taskoid

> Taskoid is a self-hosted task and project manager built for people who work with AI agents. Agents read and write the same projects, epics, tasks and WorkLogs as humans, through the REST API, the MCP server and the \`taskoid\` CLI, and every write lands in the audit log.

Every instance serves its machine-readable contract as OpenAPI 3.1. CLI commands print one JSON envelope on stdout with \`--json\` and exit with a stable code per error kind.

## API

- [OpenAPI document](${ROOT_OPENAPI_PATH}): the full contract of this instance
- [OpenAPI document (versioned path)](${API_ROUTES.openapi.path}): the same document under the API prefix
- [This file](${LLMS_TXT_PATH}): the agent entry point of this instance

## MCP

- \`POST ${MCP_PATH}\`: the remote MCP server over Streamable HTTP; it accepts a signed-in session, a personal access token or an OAuth access token issued for the MCP server
- \`taskoid mcp\`: the same tools over stdio for a local agent, signed in as the CLI's active profile

## Authentication

- \`taskoid login\`: browser sign-in with OAuth 2.1 and PKCE when this instance runs its OAuth server, otherwise with \`--email\` and \`--password\`; \`taskoid login --device\` approves the sign-in on another device by entering a short code (RFC 8628)
- \`taskoid token create --name <name> --scope <scope...>\`: a personal access token with scopes, optional project access (\`--project\`) and an expiry (\`--expires-in-days\`), when this instance enables API tokens; \`--self-issue\` mints it from a one-shot OAuth sign-in with the \`pat:issue\` scope instead of a stored session
- \`taskoid login --token\`: sign in with an API token piped on stdin (\`--token-file <path>\` and \`--token-env <name>\` read it from a file or an environment variable)
- OAuth discovery, when this instance runs its OAuth server: \`${AS_METADATA_PATH}\` (authorization server), \`${RESOURCE_METADATA_PATH}\` (the REST API) and \`${RESOURCE_METADATA_PATH}${MCP_PATH}\` (the MCP server); a 401 names the resource metadata in its \`WWW-Authenticate\` header
- On a Tailscale single-owner instance, Tailscale Serve is the sign-in: no login and no token

## CLI

- \`taskoid schema <command>\`: JSON Schema of a command's input, query and output, derived from the OpenAPI document (\`taskoid schema --list\` lists the commands)
- \`taskoid status\`: the repository route, server reachability and readiness, the current WorkLog and its last sync
- \`taskoid doctor [--server]\`: configuration, reachability, readiness, migrations and auth checks, each failure with a fix
`;
