import type { PlannedProvision } from './ports.js';

export interface FirstAccountRequest {
  email: string;
  name: string;
}

export interface FirstAccount {
  userId: string;
  email: string;
  tenantId: string;
  workspaceId: string;
  workspaceSlug: string;
}

export interface FirstAccountState {
  users: number;
  workspaces: number;
  provisioned: FirstAccount | null;
}

export interface FirstAccountStore {
  read(marker: string): Promise<FirstAccountState>;
  createIfEmpty(user: { id: string; email: string; name: string }, plan: PlannedProvision): Promise<void>;
}
