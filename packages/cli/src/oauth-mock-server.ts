import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import { toProblem } from '@taskoid/contract';
import { API_TOKEN_SCOPES, unauthorized } from '@taskoid/domain';

type CallbackVariant = 'normal' | 'wrong_state' | 'no_code' | 'access_denied' | 'wrong_iss' | 'wrong_path';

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
}

interface Family {
  revoked: boolean;
  scope: string;
}

interface MockOAuthServerOptions {
  dormant?: boolean;
  expiresIn?: number;
  advertisedIssuer?: string;
}

export interface MockOAuthServer {
  origin: string;
  seen: SeenRequest[];
  callback: CallbackVariant;
  revokeStatus: number;
  tokenStatusOverride: number | null;
  tokenGate: Promise<void> | null;
  issueGrant: () => MockGrant;
  expireAccessToken: (accessToken: string) => void;
  tokenRequests: () => SeenRequest[];
  close: () => Promise<void>;
}

const opaque = (prefix: string): string => `${prefix}${randomBytes(12).toString('hex')}_${randomBytes(32).toString('base64url')}`;

const readForm = (request: IncomingMessage): Promise<Record<string, string>> => new Promise((resolve) => {
  let text = '';
  request.on('data', (chunk: Buffer) => {
    text += chunk.toString('utf8');
  });
  request.on('end', () => {
    resolve(Object.fromEntries(new URLSearchParams(text)));
  });
});

const json = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
};

const oauthError = (response: ServerResponse, status: number, error: string): void => {
  json(response, status, { error, error_description: `mock ${error}` });
};

const ME = { userId: 'u1', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' } };

export const startMockOAuthServer = async (options: MockOAuthServerOptions = {}): Promise<MockOAuthServer> => {
  const expiresIn = options.expiresIn ?? 600;
  const codes = new Map<string, { challenge: string; redirectUri: string; scope: string }>();
  const accessTokens = new Map<string, Family>();
  const refreshTokens = new Map<string, { family: Family; used: boolean }>();
  let origin = '';

  const issuePair = (family: Family): { access_token: string; refresh_token: string; token_type: string; expires_in: number; scope: string } => {
    const access = opaque('tkat_');
    const refresh = opaque('tkrt_');
    accessTokens.set(access, family);
    refreshTokens.set(refresh, { family, used: false });
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: expiresIn, scope: family.scope };
  };

  const authorize = (response: ServerResponse, query: Record<string, string>): void => {
    const redirect = URL.canParse(query.redirect_uri ?? '') ? new URL(query.redirect_uri ?? '') : null;
    const validResource = query.resource === origin || query.resource === `${origin}/`;
    const scopes = (query.scope ?? '').split(' ');
    const knownScopes = scopes.every((scope) => API_TOKEN_SCOPES.some((known) => known === scope));
    if (
      query.client_id !== 'taskoid-cli' || query.response_type !== 'code' || redirect === null || redirect.hostname !== '127.0.0.1'
      || redirect.pathname !== '/callback' || query.code_challenge_method !== 'S256' || query.code_challenge?.length !== 43
      || (query.state ?? '') === '' || !validResource || !knownScopes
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
    oauthError(response, 400, 'unsupported_grant_type');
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

  const me = (response: ServerResponse, request: IncomingMessage, path: string): void => {
    const bearer = /^Bearer (tkat_\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    const family = bearer === undefined ? undefined : accessTokens.get(bearer);
    if (family === undefined || family.revoked) {
      json(response, 401, toProblem(unauthorized('Sign in first'), { instance: path, requestId: 'req-mock' }));
      return;
    }
    json(response, 200, { ok: true, data: ME });
  };

  const httpServer = createServer((request, response) => {
    void readForm(request).then((form) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const query = Object.fromEntries(url.searchParams);
      server.seen.push({ method: request.method ?? '', path: url.pathname, authorization: request.headers.authorization, form, query });
      if (url.pathname === '/.well-known/oauth-authorization-server' && !options.dormant) {
        const issuer = options.advertisedIssuer ?? origin;
        json(response, 200, {
          issuer,
          authorization_endpoint: `${issuer}/oauth/authorize`,
          token_endpoint: `${issuer}/oauth/token`,
          revocation_endpoint: `${issuer}/oauth/revoke`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          scopes_supported: [...API_TOKEN_SCOPES],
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
      if (url.pathname === '/oauth/revoke' && request.method === 'POST' && !options.dormant) {
        revoke(response, form);
        return;
      }
      if (url.pathname === '/api/me') {
        me(response, request, url.pathname);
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
    issueGrant: () => {
      const pair = issuePair({ revoked: false, scope: 'tasks:read projects:read' });
      return { accessToken: pair.access_token, refreshToken: pair.refresh_token };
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
