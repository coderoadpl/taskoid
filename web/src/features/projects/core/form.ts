export interface ProjectDraft {
  readonly name: string;
  readonly key: string;
  readonly keyEdited: boolean;
  readonly parentId: string | null;
  readonly color: string;
}

const KEY_PATTERN = /^[A-Z]{2,6}$/u;
const KEY_MAX = 6;
const FOLDED: Readonly<Record<string, string>> = { Ł: 'L', Ø: 'O', Đ: 'D', Æ: 'AE', Œ: 'OE' };

const asciiUpper = (value: string) =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[ŁØĐÆŒ]/gu, (letter) => FOLDED[letter] ?? '');

export const normalizeKey = (value: string) => asciiUpper(value).replace(/[^A-Z]/gu, '').slice(0, KEY_MAX);

const isValidKey = (key: string) => KEY_PATTERN.test(key);

const keyCandidates = (name: string) => {
  const words = asciiUpper(name).split(/[^A-Z]+/u).filter((word) => word.length > 0);
  const joined = words.join('');
  const initials = words.map((word) => word[0]).join('').slice(0, KEY_MAX);
  const prefixes = [4, 3, 5, 6, 2].map((length) => joined.slice(0, length));
  return [...(words.length > 1 ? [initials] : []), ...prefixes].filter(isValidKey);
};

export const suggestKey = (name: string, taken: ReadonlySet<string>) => {
  const candidates = keyCandidates(name);
  return candidates.find((candidate) => !taken.has(candidate)) ?? candidates[0] ?? '';
};

export const emptyDraft = (parentId: string | null): ProjectDraft => ({ name: '', key: '', keyEdited: false, parentId, color: 'blue' });

export const nameChanged = (draft: ProjectDraft, name: string, taken: ReadonlySet<string>): ProjectDraft =>
  ({ ...draft, name, key: draft.keyEdited ? draft.key : suggestKey(name, taken) });

export const keyChanged = (draft: ProjectDraft, key: string): ProjectDraft => ({ ...draft, key: normalizeKey(key), keyEdited: true });

export const canSubmit = (draft: ProjectDraft) => draft.name.trim().length > 0 && isValidKey(draft.key);

export const changedFields = (before: Omit<ProjectDraft, 'keyEdited'>, after: ProjectDraft) => ({
  ...(after.name.trim() === before.name ? {} : { name: after.name.trim() }),
  ...(after.key === before.key ? {} : { key: after.key }),
  ...(after.parentId === before.parentId ? {} : { parentId: after.parentId }),
  ...(after.color === before.color ? {} : { color: after.color }),
});
