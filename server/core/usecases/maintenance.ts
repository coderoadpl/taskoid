import { z } from 'zod';
import { JOB_NAMES, OAUTH_RETENTION_DAYS, TRASH_RETENTION_DAYS, dailyJob, daysBefore } from '../jobs.js';
import type { Clock, JobsPort, MaintenancePort } from '../ports.js';
import { OAUTH_GRANT_MAX_SECONDS } from './oauth-server.js';

interface MaintenanceDeps { maintenance: MaintenancePort; jobs: JobsPort; clock: Clock }

export const oauthPurgeCutoff = (nowIso: string) => {
  const expiredBefore = daysBefore(nowIso, OAUTH_RETENTION_DAYS);
  return { expiredBefore, grantsCreatedBefore: new Date(Date.parse(expiredBefore) - OAUTH_GRANT_MAX_SECONDS * 1000).toISOString() };
};

export const scheduleMaintenance = async (deps: Pick<MaintenanceDeps, 'jobs' | 'clock'>) => {
  const now = deps.clock.nowIso();
  for (const name of JOB_NAMES) await deps.jobs.schedule(dailyJob(name, now));
};

export const runJob = async (job: { name: string }, deps: MaintenanceDeps) => {
  const name = z.enum(JOB_NAMES).parse(job.name);
  const now = deps.clock.nowIso();
  await deps.jobs.schedule(dailyJob(name, now));
  if (name === 'trash.purge') await deps.maintenance.purgeTrash(daysBefore(now, TRASH_RETENTION_DAYS));
  else if (name === 'oauth.purge') await deps.maintenance.purgeExpiredOAuth(oauthPurgeCutoff(now));
  else await deps.maintenance.purgeIdempotencyRecords();
};
