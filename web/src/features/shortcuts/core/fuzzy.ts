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

/** Ranks `text` against `query`: a contiguous hit beats a scattered one, word starts and early hits score higher; null when `query` is not a subsequence. */
export const fuzzyMatch = (query: string, text: string): FuzzyMatch | null => {
  const needle = fold(query.trim()).filter((char) => char !== ' ');
  if (needle.length === 0) return { score: 0, indices: [] };
  const hay = fold(text);
  const joined = hay.join('');
  const flat = needle.join('');
  const at = hay.length === joined.length ? joined.indexOf(flat) : -1;
  if (at >= 0) {
    return { score: CONTIGUOUS + (isWordStart(hay, at) ? WORD_START : 0) - at / 100, indices: needle.map((_, offset) => at + offset) };
  }
  const indices: number[] = [];
  let score = 0;
  let from = 0;
  for (const char of needle) {
    let found = -1;
    for (let index = from; index < hay.length; index += 1) {
      if (hay[index] !== char) continue;
      if (found < 0) found = index;
      if (isWordStart(hay, index)) {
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

/** Keeps the items whose best field matches `query`, best first; ties keep the input order. */
export const rankByFuzzy = <T>(items: readonly T[], query: string, fields: (item: T) => readonly string[]): readonly Ranked<T>[] =>
  items
    .flatMap((item, order) => {
      const best = bestField(query, fields(item));
      return best === null ? [] : [{ item, order, ...best }];
    })
    .sort((left, right) => right.match.score - left.match.score || left.order - right.order)
    .map(({ item, match, field }) => ({ item, match, field }));
