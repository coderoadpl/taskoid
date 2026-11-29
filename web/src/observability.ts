import { context, trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/react';

/**
 * The active trace id, read from the `@opentelemetry/api` facade first and from
 * Sentry's browser tracing second. `undefined` when nothing is tracing, so the
 * error fallback can degrade gracefully. This is the id a user pastes into a
 * support message.
 */
export const activeTraceId = (): string | undefined =>
  trace.getSpanContext(context.active())?.traceId ?? Sentry.getActiveSpan()?.spanContext().traceId;

const stripQueryAndFragment = (url: string): string => url.split(/[?#]/, 1)[0] ?? '';

const sanitizeRequest = <T extends Sentry.Event>(event: T): T => {
  if (!event.request) return event;
  const { url, method, headers } = event.request;
  const userAgent = headers?.['User-Agent'];
  return {
    ...event,
    request: {
      ...(url === undefined ? {} : { url: stripQueryAndFragment(url) }),
      ...(method === undefined ? {} : { method }),
      ...(userAgent === undefined ? {} : { headers: { 'User-Agent': userAgent } }),
    },
  };
};

const stripUrlTails = (text: string): string => text.replace(/[?#]\S*/g, '');

const sanitizeTraceData = (source: Record<string, unknown>): Record<string, unknown> => {
  const data: Record<string, unknown> = { ...source };
  for (const key of ['url.full', 'http.url', 'url']) {
    const value = data[key];
    if (typeof value === 'string') data[key] = stripQueryAndFragment(value);
  }
  delete data['http.request.header.referer'];
  return data;
};

const sanitizeSpan = <S extends { description?: string; data?: Record<string, unknown> }>(span: S): S => ({
  ...span,
  ...(span.description === undefined ? {} : { description: stripUrlTails(span.description) }),
  ...(span.data === undefined ? {} : { data: sanitizeTraceData(span.data) }),
});

const sanitizeEvent = <T extends Sentry.Event>(event: T): T => {
  const sanitized = sanitizeRequest(event);
  const contexts = sanitized.contexts;
  const traceContext = contexts?.trace;
  const withTrace = traceContext?.data
    ? { ...sanitized, contexts: { ...contexts, trace: { ...traceContext, data: sanitizeTraceData(traceContext.data) } } }
    : sanitized;
  return withTrace.spans ? { ...withTrace, spans: withTrace.spans.map(sanitizeSpan) } : withTrace;
};

const sanitizeBreadcrumb = (breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb => {
  if (!breadcrumb.data) return breadcrumb;
  const data = { ...breadcrumb.data };
  for (const key of ['from', 'to', 'url']) {
    const value: unknown = data[key];
    if (typeof value === 'string') data[key] = stripQueryAndFragment(value);
  }
  return { ...breadcrumb, data };
};

/**
 * Composition-root wiring for browser observability. Sentry initialises ONLY
 * when `VITE_SENTRY_DSN` is present; without it the app runs exactly as today —
 * no client, no network. Vendor choice lives here, never in feature code.
 */
export const initWebObservability = (): void => {
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: 1,
    integrations: [Sentry.browserTracingIntegration()],
    beforeSend: sanitizeEvent,
    beforeSendTransaction: sanitizeEvent,
    beforeBreadcrumb: sanitizeBreadcrumb,
  });
};

/** Report an error to Sentry when configured; a no-op otherwise. */
export const reportError = (error: unknown): void => {
  if (!Sentry.getClient()) return;
  Sentry.captureException(error);
};
