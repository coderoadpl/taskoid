import '@testing-library/jest-dom/vitest';

import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, vi } from 'vitest';

import { server } from './server.js';

// `findBy*`/`waitFor` poll on their own 1s budget, independent of vitest's
// per-test timeout. Under parallel CI CPU load a jsdom render+request settle
// intermittently overran that 1s (audit C33 flake), so the page was still in
// its loading state when the query gave up. 5s of polling headroom — still well
// under the 15s per-test timeout — removes the flake without masking a genuinely
// stuck test.
configure({ asyncUtilTimeout: 5000 });

/**
 * Start MSW at module scope, before any test file (and thus `api.ts`) is
 * imported: the Better Auth client grabs `globalThis.fetch` the moment its
 * adapter is constructed, so interception must already be installed — otherwise
 * it captures the pre-MSW fetch and its requests bypass the mock server.
 */
server.listen({ onUnhandledRequest: 'error' });

/**
 * jsdom and undici expose AbortSignal from different realms, so the signal
 * TanStack Query and the Better Auth client attach fails undici's `instanceof`
 * check — inside MSW's request cloning for `fetch`, and inside `new Request()`
 * (Better Auth builds its own timeout signal there). Tests never abort, so drop
 * the signal at both seams, layered on top of MSW's patched fetch.
 */
const dropSignal = (init?: RequestInit): RequestInit | undefined =>
  init === undefined ? init : { ...init, signal: null };

/* eslint-disable no-restricted-globals -- the harness wraps MSW's fetch itself; app code never reaches it. */
const patchedFetch = globalThis.fetch;
globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
  patchedFetch(input, dropSignal(init));
/* eslint-enable no-restricted-globals */
const OriginalRequest = globalThis.Request;
globalThis.Request = class extends OriginalRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, dropSignal(init));
  }
};

// jsdom does not lay out, so it ships no `scrollIntoView`; the palette and the row cursor call it on every move.
Element.prototype.scrollIntoView = () => undefined;

// jsdom ships no EventSource; a stream that never connects keeps the live island quiet in every page test.
class PendingEventSource {
  readyState = 0;
  onerror = null;
  addEventListener() {}
  close() {
    this.readyState = 2;
  }
}
vi.stubGlobal('EventSource', PendingEventSource);

afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
