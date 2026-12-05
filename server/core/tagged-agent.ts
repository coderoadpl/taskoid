import { z } from 'zod';
import { tailscaleWriteAttributionSchema } from '@taskoid/contract';
import type { TailnetPeer } from './tailnet-peer-port.js';

const tagSchema = z.string().regex(/^tag:[A-Za-z][A-Za-z0-9-]{0,127}$/);
const pairSchema = z.tuple([tagSchema, tailscaleWriteAttributionSchema.shape.host]);
export const taggedAgentsSchema = z.string().optional()
  .transform((raw) => raw ? raw.split(',').map((entry) => entry.split('=')) : [])
  .pipe(z.array(pairSchema).max(64))
  .superRefine((entries, ctx) => {
    const tags = new Set<string>();
    const labels = new Set<string>();
    for (const [tag, label] of entries) {
      if (tags.has(tag)) ctx.addIssue({ code: 'custom', message: 'Duplicate Tailscale tag' });
      if (labels.has(label)) ctx.addIssue({ code: 'custom', message: 'Duplicate Tailscale host label' });
      tags.add(tag);
      labels.add(label);
    }
  })
  .transform((entries) => new Map(entries));

export const decideTaggedAgent = (
  agents: ReadonlyMap<string, string>, tailnetSuffix: string, peer: Extract<TailnetPeer, { kind: 'tagged' }>,
) => {
  const suffix = `.${tailnetSuffix}.`;
  if (peer.sharer || !peer.name.endsWith(suffix) || peer.name.length <= suffix.length) return { deny: 'unauthorized' } as const;
  const labels = new Set(peer.tags.flatMap((tag) => {
    const label = agents.get(tag);
    return label === undefined ? [] : [label];
  }));
  if (labels.size > 1) return { deny: 'ambiguous' } as const;
  const label = labels.values().next().value;
  return label === undefined ? { deny: 'unauthorized' } as const : { ok: label };
};
