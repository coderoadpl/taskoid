export interface FuzzyMatch {
  readonly score: number;
  readonly indices: readonly number[];
}

const EXTRA_FOLDS: Readonly<Record<string, string>> = { ł: 'l', đ: 'd', ø: 'o', ß: 's' };

const foldChar = (char: string) => {
  const lower = char.toLowerCase();
  return EXTRA_FOLDS[lower] ?? lower.normalize('NFD').replace(/\p{M}/gu, '').charAt(0);
};

const fold = (text: string) => [...text].map(foldChar);

const isWordStart = (chars: readonly string[], index: number) => index === 0 || /[\s\-_·./#:]/u.test(chars[index - 1] ?? ' ');

const CONTIGUOUS = 100;
const WORD_START = 30;
const ADJACENT = 10;

const fits = (hay: readonly string[], needle: readonly string[], from: number) => {
  let at = from;
  for (const char of needle) {
    at = hay.indexOf(char, at) + 1;
    if (at === 0) return false;
  }
  return true;
};

export const fuzzyMatch = (query: string, text: string): FuzzyMatch | null => {
  const spaced = fold(query.trim().replace(/\s+/gu, ' '));
  const needle = spaced.filter((char) => char !== ' ');
  if (needle.length === 0) return { score: 0, indices: [] };
  const hay = fold(text);
  const joined = hay.join('');
  const at = hay.length === joined.length ? joined.indexOf(spaced.join('')) : -1;
  if (at >= 0) {
    const indices = spaced.flatMap((char, offset) => (char === ' ' ? [] : [at + offset]));
    return { score: CONTIGUOUS + (isWordStart(hay, at) ? WORD_START : 0) - at / 100, indices };
  }
  const indices: number[] = [];
  let score = 0;
  let from = 0;
  for (const [position, char] of needle.entries()) {
    const rest = needle.slice(position + 1);
    let found = -1;
    for (let index = from; index < hay.length; index += 1) {
      if (hay[index] !== char) continue;
      if (found < 0) found = index;
      if (isWordStart(hay, index) && fits(hay, rest, index + 1)) {
        found = index;
        break;
      }
    }
    if (found < 0) return null;
    const previous = indices.at(-1);
    score += (isWordStart(hay, found) ? WORD_START / 3 : 0) + (previous !== undefined && found === previous + 1 ? ADJACENT : 0) - found / 100;
    indices.push(found);
    from = found + 1;
  }
  return { score, indices };
};

export interface Ranked<T> {
  readonly item: T;
  readonly match: FuzzyMatch;
  readonly field: number;
}

const bestField = (query: string, texts: readonly string[]) => {
  let best: { match: FuzzyMatch; field: number } | null = null;
  for (const [field, text] of texts.entries()) {
    const match = fuzzyMatch(query, text);
    if (match !== null && (best === null || match.score > best.match.score)) best = { match, field };
  }
  return best;
};

export const rankByFuzzy = <T>(items: readonly T[], query: string, fields: (item: T) => readonly string[]): readonly Ranked<T>[] =>
  items
    .flatMap((item, order) => {
      const best = bestField(query, fields(item));
      return best === null ? [] : [{ item, order, ...best }];
    })
    .sort((left, right) => right.match.score - left.match.score || left.order - right.order)
    .map(({ item, match, field }) => ({ item, match, field }));

export const rankGroups = <T extends { readonly group: string }>(items: readonly T[], query: string, fields: (item: T) => readonly string[], limit: number) =>
  [...new Set(items.map((item) => item.group))]
    .flatMap((group) => {
      const ranked = rankByFuzzy(items.filter((item) => item.group === group), query, fields).slice(0, limit);
      const best = ranked[0];
      return best === undefined ? [] : [{ group, best: best.match.score, items: ranked.map((entry) => entry.item) }];
    })
    .sort((left, right) => right.best - left.best)
    .map(({ group, items: ranked }) => ({ group, items: ranked }));
