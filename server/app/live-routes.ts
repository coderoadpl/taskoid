import { setTimeout as sleep } from 'node:timers/promises';
import type { Hono } from 'hono';
import {
  API_PATHS, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, TENANT_HEADER,
  changeItemSchema, changeSeqSchema, changesPageSchema, changesQuerySchema, eventsStreamQuerySchema,
  type ChangeItem, type LiveEventName,
} from '@taskoid/contract';
import { appError, encodePublicId, err, ok, unavailable, validation, type Identity } from '@taskoid/domain';
import { authorize, listChanges, readSyncSnapshot, resolveIdentity, type ChangeView, type Ctx } from '#core/index.js';
import type { AppDeps } from './composition.js';
import { respond } from './respond.js';
import { safeException } from './exception-reporting.js';
import { createStreamGate, type StreamGate } from './stream-gate.js';
import { recordException } from './telemetry.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };

const PAGES_PER_TICK = 10;
const MAX_OPEN_STREAMS = 256;

const changeToWire = (change: ChangeView): ChangeItem => changeItemSchema.parse({
  ...change,
  actorId: change.actorId === null ? null : encodePublicId('act', change.actorId),
  projectId: change.projectId === null ? null : encodePublicId('prj', change.projectId),
});

const frame = (event: LiveEventName, id: string | null, data: unknown) =>
  `event: ${event}\n${id === null ? '' : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`;

const grantsOf = (identity: Identity) =>
  JSON.stringify([identity.staffRole, identity.memberId, identity.scopes ?? null, identity.projectAccess ?? null]);

const pause = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }).catch(() => undefined);

export const registerLiveRoutes = (app: Hono<Vars>, deps: AppDeps, gate: StreamGate = createStreamGate(MAX_OPEN_STREAMS)) => {
  const ctxOf = (identity: Identity): Ctx => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  const openStreams = new Map<string, number>();

  app.get(API_PATHS.changes, async (c) => {
    const query = changesQuerySchema.safeParse(c.req.query());
    if (!query.success) return respond(c.req, err(validation('Invalid changes query', query.error.flatten())));
    const result = await listChanges(ctxOf(c.get('identity')), query.data.since, query.data.limit ?? PAGE_LIMIT_DEFAULT, deps);
    return respond(c.req, result.ok ? ok(changesPageSchema.parse({ ...result.value, items: result.value.items.map(changeToWire) })) : result);
  });

  app.get(API_PATHS.syncSnapshot, async (c) => respond(c.req, await readSyncSnapshot(ctxOf(c.get('identity')), deps)));

  app.get(API_PATHS.eventsStream, async (c) => {
    if (deps.tailscaleOwner) return respond(c.req, err(unavailable('Poll GET /api/v1/changes in tailscale-single-owner mode')));
    const settings = deps.liveStream;
    if (settings === null) return respond(c.req, err(unavailable('Live updates need the long-running server; poll GET /api/v1/changes instead')));
    const query = eventsStreamQuerySchema.safeParse(c.req.query());
    if (!query.success) return respond(c.req, err(validation('Invalid stream query', query.error.flatten())));
    const lastEventId = c.req.header('last-event-id');
    const resumeHeader = lastEventId === undefined || lastEventId === '' ? undefined : changeSeqSchema.safeParse(lastEventId);
    if (resumeHeader?.success === false) return respond(c.req, err(validation('Invalid Last-Event-ID')));
    const since = resumeHeader?.data ?? query.data.since;

    const identity = c.get('identity');
    const opening = await listChanges(ctxOf(identity), undefined, 1, deps);
    if (!opening.ok) return respond(c.req, opening);
    const head = opening.value.nextSeq;
    const slot = `${identity.tenantId ?? ''}\u0000${identity.userId}`;
    const open = openStreams.get(slot) ?? 0;
    if (open >= settings.maxPerIdentity) return respond(c.req, err(appError('rate_limited', 'Too many live streams are open for this account')));
    const release = gate.tryAcquire();
    if (release === null) {
      const busy = respond(c.req, err(unavailable('The server holds its maximum of live streams; retry later or poll GET /api/v1/changes')));
      busy.headers.set('retry-after', String(Math.ceil(settings.retryMs / 1000)));
      return busy;
    }
    openStreams.set(slot, open + 1);

    const recheck = { host: c.req.header('host') ?? '', tenantHeader: c.req.header(TENANT_HEADER) ?? null, dryRun: true };
    const headers = c.req.raw.headers;
    const stop = new AbortController();
    const abort = () => stop.abort();
    c.req.raw.signal.addEventListener('abort', abort, { once: true });
    if (c.req.raw.signal.aborted) abort();
    const encoder = new TextEncoder();

    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let lastWrite = Date.now();
        const write = (text: string) => {
          if (stop.signal.aborted) return;
          if (controller.desiredSize === null || controller.desiredSize <= 0) {
            stop.abort();
            return;
          }
          controller.enqueue(encoder.encode(text));
          lastWrite = Date.now();
        };
        const revoke = (code: string) => {
          write(frame('revoked', null, { reason: code === 'unauthorized' ? 'unauthorized' : 'forbidden' }));
          stop.abort();
        };
        const run = async () => {
          let current = identity;
          let checkedAt = Date.now();
          let cursor = since ?? head;
          const resetAtCursor = () => write(frame('reset', cursor, { seq: cursor }));
          const reauthorize = async (): Promise<'revoked' | 'kept' | 'changed'> => {
            checkedAt = Date.now();
            const user = await deps.authPort.getAuthenticatedUser(headers, { dryRun: true });
            const fresh = await resolveIdentity(user, recheck, deps);
            if (!fresh.ok) {
              revoke(fresh.error.code);
              return 'revoked';
            }
            if (fresh.value.tenantId !== current.tenantId || fresh.value.userId !== current.userId ||
              authorize(ctxOf(fresh.value), 'change:read') !== null || fresh.value.scopes?.includes('changes:read') === false) {
              revoke('forbidden');
              return 'revoked';
            }
            const changed = grantsOf(fresh.value) !== grantsOf(current);
            current = fresh.value;
            return changed ? 'changed' : 'kept';
          };
          if (BigInt(cursor) > BigInt(head)) {
            if ((await reauthorize()) === 'revoked') return;
            cursor = head;
            resetAtCursor();
          }
          write(`retry: ${settings.retryMs}\n`);
          write(frame('ready', cursor, { seq: cursor }));
          while (!stop.signal.aborted) {
            const peek = await listChanges(ctxOf(current), undefined, 1, deps);
            if (!peek.ok) return revoke(peek.error.code);
            const arrived = peek.value.nextSeq !== cursor;
            if (!arrived && Date.now() - checkedAt >= settings.recheckMs) {
              const access = await reauthorize();
              if (access === 'revoked') return;
              if (access === 'changed') resetAtCursor();
            }
            for (let page = 0; arrived && page < PAGES_PER_TICK && !stop.signal.aborted; page += 1) {
              const result = await listChanges(ctxOf(current), cursor, PAGE_LIMIT_MAX, deps);
              const access = await reauthorize();
              if (access === 'revoked') return;
              if (!result.ok) {
                if (result.error.code !== 'cursor_expired') return revoke(result.error.code);
                cursor = changeSeqSchema.parse(result.error.details !== null && typeof result.error.details === 'object' && 'nextSeq' in result.error.details ? result.error.details.nextSeq : head);
                resetAtCursor();
                break;
              }
              if (access === 'changed') {
                resetAtCursor();
                continue;
              }
              for (const change of result.value.items) write(frame('change', change.seq, changeToWire(change)));
              cursor = result.value.nextSeq;
              if (!result.value.hasMore) break;
            }
            if (Date.now() - lastWrite >= settings.heartbeatMs) write(': heartbeat\n\n');
            await pause(settings.pollMs, stop.signal);
          }
        };
        void run().catch((error: unknown) => {
          if (!stop.signal.aborted) recordException(safeException(error));
        }).finally(() => {
          stop.abort();
          c.req.raw.signal.removeEventListener('abort', abort);
          const remaining = (openStreams.get(slot) ?? 1) - 1;
          if (remaining > 0) openStreams.set(slot, remaining);
          else openStreams.delete(slot);
          release();
          if (!cancelled) controller.close();
        });
      },
      cancel: () => {
        cancelled = true;
        abort();
      },
    }, new ByteLengthQueuingStrategy({ highWaterMark: settings.maxQueuedBytes }));

    return new Response(body, { status: 200, headers: {
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no',
    } });
  });
};
