import { z } from 'zod';
import type { Actor } from './workspace.js';

export const staffRoleSchema = z.enum(['owner', 'admin']);

export type StaffRole = z.infer<typeof staffRoleSchema>;

export type ProjectAccess = { mode: 'listed'; projectIds: readonly string[] } | { mode: 'all_including_future' };
export const allowsProject = (access: ProjectAccess | undefined, projectId: string) =>
  access === undefined || access.mode === 'all_including_future' || access.projectIds.includes(projectId);

export interface Identity {
  actor?: Actor | null;
  userId: string;
  email: string;
  name: string;
  /** Provider-owned verification state; the one capability input that is not a role. */
  emailVerified: boolean;
  tenantId: string | null;
  tenantSlug: string | null;
  tenantName: string | null;
  staffRole: StaffRole | null;
  memberId: string | null;
  projectAccess?: ProjectAccess;
  scopes?: readonly string[];
  apiTokenId?: string;
  authenticatedAt?: string;
}
