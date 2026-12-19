import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

type PublishedAlg = 'RS256' | 'ES256';
type IdTokenAlg = PublishedAlg | 'HS256' | 'none';
type Claims = Record<string, unknown>;

export interface MockIssuerFaults {
  discoveryIssuer?: string;
  discoveryRedirect?: string;
  discoveryPaddingBytes?: number;
  endpointOverrides?: Readonly<Record<string, string>>;
  codeChallengeMethods?: readonly string[];
  tokenAuthMethods?: readonly string[];
  signingAlgs?: readonly string[];
  issParameterUnsupported?: boolean;
  issParameter?: string | null;
  authorizationError?: string;
  idTokenInCallback?: boolean;
  tokenError?: string;
  tokenChallenge?: boolean;
  tokenRedirect?: string;
  jwksRedirect?: string;
  idTokenAlg?: IdTokenAlg;
  idTokenKid?: string;
  signWithUnpublishedKey?: boolean;
  claims?: (claims: Claims) => Claims;
  delayMs?: number;
  unreachable?: boolean;
}

export interface MockIssuerOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface SigningKey {
  kid: string;
  alg: PublishedAlg;
  privateKey: KeyObject;
  publicJwk: Record<string, unknown>;
}

interface TokenRequest {
  authorization: string | null;
  form: URLSearchParams;
}

interface PendingCode {
  challenge: string;
  nonce: string | null;
  redirectUri: string;
  redeemed: boolean;
}

const encode = (value: string | Buffer): string => Buffer.from(value).toString('base64url');

const newSigningKey = (kid: string, alg: PublishedAlg): SigningKey => {
  const { privateKey, publicKey } =
    alg === 'RS256'
      ? generateKeyPairSync('rsa', { modulusLength: 2048 })
      : generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { kid, alg, privateKey, publicJwk: { ...publicKey.export({ format: 'jwk' }), kid, alg, use: 'sig' } };
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const oauthError = (error: string, status = 400): Response => json({ error }, status);

const clientRejected = (challenge: boolean): Response =>
  new Response(JSON.stringify({ error: 'invalid_client' }), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      ...(challenge ? { 'www-authenticate': 'Basic realm="mock-issuer"' } : {}),
    },
  });

const pause = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      },
      { once: true },
    );
  });

export const createMockOidcIssuer = (options: MockIssuerOptions) => {
  const base = new URL(options.issuer);
  const prefix = base.pathname === '/' ? '' : base.pathname;
  const endpoint = (path: string): string => `${base.origin}${prefix}${path}`;
  const codes = new Map<string, PendingCode>();
  let unpublishedKey: SigningKey | undefined;
  let keys: SigningKey[] = [newSigningKey('mock-1', 'RS256')];
  let generation = 1;

  const noFaults: MockIssuerFaults = {};
  const identity: Claims & { sub: string } = { sub: 'mock-subject' };
  const tokenRequests: TokenRequest[] = [];
  const issuedIdTokens: string[] = [];
  const issuedAccessTokens: string[] = [];
  const issuedCodes: string[] = [];

  const issuer = {
    issuer: options.issuer,
    faults: noFaults,
    identity,
    requests: { discovery: 0, authorization: 0, token: 0, jwks: 0 },
    tokenRequests,
    issuedIdTokens,
    issuedAccessTokens,
    issuedCodes,
    reset: (): void => {
      issuer.faults = {};
      issuer.requests = { discovery: 0, authorization: 0, token: 0, jwks: 0 };
      issuer.tokenRequests = [];
    },
    rotateSigningKey: (alg: PublishedAlg = 'RS256'): void => {
      generation += 1;
      keys = [newSigningKey(`mock-${generation}`, alg)];
    },
    fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      handle(new Request(input, init)),
    authorize: async (authorizationUrl: string): Promise<URL> => {
      const response = await handle(new Request(authorizationUrl));
      const location = response.headers.get('location');
      if (response.status !== 302 || location === null) {
        throw new Error(`Mock issuer refused the authorization request: ${await response.text()}`);
      }
      return new URL(location);
    },
  };

  const discoveryDocument = (): Claims => {
    const faults = issuer.faults;
    return {
      issuer: faults.discoveryIssuer ?? options.issuer,
      authorization_endpoint: endpoint('/authorize'),
      token_endpoint: endpoint('/token'),
      jwks_uri: endpoint('/jwks'),
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: faults.signingAlgs ?? ['RS256', 'ES256'],
      code_challenge_methods_supported: faults.codeChallengeMethods ?? ['S256'],
      token_endpoint_auth_methods_supported: faults.tokenAuthMethods ?? ['client_secret_basic'],
      authorization_response_iss_parameter_supported: faults.issParameterUnsupported !== true,
      ...faults.endpointOverrides,
      ...(faults.discoveryPaddingBytes === undefined ? {} : { padding: 'x'.repeat(faults.discoveryPaddingBytes) }),
    };
  };

  const authorization = (url: URL): Response => {
    const params = url.searchParams;
    const redirectUri = params.get('redirect_uri');
    const challenge = params.get('code_challenge');
    const state = params.get('state');
    if (
      params.get('response_type') !== 'code' ||
      params.get('client_id') !== options.clientId ||
      redirectUri !== options.redirectUri ||
      params.get('code_challenge_method') !== 'S256' ||
      challenge === null ||
      state === null ||
      !(params.get('scope') ?? '').split(' ').includes('openid')
    ) {
      return oauthError('invalid_request');
    }
    const callback = new URL(redirectUri);
    callback.searchParams.set('state', state);
    const faults = issuer.faults;
    if (faults.authorizationError !== undefined) {
      callback.searchParams.set('error', faults.authorizationError);
    } else {
      const code = randomBytes(24).toString('base64url');
      codes.set(code, { challenge, nonce: params.get('nonce'), redirectUri, redeemed: false });
      issuer.issuedCodes.push(code);
      callback.searchParams.set('code', code);
    }
    if (faults.idTokenInCallback === true) callback.searchParams.set('id_token', mintIdToken(params.get('nonce')));
    const issParameter = faults.issParameter === undefined ? options.issuer : faults.issParameter;
    if (issParameter !== null) callback.searchParams.set('iss', issParameter);
    return new Response(null, { status: 302, headers: { location: callback.toString() } });
  };

  const mintIdToken = (nonce: string | null): string => {
    const faults = issuer.faults;
    if (faults.signWithUnpublishedKey === true) unpublishedKey ??= newSigningKey('unpublished', 'RS256');
    const key = faults.signWithUnpublishedKey === true ? unpublishedKey : keys[0];
    if (key === undefined) throw new Error('Mock issuer has no signing key');
    const alg = faults.idTokenAlg ?? key.alg;
    const issuedAt = Math.floor(Date.now() / 1000);
    const baseline: Claims = {
      ...issuer.identity,
      iss: options.issuer,
      aud: options.clientId,
      iat: issuedAt,
      exp: issuedAt + 300,
      ...(nonce === null ? {} : { nonce }),
    };
    const claims = faults.claims === undefined ? baseline : faults.claims(baseline);
    const header = encode(JSON.stringify({ alg, typ: 'JWT', kid: faults.idTokenKid ?? key.kid }));
    const signingInput = `${header}.${encode(JSON.stringify(claims))}`;
    const signature = ((): string => {
      if (alg === 'none') return '';
      if (alg === 'HS256') return createHmac('sha256', options.clientSecret).update(signingInput).digest('base64url');
      return sign(
        'sha256',
        Buffer.from(signingInput),
        key.alg === 'ES256' ? { key: key.privateKey, dsaEncoding: 'ieee-p1363' } : key.privateKey,
      ).toString('base64url');
    })();
    const idToken = `${signingInput}.${signature}`;
    issuer.issuedIdTokens.push(idToken);
    return idToken;
  };

  const basicCredentials = (header: string | null): readonly string[] => {
    if (header === null || !header.startsWith('Basic ')) return [];
    return Buffer.from(header.slice('Basic '.length), 'base64')
      .toString('utf8')
      .split(':')
      .map((part) => decodeURIComponent(part.replaceAll('+', ' ')));
  };

  const clientAuthenticated = (request: Request, form: URLSearchParams): boolean => {
    const methods = issuer.faults.tokenAuthMethods ?? ['client_secret_basic'];
    const [basicId, basicSecret, ...extra] = basicCredentials(request.headers.get('authorization'));
    if (
      methods.includes('client_secret_basic') &&
      extra.length === 0 &&
      basicId === options.clientId &&
      basicSecret === options.clientSecret
    ) {
      return true;
    }
    return (
      methods.includes('client_secret_post') &&
      form.get('client_id') === options.clientId &&
      form.get('client_secret') === options.clientSecret
    );
  };

  const token = async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return oauthError('invalid_request', 405);
    const form = new URLSearchParams(await request.text());
    issuer.tokenRequests.push({ authorization: request.headers.get('authorization'), form });
    const faults = issuer.faults;
    if (faults.tokenError === 'invalid_client' || !clientAuthenticated(request, form)) {
      return clientRejected(faults.tokenChallenge === true);
    }
    if (faults.tokenError !== undefined) return oauthError(faults.tokenError);
    const pending = codes.get(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    if (
      form.get('grant_type') !== 'authorization_code' ||
      pending === undefined ||
      pending.redeemed ||
      pending.redirectUri !== form.get('redirect_uri') ||
      createHash('sha256').update(verifier).digest('base64url') !== pending.challenge
    ) {
      return oauthError('invalid_grant');
    }
    pending.redeemed = true;
    const accessToken = randomBytes(24).toString('base64url');
    issuer.issuedAccessTokens.push(accessToken);
    return json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 300,
      id_token: mintIdToken(pending.nonce),
    });
  };

  const redirect = (location: string): Response => new Response(null, { status: 302, headers: { location } });

  const handle = async (request: Request): Promise<Response> => {
    const faults = issuer.faults;
    if (faults.unreachable === true) throw new TypeError('fetch failed');
    if (faults.delayMs !== undefined) await pause(faults.delayMs, request.signal);
    const url = new URL(request.url);
    const path = url.origin === base.origin && url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
    if (path === '/.well-known/openid-configuration') {
      issuer.requests.discovery += 1;
      return faults.discoveryRedirect === undefined ? json(discoveryDocument()) : redirect(faults.discoveryRedirect);
    }
    if (path === '/authorize') {
      issuer.requests.authorization += 1;
      return authorization(url);
    }
    if (path === '/token') {
      issuer.requests.token += 1;
      return faults.tokenRedirect === undefined ? token(request) : redirect(faults.tokenRedirect);
    }
    if (path === '/jwks') {
      issuer.requests.jwks += 1;
      return faults.jwksRedirect === undefined
        ? json({ keys: keys.map((key) => key.publicJwk) })
        : redirect(faults.jwksRedirect);
    }
    return json({ error: 'not_found' }, 404);
  };

  return issuer;
};

export type MockOidcIssuer = ReturnType<typeof createMockOidcIssuer>;

export const readBody = (incoming: IncomingMessage): Promise<Buffer<ArrayBuffer>> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => resolve(Buffer.concat(chunks)));
    incoming.on('error', reject);
  });

export const serveFromIssuer = async (
  issuer: MockOidcIssuer,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === 'string') headers.set(name, value);
  }
  const method = incoming.method ?? 'GET';
  const body = await readBody(incoming);
  const response = await issuer.fetch(new URL(incoming.url ?? '/', issuer.issuer), {
    method,
    headers,
    ...(method === 'GET' || method === 'HEAD' ? {} : { body }),
  });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
};

export const startMockOidcIssuer = async (options: Omit<MockIssuerOptions, 'issuer'>) => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Mock issuer has no TCP address');
  const issuer = createMockOidcIssuer({ ...options, issuer: `http://127.0.0.1:${address.port}` });
  server.on('request', (incoming, outgoing) => {
    serveFromIssuer(issuer, incoming, outgoing).catch(() => {
      outgoing.destroy();
    });
  });
  return {
    issuer,
    close: (): Promise<void> =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};
