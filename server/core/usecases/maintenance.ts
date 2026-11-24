import { z } from 'zod';
import { JOB_NAMES, TRASH_RETENTION_DAYS, dailyJob, daysBefore } from '../jobs.js';
import type { Clock, JobsPort, MaintenancePort } from '../ports.js';

interface MaintenanceDeps { maintenance: MaintenancePort; jobs: JobsPort; clock: Clock }

export const scheduleMaintenance = async (deps: Pick<MaintenanceDeps, 'jobs' | 'clock'>) => {
  const now = deps.clock.nowIso();
  for (const name of JOB_NAMES) await deps.jobs.schedule(dailyJob(name, now));
};

export const runJob = async (job: { name: string }, deps: MaintenanceDeps) => {
  const name = z.enum(JOB_NAMES).parse(job.name);
  const now = deps.clock.nowIso();
  await deps.jobs.schedule(dailyJob(name, now));
  if (name === 'trash.purge') await deps.maintenance.purgeTrash(daysBefore(now, TRASH_RETENTION_DAYS));
  else await deps.maintenance.purgeIdempotencyRecords();
};
