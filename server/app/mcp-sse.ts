const KEEPALIVE_MS = 15_000;
const encoder = new TextEncoder();

const messageFrame = (message: unknown) => encoder.encode(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
const commentFrame = (text: string) => encoder.encode(`: ${text}\n\n`);

export type SseRun = (signal: AbortSignal, send: (message: unknown) => void) => Promise<unknown>;

export const streamExchange = (outer: AbortSignal, run: SseRun, failure: unknown, keepaliveMs: number = KEEPALIVE_MS): Response => {
  const cancel = new AbortController();
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const settle = (closeSink: boolean) => {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    outer.removeEventListener('abort', onOuterAbort);
    if (closeSink) {
      try {
        sink?.close();
      } catch {
        return;
      }
    }
  };

  const enqueue = (chunk: Uint8Array) => {
    if (closed || sink === undefined) return;
    try {
      sink.enqueue(chunk);
    } catch {
      cancel.abort();
      settle(false);
    }
  };

  const onOuterAbort = () => {
    cancel.abort();
    settle(true);
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sink = controller;
      if (outer.aborted) {
        onOuterAbort();
        return;
      }
      outer.addEventListener('abort', onOuterAbort, { once: true });
      keepalive = setInterval(() => enqueue(commentFrame('keepalive')), keepaliveMs);
      void run(cancel.signal, (message) => enqueue(messageFrame(message)))
        .catch(() => failure)
        .then((reply) => {
          enqueue(messageFrame(reply));
          enqueue(commentFrame('done'));
          settle(true);
        });
    },
    cancel() {
      cancel.abort();
      settle(false);
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' },
  });
};
