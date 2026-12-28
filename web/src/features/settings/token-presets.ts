import { ACTOR_AGENT_KINDS, API_TOKEN_SCOPES, type ApiTokenScope } from '@taskoid/domain';

export const TOKEN_PRESETS = ['read', 'write', 'full'] as const;
export type TokenPreset = (typeof TOKEN_PRESETS)[number];

const READ_SCOPES = API_TOKEN_SCOPES.filter((scope) => scope.endsWith(':read') && scope !== 'sensitive:read');

const WRITE_EXTRA: readonly ApiTokenScope[] = [
  'projects:create', 'projects:update',
  'tasks:create', 'tasks:update', 'tasks:complete',
  'comments:create', 'comments:update',
  'attachments:write', 'labels:write', 'epics:write', 'worklogs:write', 'proposals:create',
];

export const TOKEN_PRESET_SCOPES: Record<TokenPreset, readonly ApiTokenScope[]> = {
  read: READ_SCOPES,
  write: [...READ_SCOPES, ...WRITE_EXTRA],
  full: API_TOKEN_SCOPES,
};

type AgentKind = (typeof ACTOR_AGENT_KINDS)[number];

export const agentKindOf = (value: string): AgentKind | null => ACTOR_AGENT_KINDS.find((kind) => kind === value) ?? null;

export const TOKEN_EXPIRY_DAYS = [30, 90, 365] as const;

export const presetOf = (scopes: readonly string[]): TokenPreset | null => {
  const granted = new Set(scopes);
  return TOKEN_PRESETS.find((preset) => {
    const wanted = TOKEN_PRESET_SCOPES[preset];
    return wanted.length === granted.size && wanted.every((scope) => granted.has(scope));
  }) ?? null;
};
