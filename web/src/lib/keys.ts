export type Platform = 'mac' | 'other';

export const platformOf = (userAgent: string): Platform => (/Mac|iPhone|iPad|iPod/u.test(userAgent) ? 'mac' : 'other');

export type KeyGlyph = 'enter' | 'backspace' | 'command' | 'shift' | 'option' | 'arrowLeft' | 'arrowRight';

export type CapPart = { readonly text: string } | { readonly glyph: KeyGlyph; readonly label: string };

const NAMED: Readonly<Record<string, CapPart>> = {
  Enter: { glyph: 'enter', label: 'Enter' },
  Backspace: { glyph: 'backspace', label: 'Backspace' },
  ArrowLeft: { glyph: 'arrowLeft', label: 'Left' },
  ArrowRight: { glyph: 'arrowRight', label: 'Right' },
  Delete: { text: 'Del' },
  Escape: { text: 'Esc' },
  ArrowUp: { text: '↑' },
  ArrowDown: { text: '↓' },
};

const MODIFIERS: Readonly<Record<string, Readonly<Record<Platform, CapPart>>>> = {
  mod: { mac: { glyph: 'command', label: 'Command' }, other: { text: 'Ctrl' } },
  shift: { mac: { glyph: 'shift', label: 'Shift' }, other: { text: 'Shift' } },
  alt: { mac: { glyph: 'option', label: 'Option' }, other: { text: 'Alt' } },
};

const partOf = (part: string, platform: Platform): CapPart =>
  MODIFIERS[part]?.[platform] ?? NAMED[part] ?? { text: part.length === 1 ? part.toUpperCase() : part };

export const keyCaps = (keys: readonly string[], platform: Platform): readonly (readonly CapPart[])[] =>
  keys.map((key) => key.split('+').flatMap((part, index) => [
    ...(index > 0 && platform === 'other' ? [{ text: '+' }] : []),
    partOf(part, platform),
  ]));

const IME_PROCESSING = 229;

export const isComposing = (event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) => event.isComposing || event.keyCode === IME_PROCESSING;

const NON_TEXT_INPUTS: ReadonlySet<string> = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || (target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type)));
