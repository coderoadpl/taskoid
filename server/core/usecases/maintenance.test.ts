import { describe, expect, it, vi } from 'vitest';
import { dailyJob, trashPurgeJob, type JobRequest } from '../jobs.js';
import { oauthPurgeCutoff, runJob, scheduleMaintenance } from './maintenance.js';

const setup = () => {
  const maintenance = { purgeTrash: vi.fn(async () => ({ tasks: 1, projects: 0, labels: 0, epics: 0, comments: 0 })), purgeIdempotencyRecords: vi.fn(async () => {}),
    purgeExpiredOAuth: vi.fn(async () => ({ grants: 0, secrets: 0 })) };
  const jobs = { enqueue: vi.fn<(job: JobRequest) => Promise<void>>(async () => {}), schedule: vi.fn<(job: JobRequest & { runAt: string }) => Promise<void>>(async () => {}) };
  const clock = { nowIso: () => '2026-11-24T12:00:00.000Z' };
  return { maintenance, jobs, clock };
};

describe('maintenance jobs', () => {
  it('runs daily jobs five minutes after the next UTC midnight with a per-day dedupe key', () => {
    expect(dailyJob('trash.purge', '2026-11-24T23:59:59.000Z')).toEqual({ name: 'trash.purge', tenantId: null, payload: {}, runAt: '2026-11-25T00:05:00.000Z', dedupeKey: 'trash.purge:2026-11-25' });
    expect(trashPurgeJob('2026-11-24T12:00:00.000Z')).toMatchObject({ runAt: '2026-12-25T00:05:00.000Z', dedupeKey: 'trash.purge:2026-12-25' });
  });

  it('purges trash older than 30 days and schedules the next run', async () => {
    const deps = setup();
    await runJob({ name: 'trash.purge' }, deps);
    expect(deps.maintenance.purgeTrash).toHaveBeenCalledWith('2026-10-25T12:00:00.000Z');
    expect(deps.jobs.schedule).toHaveBeenCalledWith(expect.objectContaining({ name: 'trash.purge', dedupeKey: 'trash.purge:2026-11-25' }));
  });

  it('queues the next run before the handler so a job that dies still keeps the daily chain', async () => {
    const deps = setup();
    deps.maintenance.purgeTrash.mockRejectedValue(new Error('purge failed'));
    await expect(runJob({ name: 'trash.purge' }, deps)).rejects.toThrow('purge failed');
    expect(deps.jobs.schedule).toHaveBeenCalledWith(expect.objectContaining({ name: 'trash.purge', dedupeKey: 'trash.purge:2026-11-25' }));
  });

  it('purges idempotency receipts, rejects unknown jobs and schedules every maintenance job', async () => {
    const deps = setup();
    await runJob({ name: 'idempotency.purge' }, deps);
    expect(deps.maintenance.purgeIdempotencyRecords).toHaveBeenCalledOnce();
    await expect(runJob({ name: 'unknown.job' }, deps)).rejects.toThrow();
    await scheduleMaintenance(deps);
    expect(deps.jobs.schedule.mock.calls.map(([job]) => job.dedupeKey)).toEqual([
      'idempotency.purge:2026-11-25', 'trash.purge:2026-11-25', 'idempotency.purge:2026-11-25', 'oauth.purge:2026-11-25',
    ]);
  });

  it('purges OAuth rows a week past expiry or revocation and grants past their 90-day lifetime', async () => {
    const deps = setup();
    await runJob({ name: 'oauth.purge' }, deps);
    expect(deps.maintenance.purgeExpiredOAuth).toHaveBeenCalledWith({ expiredBefore: '2026-11-17T12:00:00.000Z', grantsCreatedBefore: '2026-08-19T12:00:00.000Z' });
    expect(oauthPurgeCutoff('2026-11-24T12:00:00.000Z')).toEqual({ expiredBefore: '2026-11-17T12:00:00.000Z', grantsCreatedBefore: '2026-08-19T12:00:00.000Z' });
    expect(deps.jobs.schedule).toHaveBeenCalledWith(expect.objectContaining({ name: 'oauth.purge', dedupeKey: 'oauth.purge:2026-11-25' }));
  });
});
