import type { Actor, Identity } from '@taskoid/domain';

type AgentKind = Exclude<NonNullable<Actor['agentKind']>, 'other'>;

export interface TailscaleOwnerReader {
  findOwner(workspaceId: string, userId: string, host: string): Promise<(Identity & { actor: Actor; tenantId: string }) | null>;
  findAgent(tenantId: string, kind: AgentKind, host: string): Promise<Actor | null>;
}
