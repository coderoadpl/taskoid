import { API_PATHS, LIVE_EVENT_NAMES, liveEventSchema, type LiveEvent } from '@taskoid/contract';

export interface LiveEventSource {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
  onerror: ((event: Event) => void) | null;
  readonly readyState: number;
}

export interface LiveStreamOptions {
  readonly baseUrl: string;
  readonly since?: string | undefined;
  readonly create?: (url: string) => LiveEventSource;
}

export interface LiveStreamHandlers {
  onEvent(event: LiveEvent): void;
  onError(state: 'retrying' | 'closed'): void;
}

export interface LiveStream {
  close(): void;
}

const CLOSED = 2;

const openEventSource = (url: string): LiveEventSource => new EventSource(url, { withCredentials: true });

const liveStreamUrl = (baseUrl: string, since: string | undefined) =>
  `${baseUrl}${API_PATHS.eventsStream}${since === undefined ? '' : `?since=${encodeURIComponent(since)}`}`;

export const openLiveStream = (options: LiveStreamOptions, handlers: LiveStreamHandlers): LiveStream => {
  const source = (options.create ?? openEventSource)(liveStreamUrl(options.baseUrl, options.since));
  let lastSeq = options.since ?? null;
  let closed = false;
  const close = () => {
    closed = true;
    source.close();
  };
  for (const name of LIVE_EVENT_NAMES) {
    source.addEventListener(name, (message) => {
      if (closed) return;
      const parsed = liveEventSchema.safeParse({ event: name, data: parseJson(message.data) });
      if (!parsed.success) {
        handlers.onEvent({ event: 'reset', data: { seq: lastSeq ?? '0' } });
        return;
      }
      if (parsed.data.event !== 'revoked') lastSeq = parsed.data.data.seq;
      if (parsed.data.event === 'revoked') close();
      handlers.onEvent(parsed.data);
    });
  }
  source.onerror = () => {
    if (closed) return;
    if (source.readyState === CLOSED) close();
    handlers.onError(closed ? 'closed' : 'retrying');
  };
  return { close };
};

const parseJson = (data: unknown): unknown => {
  if (typeof data !== 'string') return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
};
