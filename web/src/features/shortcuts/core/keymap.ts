import { availableShortcuts, MOD_KEY, type ShortcutBinding, type ShortcutId, type ShortcutScope } from '@taskoid/domain';

export const SEQUENCE_TIMEOUT_MS = 1000;

export interface KeyPress {
  readonly key: string;
  readonly meta: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly repeat: boolean;
  readonly composing: boolean;
  readonly typing: boolean;
  readonly at: number;
  readonly mac: boolean;
}

export interface PendingSequence {
  readonly keys: readonly string[];
  readonly at: number;
}

export type KeyResolution =
  | { readonly kind: 'matched'; readonly id: ShortcutId }
  | { readonly kind: 'pending'; readonly pending: PendingSequence }
  | { readonly kind: 'ignored' };

const NAMED_KEYS: ReadonlySet<string> = new Set(['Enter', 'Backspace', 'Delete', 'F6']);

const FIELD_KEYS: ReadonlySet<string> = new Set(['F6']);

const isLetter = (key: string) => key.length === 1 && key.toLowerCase() !== key.toUpperCase();

export const chordOf = (press: KeyPress): string | null => {
  const mod = press.mac ? press.meta : press.ctrl;
  const other = press.mac ? press.ctrl : press.meta;
  if (press.composing || press.alt || other) return null;
  if (isLetter(press.key)) {
    if (press.shift) return null;
    const letter = press.key.toLowerCase();
    return mod ? `${MOD_KEY}+${letter}` : letter;
  }
  if (NAMED_KEYS.has(press.key)) return mod || press.shift ? null : press.key;
  if (press.key.length === 1 && !mod) return press.key;
  return null;
};

const startsWith = (sequence: readonly string[], prefix: readonly string[]) =>
  prefix.length <= sequence.length && prefix.every((key, index) => sequence[index] === key);

const inScope = (binding: ShortcutBinding, scopes: readonly ShortcutScope[]) => binding.scopes.some((scope) => scopes.includes(scope));

const lookup = (sequence: readonly string[], bindings: readonly ShortcutBinding[]) => {
  const exact = bindings.find((binding) => binding.keys.some((keys) => keys.length === sequence.length && startsWith(keys, sequence)));
  const longer = bindings.some((binding) => binding.keys.some((keys) => keys.length > sequence.length && startsWith(keys, sequence)));
  return { exact, longer };
};

export const resolveKey = (
  pending: PendingSequence | null,
  press: KeyPress,
  scopes: readonly ShortcutScope[],
  bindings: readonly ShortcutBinding[] = availableShortcuts(),
): KeyResolution => {
  const chord = chordOf(press);
  const modChord = chord?.startsWith(`${MOD_KEY}+`) === true;
  if (chord === null || (press.typing && !modChord && !FIELD_KEYS.has(chord))) return { kind: 'ignored' };
  const live = pending !== null && press.at - pending.at <= SEQUENCE_TIMEOUT_MS ? pending.keys : [];
  const scoped = bindings.filter((binding) => inScope(binding, scopes));
  const resolve = (sequence: readonly string[]): KeyResolution => {
    const { exact, longer } = lookup(sequence, scoped);
    if (exact !== undefined) return press.repeat && exact.repeats !== true ? { kind: 'ignored' } : { kind: 'matched', id: exact.id };
    if (longer && !press.repeat) return { kind: 'pending', pending: { keys: sequence, at: press.at } };
    return { kind: 'ignored' };
  };
  const resolved = resolve([...live, chord]);
  return resolved.kind === 'ignored' && live.length > 0 && modChord ? resolve([chord]) : resolved;
};
