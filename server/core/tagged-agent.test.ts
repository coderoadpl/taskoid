import { describe, expect, it } from 'vitest';
import type { TailnetPeer } from './tailnet-peer-port.js';
import { decideTaggedAgent, taggedAgentsSchema } from './tagged-agent.js';

const agents = new Map([['tag:One', 'one'], ['tag:two', 'two']]);
const tailnet = 'example-tailnet.ts.net';
const peer: Extract<TailnetPeer, { kind: 'tagged' }> = {
  kind: 'tagged', name: `untrusted-hostname.${tailnet}.`, tags: ['tag:One'], sharer: false, stableId: 'nFixture',
};

const entries = (count: number) => Array.from({ length: count }, (_, n) => `tag:host-${n}=Host-${n}`).join(',');

describe('Tailscale tagged-agent configuration', () => {
  it('maps tags to exact host labels, including case', () => {
    expect(taggedAgentsSchema.parse('tag:One=one,tag:two=two')).toEqual(agents);
    expect(taggedAgentsSchema.parse('tag:One=Mixed.Case_1')).toEqual(new Map([['tag:One', 'Mixed.Case_1']]));
  });

  it('disables the feature when unset or empty', () => {
    expect(taggedAgentsSchema.parse(undefined).size).toBe(0);
    expect(taggedAgentsSchema.parse('').size).toBe(0);
  });

  it.each([
    'tag:One=one,tag:One=two', 'tag:One=one,tag:two=one', 'tag:1tag=one', 'tag:one_two=one', 'one=One',
    'tag:One=-bad', 'tag:One=bad host', 'tag:One=', 'tag:One=one=two', 'tag:One=one,',
    `tag:${'a'.repeat(129)}=one`, `tag:One=${'a'.repeat(256)}`,
  ])('rejects invalid mappings (%s)', (raw) => {
    expect(taggedAgentsSchema.safeParse(raw).success).toBe(false);
  });

  it('allows at most 64 entries', () => {
    expect(taggedAgentsSchema.parse(entries(64)).size).toBe(64);
    expect(taggedAgentsSchema.safeParse(entries(65)).success).toBe(false);
  });
});

describe('Tailscale tagged-agent decision', () => {
  it('binds by exact tag rather than by a peer hostname or non-listed tags', () => {
    expect(decideTaggedAgent(agents, tailnet, peer)).toEqual({ ok: 'one' });
    expect(decideTaggedAgent(agents, tailnet, { ...peer, tags: ['tag:One', 'tag:extra', 'tag:One'] })).toEqual({ ok: 'one' });
  });

  it('refuses different matching labels', () => {
    expect(decideTaggedAgent(agents, tailnet, { ...peer, tags: ['tag:One', 'tag:two'] })).toEqual({ deny: 'ambiguous' });
  });

  it.each([
    { tags: ['tag:unknown'] }, { tags: ['tag:one'] }, { sharer: true },
    { name: 'host.foreign-tailnet.ts.net.' }, { name: `host.not-${tailnet}.` }, { name: `host.${tailnet}` }, { name: `.${tailnet}.` },
  ])('refuses a peer that is not eligible (%j)', (overrides) => {
    expect(decideTaggedAgent(agents, tailnet, { ...peer, ...overrides })).toEqual({ deny: 'unauthorized' });
  });
});
