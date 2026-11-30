export interface VersionedOverlay<T> {
  values: Partial<T>;
  bases: Partial<Record<keyof T, number>>;
}

export const emptyOverlay = <T>(): VersionedOverlay<T> => ({ values: {}, bases: {} });

/** An optimistic value and the version it was edited against travel in one state, so a render never shows one without the other (#24). */
export const withSaved = <T>(overlay: VersionedOverlay<T>, fields: Partial<T>, keys: readonly (keyof T)[], base: number): VersionedOverlay<T> => {
  const bases = { ...overlay.bases };
  for (const key of keys) bases[key] = base;
  return { values: { ...overlay.values, ...fields }, bases };
};

/** Drops only the values a rejected write put there, so a later queued edit of the same field stays shown. */
export const withoutOwn = <T>(overlay: VersionedOverlay<T>, fields: Partial<T>, keys: readonly (keyof T)[]): VersionedOverlay<T> => {
  const kept = (key: keyof T) => !keys.includes(key) || !Object.is(overlay.values[key], fields[key]);
  const values: Partial<T> = {};
  const bases: Partial<Record<keyof T, number>> = {};
  for (const key in overlay.values) if (kept(key)) values[key] = overlay.values[key];
  for (const key in overlay.bases) if (kept(key)) bases[key] = overlay.bases[key];
  return { values, bases };
};

export const shownBase = <T>(overlay: VersionedOverlay<T>, field: keyof T, settled: number): number => overlay.bases[field] ?? settled;

export const followOwnWrites = (chain: ReadonlyMap<number, number>, base: number): number => {
  let current = base;
  for (let next = chain.get(current); next !== undefined; next = chain.get(current)) current = next;
  return current;
};

export const newerOf = <T extends { version: number }>(cached: T | undefined, confirmed: T): T =>
  cached !== undefined && cached.version >= confirmed.version ? cached : confirmed;
