import { toProblem } from '@taskoid/contract';
import { unavailable } from '@taskoid/domain';

const GATEWAY_FAILURES = new Set([502, 503, 504]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

const unavailableResponse = (url: string) => {
  const problem = toProblem(unavailable('Taskoid API is unreachable; retry later'), {
    instance: new URL(url).pathname,
    requestId: `mcp-local-${Date.now().toString(36)}`,
  });
  return new Response(JSON.stringify(problem), { status: 503, headers: { 'content-type': 'application/problem+json' } });
};

const isJson = (response: Response) => /json/i.test(response.headers.get('content-type') ?? '');

const requestUrl = (input: Parameters<typeof fetch>[0]) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

export const resilientFetch = (fetchImpl: typeof fetch = fetch): typeof fetch => async (input, init) => {
  const url = requestUrl(input);
  let response: Response;
  let body: string;
  try {
    response = await fetchImpl(input, init);
    body = await response.text();
  } catch {
    return unavailableResponse(url);
  }
  if (GATEWAY_FAILURES.has(response.status) && !isJson(response)) return unavailableResponse(url);
  return new Response(NULL_BODY_STATUSES.has(response.status) ? null : body, {
    status: response.status, statusText: response.statusText, headers: response.headers,
  });
};
