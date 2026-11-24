import { sql } from 'drizzle-orm';
import { labelSchema } from '@taskoid/domain';

export const labelRecord = sql`jsonb_build_object('id',id,'tenantId',tenant_id,'workspaceId',workspace_id,'name',name,'color',color,'rank',rank,'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'updatedAt',to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'deletedAt',to_char(deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'version',version)`;
export const readLabelRow = (row: { createdAt: Date; updatedAt: Date; deletedAt: Date | null }) => labelSchema.parse({ ...row,
  createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), deletedAt: row.deletedAt?.toISOString() ?? null,
});
