export type TailnetPeer =
  | { kind: 'tagged'; name: string; tags: readonly string[]; sharer: boolean; stableId: string }
  | { kind: 'user'; login: string }
  | { kind: 'unknown' }
  | { kind: 'unavailable'; reason: string };

export interface TailnetPeerLookup {
  lookup(address: string): Promise<TailnetPeer>;
}
