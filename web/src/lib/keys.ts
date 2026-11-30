export type Platform = 'mac' | 'other';

export const platformOf = (userAgent: string): Platform => (/Mac|iPhone|iPad|iPod/u.test(userAgent) ? 'mac' : 'other');

const NAMED: Readonly<Record<string, string>> = { Enter: '↵', Backspace: '⌫', Delete: 'Del', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓' };

const capOf = (part: string, platform: Platform) => {
  if (part === 'mod') return platform === 'mac' ? '⌘' : 'Ctrl';
  return NAMED[part] ?? (part.length === 1 ? part.toUpperCase() : part);
};

export const keyCaps = (keys: readonly string[], platform: Platform): readonly string[] =>
  keys.map((key) => key.split('+').map((part) => capOf(part, platform)).join(platform === 'mac' ? '' : '+'));

export const keysText = (keys: readonly string[], platform: Platform) => keyCaps(keys, platform).join(' ');

const IME_PROCESSING = 229;

export const isComposing = (event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) => event.isComposing || event.keyCode === IME_PROCESSING;

const NON_TEXT_INPUTS: ReadonlySet<string> = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || (target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type)));
