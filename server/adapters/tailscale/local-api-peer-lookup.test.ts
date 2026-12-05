import { mkdtempSync, rmdirSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalApiPeerLookup } from './local-api-peer-lookup.js';

const node = { Name: 'fixture.example-tailnet.ts.net.', StableID: 'nFixture' };
const userResponse = { Node: node, UserProfile: { LoginName: 'user@example.test' } };
const taggedResponse = {
  Node: { ...node, Tags: ['tag:fixture'], Sharer: 748738739005915000 },
  UserProfile: { LoginName: 'tagged-devices' },
  CapMap: null,
};
const peerAddress = 'fd7a:115c:a1e0::12';
const dir = mkdtempSync(join(tmpdir(), 'to-'));
const socketPath = join(dir, 'w');
let handle: RequestListener = (_req, res) => res.writeHead(500).end();
const server = createServer((req, res) => handle(req, res));
const peers = createLocalApiPeerLookup(socketPath);

beforeAll(() => new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(socketPath, resolve);
}));

afterAll(async () => {
  server.closeAllConnections();
  if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  rmdirSync(dir);
});

const send = (status: number, body = '') => {
  handle = (_req, res) => res.writeHead(status).end(body);
  return peers.lookup(peerAddress);
};

describe('Tailscale LocalAPI peer lookup', () => {
  it('uses the Unix socket Host and encoded address without browser headers', async () => {
    let received: { method: string | undefined; url: string | undefined; host: string | undefined; origin: string | undefined; referer: string | undefined } | undefined;
    handle = (req, res) => {
      const { host, origin, referer } = req.headers;
      received = { method: req.method, url: req.url, host, origin, referer };
      res.end(JSON.stringify(taggedResponse));
    };
    expect(await peers.lookup(peerAddress)).toEqual({ kind: 'tagged', name: node.Name, tags: ['tag:fixture'], sharer: true, stableId: node.StableID });
    expect(received).toEqual({
      method: 'GET', url: '/localapi/v0/whois?addr=fd7a%3A115c%3Aa1e0%3A%3A12', host: 'local-tailscaled.sock', origin: undefined, referer: undefined,
    });
  });

  it('reads the unshared tagged shape and an untagged user', async () => {
    const tagged = { ...taggedResponse, Node: { ...node, Tags: ['tag:fixture'] } };
    expect(await send(200, JSON.stringify(tagged))).toMatchObject({ kind: 'tagged', sharer: false });
    expect(await send(200, JSON.stringify(userResponse))).toEqual({ kind: 'user', login: 'user@example.test' });
  });

  it('maps 404 to an unknown peer', async () => {
    expect(await send(404, 'no match for IP:port')).toEqual({ kind: 'unknown' });
  });

  it.each([302, 403, 500])('maps HTTP %s to unavailable', async (status) => {
    expect(await send(status)).toMatchObject({ kind: 'unavailable' });
  });

  it.each(['{', '{"Node":{}}', JSON.stringify({ UserProfile: userResponse.UserProfile })])('rejects invalid WhoIs JSON (%s)', async (body) => {
    expect(await send(200, body)).toMatchObject({ kind: 'unavailable' });
  });

  it('rejects a response exceeding 64 KiB', async () => {
    const body = JSON.stringify({ ...userResponse, Extra: 'x'.repeat(64 * 1024) });
    expect(await send(200, body)).toMatchObject({ kind: 'unavailable', reason: expect.stringContaining('64 KiB') });
  });

  it('bounds time spent waiting for a stalled response body', async () => {
    handle = (_req, res) => { res.writeHead(200).write('{'); };
    expect(await peers.lookup(peerAddress)).toMatchObject({ kind: 'unavailable' });
  });

  it('fails closed when the socket is missing', async () => {
    expect(await createLocalApiPeerLookup(join(dir, 'missing')).lookup(peerAddress)).toMatchObject({ kind: 'unavailable' });
  });
});
