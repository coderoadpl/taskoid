import { randomBytes } from 'node:crypto';

import { probeSignInCookies } from '@taskoid/auth-client';
import { API_PATHS, healthLiveOutputSchema, healthReadyOutputSchema } from '@taskoid/contract';
import { z } from 'zod';

import { type Check, describeProbe, fail, type Fetch, isLoopback, ok, parseJson, type Probe, probe, problems } from './prod1-checks.js';

export interface VerifyOptions {
  readonly baseUrl: string;
  readonly expectSha: string | undefined;
}

export interface ExpectedRelease {
  readonly expectSha: string | undefined;
  readonly expectVersion?: string | undefined;
}

export interface VerifyDeps {
  readonly fetch: Fetch;
  readonly probePassword: (origin: string) => Promise<Probe>;
}

export const AUTHORIZATION_SERVER_METADATA = '/.well-known/oauth-authorization-server';
export const PROTECTED_RESOURCE_METADATA = '/.well-known/oauth-protected-resource';
export const MCP_PATH = '/mcp';

export const spoofedHeaders = (host: string): Record<string, string> => ({
  'Tailscale-User-Login': 'owner@example.test',
  'Tailscale-User-Name': 'Spoofed Owner',
  'Taskoid-Actor': 'owner',
  'Taskoid-Host': host,
  'Taskoid-Session': 'spoofed',
  'x-tenant': 'acme',
  'x-forwarded-for': '127.0.0.1',
});

const MCP_PING = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

export const livePasswordProbe = async (origin: string): Promise<Probe> => {
  try {
    const result = await probeSignInCookies(origin, { email: 'verify-cutover@example.invalid', password: randomBytes(24).toString('base64url') });
    return { kind: 'response', status: result.status, headers: new Headers(), body: result.body };
  } catch (error) {
    return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
  }
};

export const verifyOrigin = (baseUrl: string): { readonly kind: 'ok'; readonly url: URL } | { readonly kind: 'error'; readonly message: string } => {
  if (!URL.canParse(baseUrl)) return { kind: 'error', message: `${baseUrl} is not a URL` };
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url))) {
    return { kind: 'error', message: 'the base URL must use https (plain http only on loopback)' };
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') {
    return { kind: 'error', message: 'the base URL must be a bare origin such as https://taskoid.example.test' };
  }
  return { kind: 'ok', url };
};

const envelope = <T extends z.ZodType>(data: T) => z.object({ ok: z.literal(true), data });

const readJson = <T extends z.ZodType>(result: Probe, schema: T): z.infer<T> | undefined => {
  if (result.kind === 'error' || result.status !== 200) return undefined;
  const parsed = schema.safeParse(parseJson(result.body));
  return parsed.success ? parsed.data : undefined;
};

interface RunningRelease {
  readonly sha: string;
  readonly version: string;
}

const releaseProblems = (running: RunningRelease, expected: ExpectedRelease): string[] =>
  [[running.sha, expected.expectSha], [running.version, expected.expectVersion]]
    .flatMap(([actual, wanted]) => (wanted === undefined || actual === wanted ? [] : [`the server runs ${actual}, expected ${wanted}`]));

const sameReleaseCheck = (live: RunningRelease | undefined, ready: RunningRelease | undefined): Check => {
  const name = 'health.release';
  if (live === undefined || ready === undefined) return fail(name, 'the liveness and readiness releases cannot be compared');
  return live.sha === ready.sha && live.version === ready.version
    ? ok(name, `liveness and readiness both run ${ready.version} (${ready.sha})`)
    : fail(name, `${API_PATHS.healthLive} reports ${live.version} (${live.sha}), ${API_PATHS.healthReady} reports ${ready.version} (${ready.sha})`);
};

export const healthChecks = async (origin: string, expected: ExpectedRelease, fetchImpl: Fetch): Promise<Check[]> => {
  const live = await probe(fetchImpl, `${origin}${API_PATHS.healthLive}`);
  const ready = await probe(fetchImpl, `${origin}${API_PATHS.healthReady}`);
  const liveBody = readJson(live, envelope(healthLiveOutputSchema));
  const readyBody = readJson(ready, envelope(healthReadyOutputSchema));
  return [
    liveBody === undefined
      ? fail('health.live', `${API_PATHS.healthLive}: ${describeProbe(live)}`)
      : problems('health.live', releaseProblems(liveBody.data, expected), `version ${liveBody.data.version}, sha ${liveBody.data.sha}`),
    readyBody === undefined
      ? fail('health.ready', `${API_PATHS.healthReady}: ${describeProbe(ready)}`)
      : problems('health.ready', releaseProblems(readyBody.data, expected), `database up, sha ${readyBody.data.sha}`),
    sameReleaseCheck(liveBody?.data, readyBody?.data),
  ];
};

const signInConfigSchema = envelope(z.looseObject({
  signIn: z.looseObject({ policy: z.string(), together: z.boolean() }).optional(),
}));

export const signInCheck = async (origin: string, fetchImpl: Fetch): Promise<Check> => {
  const result = await probe(fetchImpl, `${origin}${API_PATHS.config}`);
  const body = readJson(result, signInConfigSchema);
  if (body === undefined) return fail('config.sign-in', `${API_PATHS.config}: ${describeProbe(result)}`);
  const signIn = body.data.signIn;
  if (signIn === undefined) return fail('config.sign-in', `${API_PATHS.config} has no signIn block: the release predates the together-only sign-in`);
  return signIn.policy === 'together-only' && signIn.together
    ? ok('config.sign-in', 'policy together-only, Together sign-in enabled')
    : fail('config.sign-in', `policy ${signIn.policy}, together ${String(signIn.together)}`);
};

const stringList = z.array(z.string()).default([]);
const authorizationServerSchema = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  response_types_supported: stringList,
  grant_types_supported: stringList,
  code_challenge_methods_supported: stringList,
});

export const authorizationServerProblems = (origin: string, document: unknown): string[] => {
  const parsed = authorizationServerSchema.safeParse(document);
  if (!parsed.success) return ['the document is not OAuth authorization server metadata'];
  const metadata = parsed.data;
  const found: string[] = [];
  if (metadata.issuer !== origin) found.push(`issuer ${metadata.issuer} is not ${origin}`);
  if (metadata.authorization_endpoint !== `${origin}/oauth/authorize`) found.push(`authorization_endpoint is ${metadata.authorization_endpoint}`);
  if (metadata.token_endpoint !== `${origin}/oauth/token`) found.push(`token_endpoint is ${metadata.token_endpoint}`);
  if (!metadata.response_types_supported.includes('code')) found.push('response type code is not offered');
  if (!metadata.grant_types_supported.includes('authorization_code')) found.push('the authorization_code grant is not offered');
  if (!metadata.code_challenge_methods_supported.includes('S256')) found.push('PKCE S256 is not offered');
  if (metadata.code_challenge_methods_supported.includes('plain')) found.push('PKCE plain is offered');
  return found;
};

const authorizationServerCheck = async (origin: string, fetchImpl: Fetch): Promise<Check> => {
  const name = 'oauth.authorization-server';
  const result = await probe(fetchImpl, `${origin}${AUTHORIZATION_SERVER_METADATA}`);
  if (result.kind === 'response' && result.status === 404) return fail(name, `${AUTHORIZATION_SERVER_METADATA} answers 404: the OAuth server is dormant (OAUTH_SERVER is not on)`);
  if (result.kind === 'error' || result.status !== 200) return fail(name, `${AUTHORIZATION_SERVER_METADATA}: ${describeProbe(result)}`);
  return problems(name, authorizationServerProblems(origin, parseJson(result.body)), `issuer ${origin}, code flow with PKCE S256 only`);
};

const protectedResourceSchema = z.looseObject({ resource: z.string(), authorization_servers: stringList });

const protectedResourceCheck = async (origin: string, path: string, resource: string, fetchImpl: Fetch): Promise<Check> => {
  const name = `oauth.protected-resource${path === PROTECTED_RESOURCE_METADATA ? '' : '.mcp'}`;
  const result = await probe(fetchImpl, `${origin}${path}`);
  if (result.kind === 'error' || result.status !== 200) return fail(name, `${path}: ${describeProbe(result)}`);
  const parsed = protectedResourceSchema.safeParse(parseJson(result.body));
  if (!parsed.success) return fail(name, `${path} is not protected resource metadata`);
  const found: string[] = [];
  if (parsed.data.resource !== resource) found.push(`resource is ${parsed.data.resource}, expected ${resource}`);
  if (!parsed.data.authorization_servers.includes(origin)) found.push(`authorization_servers does not list ${origin}`);
  return problems(name, found, `resource ${resource}, authorization server ${origin}`);
};

export const resourceMetadataOf = (challenge: string | null): string | undefined =>
  challenge === null ? undefined : /resource_metadata="([^"]*)"/.exec(challenge)?.[1];

const challengeProblems = (result: Probe, expectedMetadata: string, required: boolean): string[] => {
  if (result.kind === 'error') return [describeProbe(result)];
  if (result.status !== 401) return [`answers ${result.status}, expected 401`];
  const challenge = result.headers.get('www-authenticate');
  if (challenge === null) return required ? ['answers 401 without a WWW-Authenticate challenge'] : [];
  if (!/^Bearer\b/.test(challenge)) return [`challenge ${challenge} is not a Bearer challenge`];
  const metadata = resourceMetadataOf(challenge);
  if (metadata === undefined) return required ? ['the Bearer challenge carries no resource_metadata'] : [];
  return metadata === expectedMetadata ? [] : [`resource_metadata is ${metadata}, expected ${expectedMetadata}`];
};

export const unauthenticatedChecks = async (origin: string, fetchImpl: Fetch, oauthServer: 'required' | 'optional' = 'required'): Promise<Check[]> => {
  const api = await probe(fetchImpl, `${origin}${API_PATHS.currentMe}`);
  const mcp = await probe(fetchImpl, `${origin}${MCP_PATH}`, { method: 'POST', headers: MCP_HEADERS, body: MCP_PING });
  const apiChallenge = api.kind === 'response' ? api.headers.get('www-authenticate') : null;
  const mcpMetadata = mcp.kind === 'response' ? resourceMetadataOf(mcp.headers.get('www-authenticate')) : undefined;
  return [
    problems('api.unauthenticated', challengeProblems(api, `${origin}${PROTECTED_RESOURCE_METADATA}`, false).map((problem) => `${API_PATHS.currentMe} ${problem}`),
      apiChallenge === null ? `${API_PATHS.currentMe} answers 401 (problem body, no challenge)` : `${API_PATHS.currentMe} answers 401 with ${apiChallenge}`),
    problems('mcp.unauthenticated', challengeProblems(mcp, `${origin}${PROTECTED_RESOURCE_METADATA}${MCP_PATH}`, oauthServer === 'required').map((problem) => `${MCP_PATH} ${problem}`),
      mcpMetadata === undefined ? `${MCP_PATH} answers 401 without OAuth metadata` : `${MCP_PATH} answers 401 pointing at ${PROTECTED_RESOURCE_METADATA}${MCP_PATH}`),
  ];
};

const spoofCheck = (name: string, path: string, result: Probe): Check => {
  if (result.kind === 'error') return fail(name, `${path}: ${describeProbe(result)}`);
  if (result.status === 401) return ok(name, `${path} ignores the Tailscale and Taskoid identity headers (401)`);
  return fail(name, result.status < 400
    ? `${path} accepted the spoofed identity headers (HTTP ${result.status})`
    : `${path} answers ${result.status} to the spoofed identity headers, expected 401`);
};

export const spoofChecks = async (url: URL, fetchImpl: Fetch): Promise<Check[]> => {
  const headers = spoofedHeaders(url.host);
  const api = await probe(fetchImpl, `${url.origin}${API_PATHS.currentMe}`, { headers });
  const mcp = await probe(fetchImpl, `${url.origin}${MCP_PATH}`, { method: 'POST', headers: { ...MCP_HEADERS, ...headers }, body: MCP_PING });
  return [spoofCheck('spoof.api', API_PATHS.currentMe, api), spoofCheck('spoof.mcp', MCP_PATH, mcp)];
};

const passwordCheck = async (origin: string, probePassword: VerifyDeps['probePassword']): Promise<Check> => {
  const result = await probePassword(origin);
  if (result.kind === 'response' && result.status === 404) return ok('auth.password', 'the email and password sign-in answers 404');
  return fail('auth.password', `the email and password sign-in is not closed: ${describeProbe(result)}`);
};

export const runVerify = async (options: VerifyOptions, deps: VerifyDeps): Promise<Check[]> => {
  const target = verifyOrigin(options.baseUrl);
  if (target.kind === 'error') return [fail('target', target.message)];
  const { origin } = target.url;
  return [
    ok('target', origin),
    ...(await healthChecks(origin, options, deps.fetch)),
    await signInCheck(origin, deps.fetch),
    await authorizationServerCheck(origin, deps.fetch),
    await protectedResourceCheck(origin, PROTECTED_RESOURCE_METADATA, origin, deps.fetch),
    await protectedResourceCheck(origin, `${PROTECTED_RESOURCE_METADATA}${MCP_PATH}`, `${origin}${MCP_PATH}`, deps.fetch),
    ...(await unauthenticatedChecks(origin, deps.fetch)),
    ...(await spoofChecks(target.url, deps.fetch)),
    await passwordCheck(origin, deps.probePassword),
  ];
};
