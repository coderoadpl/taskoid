import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import { apiTokenProjectAccessSchema, toProblem } from '@taskoid/contract';
import {
  API_TOKEN_MAX_DAYS_CEILING, API_TOKEN_SCOPES, apiTokenDisplayPrefix, apiTokenScopesSchema, encodePublicId, forbidden, formatApiToken, notFound,
  unauthorized, validation, type AppError,
} from '@taskoid/domain';
import { z } from 'zod';

type CallbackVariant = 'normal' | 'wrong_state' | 'no_code' | 'access_denied' | 'wrong_iss' | 'wrong_path';
type DevicePollStep = 'authorization_pending' | 'slow_down' | 'approve' | 'access_denied' | 'expired_token';

const PAT_ISSUE = 'pat:issue';
const OAUTH_SCOPES: readonly string[] = [...API_TOKEN_SCOPES, PAT_ISSUE];
const USER_CODE = 'BCDF-GHJK';

interface MockGrant {
  accessToken: string;
  refreshToken: string;
}

interface SeenRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  form: Record<string, string>;
  query: Record<string, string>;
  body: string;
}

interface Family {
  revoked: boolean;
  scope: string;
}

interface MockOAuthServerOptions {
  dormant?: boolean;
  expiresIn?: number;
  advertisedIssuer?: string;
  deviceGrant?: boolean;
  deviceInterval?: number;
}

export interface MockOAuthServer {
  origin: string;
  seen: SeenRequest[];
  callback: CallbackVariant;
  revokeStatus: number;
  tokenStatusOverride: number | null;
  tokenGate: Promise<void> | null;
  meGate: Promise<void> | null;
  deviceSteps: DevicePollStep[];
  knownProjectId: string;
  unknownProjectId: string;
  issuedPats: () => string[];
  issueGrant: () => MockGrant;
  expireAccessToken: (accessToken: string) => void;
  tokenRequests: () => SeenRequest[];
  close: () => Promise<void>;
}

const opaque = (prefix: string): string => `${prefix}${randomBytes(12).toString('hex')}_${randomBytes(32).toString('base64url')}`;

const readBody = (request: IncomingMessage): Promise<string> => new Promise((resolve) => {
  let text = '';
  request.on('data', (chunk: Buffer) => {
    text += chunk.toString('utf8');
  });
  request.on('end', () => {
    resolve(text);
  });
});

const selfIssueInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes: apiTokenScopesSchema.optional(),
  projectAccess: apiTokenProjectAccessSchema.optional(),
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS_CEILING).optional(),
});

const publicId = (prefix: 'prj' | 'tok'): string => encodePublicId(prefix, crypto.randomUUID()) ?? '';

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const json = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
};

const oauthError = (response: ServerResponse, status: number, error: string): void => {
  json(response, status, { error, error_description: `mock ${error}` });
};

const problem = (response: ServerResponse, error: AppError, path: string): void => {
  const body = toProblem(error, { instance: path, requestId: 'req-mock' });
  response.writeHead(body.status, { 'content-type': 'application/problem+json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
};

const ME = { userId: 'u1', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' } };

export const startMockOAuthServer = async (options: MockOAuthServerOptions = {}): Promise<MockOAuthServer> => {
  const expiresIn = options.expiresIn ?? 600;
  const codes = new Map<string, { challenge: string; redirectUri: string; scope: string }>();
  const accessTokens = new Map<string, Family>();
  const refreshTokens = new Map<string, { family: Family; used: boolean }>();
  const deviceCodes = new Map<string, { scope: string; consumed: boolean }>();
  const pats = new Set<string>();
  let origin = '';

  const issuePair = (family: Family): { access_token: string; refresh_token?: string; token_type: string; expires_in: number; scope: string } => {
    const access = opaque('tkat_');
    accessTokens.set(access, family);
    const issued = { access_token: access, token_type: 'Bearer', expires_in: expiresIn, scope: family.scope };
    if (family.scope.split(' ').includes(PAT_ISSUE)) return issued;
    const refresh = opaque('tkrt_');
    refreshTokens.set(refresh, { family, used: false });
    return { ...issued, refresh_token: refresh };
  };

  const validResource = (value: string | undefined): boolean => value === origin || value === `${origin}/`;
  const knownScopes = (scope: string | undefined): boolean => (scope ?? '').split(' ').every((value) => OAUTH_SCOPES.includes(value));

  const authorize = (response: ServerResponse, query: Record<string, string>): void => {
    const redirect = URL.canParse(query.redirect_uri ?? '') ? new URL(query.redirect_uri ?? '') : null;
    if (
      query.client_id !== 'taskoid-cli' || query.response_type !== 'code' || redirect === null || redirect.hostname !== '127.0.0.1'
      || redirect.pathname !== '/callback' || query.code_challenge_method !== 'S256' || query.code_challenge?.length !== 43
      || (query.state ?? '') === '' || !validResource(query.resource) || !knownScopes(query.scope)
    ) {
      json(response, 400, { error: 'invalid_request' });
      return;
    }
    const code = opaque('tkac_');
    codes.set(code, { challenge: query.code_challenge, redirectUri: redirect.href, scope: query.scope ?? '' });
    const target = new URL(redirect);
    if (server.callback === 'wrong_path') target.pathname = '/elsewhere';
    const params: Record<string, string> = { code, state: query.state ?? '', iss: origin };
    if (server.callback === 'wrong_state') params.state = 'forged-state';
    if (server.callback === 'no_code') delete params.code;
    if (server.callback === 'wrong_iss') params.iss = 'https://attacker.example';
    if (server.callback === 'access_denied') {
      delete params.code;
      params.error = 'access_denied';
      params.error_description = 'The user denied access';
    }
    for (const [name, value] of Object.entries(params)) target.searchParams.set(name, value);
    response.writeHead(302, { location: target.href }).end();
  };

  const token = async (response: ServerResponse, request: IncomingMessage, form: Record<string, string>): Promise<void> => {
    if (server.tokenGate !== null) await server.tokenGate;
    if (server.tokenStatusOverride !== null) {
      oauthError(response, server.tokenStatusOverride, 'server_error');
      return;
    }
    if (request.headers.authorization !== undefined || form.client_secret !== undefined) {
      oauthError(response, 401, 'invalid_client');
      return;
    }
    if (form.grant_type === 'authorization_code') {
      const issued = codes.get(form.code ?? '');
      codes.delete(form.code ?? '');
      const verifierMatches = issued !== undefined && createHash('sha256').update(form.code_verifier ?? '').digest('base64url') === issued.challenge;
      if (issued === undefined || !verifierMatches || form.redirect_uri !== issued.redirectUri || form.client_id !== 'taskoid-cli') {
        oauthError(response, 400, 'invalid_grant');
        return;
      }
      json(response, 200, issuePair({ revoked: false, scope: issued.scope }));
      return;
    }
    if (form.grant_type === 'refresh_token') {
      const entry = refreshTokens.get(form.refresh_token ?? '');
      if (entry === undefined || entry.family.revoked || entry.used || form.client_id !== 'taskoid-cli') {
        if (entry !== undefined) entry.family.revoked = true;
        oauthError(response, 400, 'invalid_grant');
        return;
      }
      entry.used = true;
      json(response, 200, issuePair(entry.family));
      return;
    }
    if (form.grant_type === 'urn:ietf:params:oauth:grant-type:device_code' && options.deviceGrant !== false) {
      pollDevice(response, form);
      return;
    }
    oauthError(response, 400, 'unsupported_grant_type');
  };

  const nextDeviceStep = (): DevicePollStep => (server.deviceSteps.length > 1 ? server.deviceSteps.shift() : server.deviceSteps[0]) ?? 'approve';

  const pollDevice = (response: ServerResponse, form: Record<string, string>): void => {
    const device = deviceCodes.get(form.device_code ?? '');
    if (device === undefined || device.consumed || form.client_id !== 'taskoid-cli' || !validResource(form.resource)) {
      oauthError(response, 400, 'invalid_grant');
      return;
    }
    const step = nextDeviceStep();
    if (step !== 'approve') {
      oauthError(response, 400, step);
      return;
    }
    device.consumed = true;
    json(response, 200, issuePair({ revoked: false, scope: device.scope }));
  };

  const deviceAuthorization = (response: ServerResponse, request: IncomingMessage, form: Record<string, string>): void => {
    if (request.headers.authorization !== undefined || form.client_secret !== undefined || form.client_id !== 'taskoid-cli') {
      oauthError(response, 401, 'invalid_client');
      return;
    }
    if (!knownScopes(form.scope)) {
      oauthError(response, 400, 'invalid_scope');
      return;
    }
    if (!validResource(form.resource)) {
      oauthError(response, 400, 'invalid_target');
      return;
    }
    const deviceCode = opaque('tkdc_');
    deviceCodes.set(deviceCode, { scope: form.scope ?? '', consumed: false });
    const verificationUri = `${origin}/oauth/device`;
    json(response, 200, {
      device_code: deviceCode,
      user_code: USER_CODE,
      verification_uri: verificationUri,
      verification_uri_complete: `${verificationUri}?user_code=${USER_CODE}`,
      expires_in: 600,
      interval: options.deviceInterval ?? 5,
    });
  };

  const revoke = (response: ServerResponse, form: Record<string, string>): void => {
    if (server.revokeStatus !== 200) {
      oauthError(response, server.revokeStatus, 'server_error');
      return;
    }
    const refresh = refreshTokens.get(form.token ?? '');
    if (refresh !== undefined) refresh.family.revoked = true;
    accessTokens.delete(form.token ?? '');
    response.writeHead(200).end();
  };

  const bearerFamily = (request: IncomingMessage): Family | null => {
    const bearer = /^Bearer (tkat_\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    const family = bearer === undefined ? undefined : accessTokens.get(bearer);
    return family === undefined || family.revoked ? null : family;
  };

  const patIssueOnly = (family: Family): boolean => family.scope.split(' ').includes(PAT_ISSUE);

  const me = async (response: ServerResponse, request: IncomingMessage, path: string): Promise<void> => {
    if (server.meGate !== null) await server.meGate;
    const pat = /^Bearer (taskoid_\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (pat !== undefined && pats.has(pat)) {
      json(response, 200, { ok: true, data: ME });
      return;
    }
    const family = bearerFamily(request);
    if (family === null) {
      json(response, 401, toProblem(unauthorized('Sign in first'), { instance: path, requestId: 'req-mock' }));
      return;
    }
    if (patIssueOnly(family)) {
      problem(response, forbidden('This token does not grant the scope this route needs'), path);
      return;
    }
    json(response, 200, { ok: true, data: ME });
  };

  const selfIssue = (response: ServerResponse, request: IncomingMessage, body: string, path: string): void => {
    const family = bearerFamily(request);
    if (family === null) {
      problem(response, unauthorized('The OAuth access token is no longer valid'), path);
      return;
    }
    if (!patIssueOnly(family)) {
      problem(response, forbidden('This token does not grant the scope this route needs'), path);
      return;
    }
    const input = selfIssueInputSchema.safeParse(parseJson(body));
    if (!input.success) {
      problem(response, validation('Invalid token payload'), path);
      return;
    }
    const granted = family.scope.split(' ').filter((scope) => scope !== PAT_ISSUE);
    const scopes = input.data.scopes ?? granted;
    if (scopes.some((scope) => !granted.includes(scope))) {
      problem(response, forbidden('The API token cannot exceed the authorized scopes'), path);
      return;
    }
    const projectAccess = input.data.projectAccess ?? { mode: 'all_including_future' };
    if (projectAccess.mode === 'listed' && projectAccess.projectIds.some((id) => id !== server.knownProjectId)) {
      problem(response, notFound('Project not found'), path);
      return;
    }
    family.revoked = true;
    for (const [access, owner] of accessTokens) if (owner === family) accessTokens.delete(access);
    const selector = randomBytes(12).toString('hex');
    const secret = formatApiToken({ env: 'live', selector, secret: randomBytes(32).toString('base64url').slice(0, 43) });
    pats.add(secret);
    const now = new Date();
    json(response, 200, {
      ok: true,
      data: {
        token: {
          id: publicId('tok'), name: input.data.name, kind: 'personal', displayPrefix: apiTokenDisplayPrefix('live', selector), scopes, projectAccess,
          agent: null, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + (input.data.expiresInDays ?? 90) * 86_400_000).toISOString(),
          lastUsedAt: null, revokedAt: null, rotatedFromId: null,
        },
        secret,
      },
    });
  };

  const httpServer = createServer((request, response) => {
    void readBody(request).then((body) => {
      const form = Object.fromEntries(new URLSearchParams(body));
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const query = Object.fromEntries(url.searchParams);
      server.seen.push({ method: request.method ?? '', path: url.pathname, authorization: request.headers.authorization, form, query, body });
      if (url.pathname === '/.well-known/oauth-authorization-server' && !options.dormant) {
        const issuer = options.advertisedIssuer ?? origin;
        json(response, 200, {
          issuer,
          authorization_endpoint: `${issuer}/oauth/authorize`,
          token_endpoint: `${issuer}/oauth/token`,
          revocation_endpoint: `${issuer}/oauth/revoke`,
          ...(options.deviceGrant === false ? {} : { device_authorization_endpoint: `${issuer}/oauth/device_authorization` }),
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token', ...(options.deviceGrant === false ? [] : ['urn:ietf:params:oauth:grant-type:device_code'])],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          scopes_supported: [...OAUTH_SCOPES],
          authorization_response_iss_parameter_supported: true,
        });
        return;
      }
      if (url.pathname === '/oauth/authorize' && request.method === 'GET' && !options.dormant) {
        authorize(response, query);
        return;
      }
      if (url.pathname === '/oauth/token' && request.method === 'POST' && !options.dormant) {
        void token(response, request, form);
        return;
      }
      if (url.pathname === '/oauth/device_authorization' && request.method === 'POST' && !options.dormant && options.deviceGrant !== false) {
        deviceAuthorization(response, request, form);
        return;
      }
      if (url.pathname === '/api/v1/tokens/self-issue' && request.method === 'POST') {
        selfIssue(response, request, body, url.pathname);
        return;
      }
      if (url.pathname === '/oauth/revoke' && request.method === 'POST' && !options.dormant) {
        revoke(response, form);
        return;
      }
      if (url.pathname === '/api/me') {
        void me(response, request, url.pathname);
        return;
      }
      json(response, 404, { type: 'about:blank', title: 'Not Found', status: 404 });
    });
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const address = httpServer.address();
  origin = typeof address === 'object' && address !== null ? `http://127.0.0.1:${String(address.port)}` : '';

  const server: MockOAuthServer = {
    origin,
    seen: [],
    callback: 'normal',
    revokeStatus: 200,
    tokenStatusOverride: null,
    tokenGate: null,
    meGate: null,
    deviceSteps: ['approve'],
    knownProjectId: publicId('prj'),
    unknownProjectId: publicId('prj'),
    issuedPats: () => [...pats],
    issueGrant: () => {
      const pair = issuePair({ revoked: false, scope: 'tasks:read projects:read' });
      return { accessToken: pair.access_token, refreshToken: pair.refresh_token ?? '' };
    },
    expireAccessToken: (accessToken) => {
      accessTokens.delete(accessToken);
    },
    tokenRequests: () => server.seen.filter((request) => request.path === '/oauth/token'),
    close: () => new Promise<void>((resolve) => {
      httpServer.close(() => {
        resolve();
      });
      httpServer.closeAllConnections();
    }),
  };
  return server;
};

export const followAuthorizeRedirect = async (authorizeUrl: string): Promise<{ status: number; location: string }> => {
  const authorize = await fetch(authorizeUrl, { redirect: 'manual' });
  const location = authorize.headers.get('location') ?? '';
  if (authorize.status !== 302) return { status: authorize.status, location };
  const callback = await fetch(location);
  await callback.text();
  return { status: callback.status, location };
};
