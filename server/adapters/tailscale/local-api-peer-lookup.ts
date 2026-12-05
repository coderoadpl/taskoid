import { get, type IncomingMessage } from 'node:http';
import { z } from 'zod';
import type { TailnetPeer, TailnetPeerLookup } from '#core/tailnet-peer-port.js';

const MAX_WHOIS_BYTES = 64 * 1024;
const WHOIS_TIMEOUT_MS = 1000;
const whoIsSchema = z.object({
  Node: z.object({
    Name: z.string().min(1),
    Tags: z.array(z.string().min(1)).optional(),
    Sharer: z.number().nonnegative().refine(Number.isInteger).optional(),
    StableID: z.string().min(1),
  }),
  UserProfile: z.object({ LoginName: z.string().min(1) }),
});

const unavailable = (reason: string): TailnetPeer => ({ kind: 'unavailable', reason });

const parseWhoIs = (chunks: Buffer[]): TailnetPeer => {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const parsed = whoIsSchema.parse(JSON.parse(text));
    const { Name: name, Tags: tags, Sharer: sharer = 0, StableID: stableId } = parsed.Node;
    return tags?.length
      ? { kind: 'tagged', name, tags, sharer: sharer !== 0, stableId }
      : { kind: 'user', login: parsed.UserProfile.LoginName };
  } catch {
    return unavailable('Invalid LocalAPI WhoIs response');
  }
};

const consumeWhoIs = (response: IncomingMessage, resolve: (peer: TailnetPeer) => void) => {
  const status = response.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    resolve(status === 404 ? { kind: 'unknown' } : unavailable(`LocalAPI status ${status}`));
    response.destroy();
    return;
  }

  const chunks: Buffer[] = [];
  let length = 0;
  response.on('error', () => resolve(unavailable('Interrupted LocalAPI WhoIs response')));
  response.on('data', (chunk: Buffer) => {
    length += chunk.length;
    if (length > MAX_WHOIS_BYTES) {
      resolve(unavailable('LocalAPI WhoIs response exceeds 64 KiB'));
      response.destroy();
    } else {
      chunks.push(chunk);
    }
  });
  response.on('end', () => resolve(parseWhoIs(chunks)));
};

export const createLocalApiPeerLookup = (socketPath: string): TailnetPeerLookup => ({
  lookup: (address) => new Promise((resolve) => {
    const request = get({
      socketPath,
      path: `/localapi/v0/whois?addr=${encodeURIComponent(address)}`,
      headers: { Host: 'local-tailscaled.sock' },
      signal: AbortSignal.timeout(WHOIS_TIMEOUT_MS),
      agent: false,
    }, (response) => consumeWhoIs(response, resolve));
    request.on('error', () => resolve(unavailable('Cannot reach tailscaled LocalAPI')));
  }),
});
