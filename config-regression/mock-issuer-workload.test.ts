import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { togetherRedirectUri } from '../server/adapters/auth/together-plugin.js';
import { createUpstreamOidc } from '../server/adapters/auth/upstream-oidc.js';

const repoRoot = resolve(import.meta.dirname, '..');
const HOST = 'rehearsal.example.test';
const APP = `https://${HOST}`;
const ISSUER = `${APP}/taskoid-issuer`;
const CLIENT = { clientId: 'taskoid-rehearsal', clientSecret: 'throwaway' };
const portsSchema = z.object({ listening: z.object({ http: z.number(), tls: z.number(), control: z.number() }) });

describe('test-1 mock issuer workload', () => {
  const mount = mkdtempSync(join(tmpdir(), 'taskoid-mock-issuer-'));
  const certFile = join(mount, 'tls.crt');
  const keyFile = join(mount, 'tls.key');
  let workload: ChildProcess;
  let ports: z.infer<typeof portsSchema>['listening'];

  beforeAll(async () => {
    copyFileSync(join(repoRoot, 'ops/k8s/overlays/test-1/stack/mock-issuer.mjs'), join(mount, 'mock-issuer.mjs'));
    copyFileSync(join(repoRoot, 'scripts/mock-oidc-issuer.ts'), join(mount, 'mock-oidc-issuer.ts'));
    const certificate = spawnSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${HOST}`,
      '-addext', `subjectAltName=DNS:${HOST}`, '-keyout', keyFile, '-out', certFile,
    ], { encoding: 'utf8' });
    if (certificate.status !== 0) throw new Error(`openssl failed: ${certificate.stderr}`);
    const child = spawn(process.execPath, [join(mount, 'mock-issuer.mjs')], {
      env: {
        APP_BASE_URL: APP,
        TOGETHER_OIDC_ISSUER: ISSUER,
        TOGETHER_OIDC_CLIENT_ID: CLIENT.clientId,
        TOGETHER_OIDC_CLIENT_SECRET: CLIENT.clientSecret,
        TOGETHER_OIDC_OWNER_SUBJECT: 'rehearsal-owner',
        MOCK_ISSUER_HTTP_PORT: '0',
        MOCK_ISSUER_TLS_PORT: '0',
        MOCK_ISSUER_CONTROL_PORT: '0',
        MOCK_ISSUER_TLS_CERT_FILE: certFile,
        MOCK_ISSUER_TLS_KEY_FILE: keyFile,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    workload = child;
    const [line] = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(([code]) => Promise.reject(new Error(`the mock issuer exited with ${String(code)}`))),
    ]);
    ports = portsSchema.parse(JSON.parse(String(line))).listening;
  }, 30_000);

  afterAll(() => {
    workload.kill();
    rmSync(mount, { recursive: true, force: true });
  });

  const throughIngress = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const target = new URL(url instanceof Request ? url.url : url);
    return fetch(`http://127.0.0.1:${ports.http}${target.pathname}${target.search}`, { ...init, redirect: 'manual' });
  };

  const setState = async (state: string): Promise<number> =>
    (await fetch(`http://127.0.0.1:${ports.control}/state`, { method: 'PUT', body: state })).status;

  const signIn = async () => {
    const upstream = createUpstreamOidc({
      ...CLIENT, issuer: ISSUER, redirectUri: togetherRedirectUri(APP), insecureIssuerAllowed: false, fetch: throughIngress,
    });
    const started = await upstream.begin();
    if (!started.ok) return started;
    const callback = (await throughIngress(started.value.authorizationUrl)).headers.get('location') ?? '';
    expect(callback.startsWith(togetherRedirectUri(APP))).toBe(true);
    return upstream.complete(new URL(callback).searchParams, started.value.transaction);
  };

  it('signs the configured owner in and answers the kubelet probe', async () => {
    expect(await signIn()).toMatchObject({ ok: true, value: { issuer: ISSUER, subject: 'rehearsal-owner' } });
    expect((await throughIngress(`${APP}/healthz`)).status).toBe(204);
  });

  it('serves the same issuer over TLS inside the pod', async () => {
    const status = await new Promise<number | undefined>((done, fail) => {
      get({
        host: '127.0.0.1', port: ports.tls, servername: HOST, ca: readFileSync(certFile),
        path: '/taskoid-issuer/.well-known/openid-configuration',
      }, (response) => {
        response.resume();
        done(response.statusCode);
      }).on('error', fail);
    });
    expect(status).toBe(200);
  });

  it('switches subjects and faults on the control listener, each write replacing the last', async () => {
    expect(await setState('{"subject":"someone-else"}')).toBe(204);
    expect(await signIn()).toMatchObject({ ok: true, value: { subject: 'someone-else' } });
    expect(await setState('{"faults":{"tokenError":"invalid_grant"}}')).toBe(204);
    expect(await signIn()).toMatchObject({ ok: false, error: { details: { reason: 'token_invalid_grant' } } });
    expect(await setState('{"claims":{"aud":"another-client"}}')).toBe(204);
    expect(await signIn()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(await setState('not json')).toBe(400);
    expect(await setState('{"rotateSigningKey":true}')).toBe(204);
    expect(await signIn()).toMatchObject({ ok: true, value: { subject: 'rehearsal-owner' } });
  });

  it('keeps the control endpoint off the published listener', async () => {
    expect((await throughIngress(`${APP}/state`, { method: 'PUT', body: '{}' })).status).toBe(404);
    expect((await throughIngress(`${ISSUER}/state`, { method: 'PUT', body: '{}' })).status).toBe(404);
  });
});
