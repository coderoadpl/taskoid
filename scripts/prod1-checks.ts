export type CheckStatus = 'ok' | 'fail' | 'skip';

export interface Check {
  readonly name: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

export const ok = (name: string, detail: string): Check => ({ name, status: 'ok', detail });
export const fail = (name: string, detail: string): Check => ({ name, status: 'fail', detail });
export const skip = (name: string, detail: string): Check => ({ name, status: 'skip', detail });

export const failed = (checks: readonly Check[]): boolean => checks.some((check) => check.status === 'fail');

export const problems = (name: string, found: readonly string[], passed: string): Check =>
  found.length === 0 ? ok(name, passed) : fail(name, found.join('; '));

const LABELS = { ok: 'ok  ', fail: 'FAIL', skip: 'skip' } as const satisfies Record<CheckStatus, string>;

export const formatChecks = (title: string, checks: readonly Check[]): string => {
  const failures = checks.filter((check) => check.status === 'fail').length;
  const verdict = failures === 0
    ? `${title}: PASS (${checks.length} checks)`
    : `${title}: FAIL (${failures} of ${checks.length} checks failed)`;
  return [...checks.map((check) => `${LABELS[check.status]}  ${check.name}: ${check.detail}`), verdict].join('\n');
};

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type Probe =
  | { readonly kind: 'response'; readonly status: number; readonly headers: Headers; readonly body: string }
  | { readonly kind: 'error'; readonly message: string };

export const PROBE_TIMEOUT_MS = 10_000;

export const probe = async (fetchImpl: Fetch, url: string, init: RequestInit = {}): Promise<Probe> => {
  try {
    const response = await fetchImpl(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return { kind: 'response', status: response.status, headers: response.headers, body: await response.text() };
  } catch (error) {
    return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
  }
};

export const describeProbe = (result: Probe): string =>
  result.kind === 'error' ? `unreachable (${result.message})` : `HTTP ${result.status}`;

export const parseJson = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export const isLoopback = (url: URL): boolean => LOOPBACK_HOSTS.has(url.hostname);
