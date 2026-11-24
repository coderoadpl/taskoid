import { z } from 'zod';
import type { Actor } from './workspace.js';

export const staffRoleSchema = z.enum(['owner', 'admin']);

export type StaffRole = z.infer<typeof staffRoleSchema>;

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
}
