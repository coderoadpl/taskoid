export type Platform = 'mac' | 'other';

export const platformOf = (userAgent: string): Platform => (/Mac|iPhone|iPad|iPod/u.test(userAgent) ? 'mac' : 'other');

const NAMED: Readonly<Record<string, string>> = { Enter: '↵', Backspace: '⌫', Delete: 'Del', Escape: 'Esc' };

const capOf = (part: string, platform: Platform) => {
  if (part === 'mod') return platform === 'mac' ? '⌘' : 'Ctrl';
  return NAMED[part] ?? (part.length === 1 ? part.toUpperCase() : part);
};

/** One cap per key typed in turn; the parts of a `mod+k` chord share a cap. */
export const keyCaps = (keys: readonly string[], platform: Platform): readonly string[] =>
  keys.map((key) => key.split('+').map((part) => capOf(part, platform)).join(platform === 'mac' ? '' : '+'));

export const keysText = (keys: readonly string[], platform: Platform) => keyCaps(keys, platform).join(' ');
