export const JOB_NAMES = ['trash.purge', 'idempotency.purge'] as const;
export type JobName = (typeof JOB_NAMES)[number];
type JobPayload = Record<string, string | number | boolean | null>;
export interface JobRequest {
  name: JobName;
  tenantId: string | null;
  payload: JobPayload;
  runAt?: string;
  dedupeKey?: string;
  maxAttempts?: number;
}

export interface JobLease {
  id: string;
  attempts: number;
}

export const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;

export const daysBefore = (iso: string, days: number) => new Date(Date.parse(iso) - days * DAY_MS).toISOString();

export const dailyJob = (name: JobName, afterIso: string): JobRequest & { runAt: string } => {
  const run = new Date(Date.parse(afterIso) + DAY_MS);
  run.setUTCHours(0, 5, 0, 0);
  return { name, tenantId: null, payload: {}, runAt: run.toISOString(), dedupeKey: `${name}:${run.toISOString().slice(0, 10)}` };
};

export const trashPurgeJob = (deletedAt: string) => dailyJob('trash.purge', new Date(Date.parse(deletedAt) + TRASH_RETENTION_DAYS * DAY_MS).toISOString());
