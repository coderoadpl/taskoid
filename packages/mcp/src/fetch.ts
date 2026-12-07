import { toProblem } from '@taskoid/contract';
import { unavailable } from '@taskoid/domain';

const GATEWAY_FAILURES = new Set([502, 503, 504]);

const unavailableResponse = (url: string, reason: string) => {
  const problem = toProblem(unavailable(`Taskoid API is unreachable (${reason}); retry later`), {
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
  try {
    response = await fetchImpl(input, init);
  } catch (cause) {
    return unavailableResponse(url, cause instanceof Error && cause.cause instanceof Error ? cause.cause.message : String(cause));
  }
  if (GATEWAY_FAILURES.has(response.status) && !isJson(response)) return unavailableResponse(url, `HTTP ${response.status}`);
  return response;
};
