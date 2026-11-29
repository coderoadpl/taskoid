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

const sanitizeEvent = <T extends Sentry.Event>(event: T): T => {
  const sanitized = sanitizeRequest(event);
  const contexts = sanitized.contexts;
  const traceContext = contexts?.trace;
  if (!traceContext?.data) return sanitized;
  const data: Record<string, unknown> = { ...traceContext.data };
  const url = data['url.full'];
  if (typeof url === 'string') data['url.full'] = stripQueryAndFragment(url);
  delete data['http.request.header.referer'];
  return { ...sanitized, contexts: { ...contexts, trace: { ...traceContext, data } } };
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
