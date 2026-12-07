export type SensitiveContentMatch = 'amount' | 'iban' | 'pesel' | 'nip' | 'regon' | 'email' | 'phone' | 'deny_term';

const BEFORE_NUMBER = String.raw`(?<![\p{L}\p{N}_./#:=@+\-])`;
const AFTER_NUMBER = String.raw`(?![\p{L}\p{N}_]|[.\-/:][\p{L}\p{N}])`;
const standalone = (body: string) => new RegExp(`${BEFORE_NUMBER}${body}${AFTER_NUMBER}`, 'gu');

const MONEY = String.raw`\d{1,3}(?:[  .,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const AMOUNT_SUFFIX = new RegExp(`${BEFORE_NUMBER}(?:${MONEY})\\s?(?:PLN|zł|zl|EUR|€|USD|\\$|GBP|£|CHF)(?![\\p{L}\\p{N}_])`, 'iu');
const AMOUNT_PREFIX = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:PLN|EUR|USD|GBP|CHF|€|\$(?!\d(?!\d|[.,]\d))|£)\s?(?:${MONEY})(?![\p{L}\p{N}_])`, 'iu');
const IBAN_COMPACT = /(?<![\p{L}\p{N}_])[A-Z]{2}\d{2}[A-Z0-9]{11,30}(?![\p{L}\p{N}_])/gu;
const IBAN_GROUPED = /(?<![\p{L}\p{N}_])[A-Z]{2}\d{2}(?:[ -][A-Z0-9]{4}){2,7}(?:[ -][A-Z0-9]{1,3})?(?![\p{L}\p{N}_])/gu;
const PESEL = standalone(String.raw`(\d{11})`);
const NIP_DASHED = String.raw`\d{3}-\d{3}-\d{2}-\d{2}|\d{3}-\d{2}-\d{2}-\d{3}`;
const NIP_MARKED = standalone(String.raw`(?:PL\s?(\d{10}|${NIP_DASHED})|(${NIP_DASHED}))`);
const NIP_BARE = standalone(String.raw`(\d{10})`);
const REGON = standalone(String.raw`(\d{14}|\d{9})`);
const EMAIL = /(?<![\p{L}\p{N}._%+\-/])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?![\p{L}\p{N}-]|:[^\s])/u;
const PHONE_INTERNATIONAL = /(?<![\p{L}\p{N}_+])\+\d{1,3}(?:[\s-]?\d){6,14}(?![\p{L}\p{N}_])/u;
const PHONE_DASHED = standalone(String.raw`\d{3}-\d{3}-\d{3}`);
const PHONE_SPACED = standalone(String.raw`\d{3}[-\s]\d{3}[-\s]\d{3}`);

const keyword = (words: string) => new RegExp(`(?<!\\p{L})(?:${words})(?!\\p{L})`, 'iu');
const PHONE_KEYWORD = keyword(String.raw`tel|tel(?:efon|ephone)\p{L}*|phone\p{L}*|mobile|mob|kom|kom[óo]rk\p{L}*|gsm|cell|fax|sms|whatsapp`);
const NIP_KEYWORD = keyword('nip');
const REGON_KEYWORD = keyword('regon');
const KEYWORD_BEFORE = 40;
const KEYWORD_AFTER = 20;

const digitsOf = (value: string) => [...value.replace(/\D/gu, '')].map(Number);
const weighted = (digits: readonly number[], weights: readonly number[]) => weights.reduce((sum, weight, index) => sum + weight * (digits[index] ?? 0), 0);
const allSame = (digits: readonly number[]) => digits.every((digit) => digit === digits[0]);

const ibanValid = (compact: string) => {
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let remainder = 0;
  for (const char of rearranged) {
    const value = /\d/u.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
};

const PESEL_CENTURIES: readonly [number, number][] = [[80, 1800], [0, 1900], [20, 2000], [40, 2100], [60, 2200]];
const peselValid = (value: string) => {
  const digits = digitsOf(value);
  const check = (10 - (weighted(digits, [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]) % 10)) % 10;
  if (check !== digits[10] || allSame(digits)) return false;
  const encodedMonth = Number(value.slice(2, 4));
  const century = PESEL_CENTURIES.find(([offset]) => encodedMonth > offset && encodedMonth <= offset + 12);
  if (!century) return false;
  const [offset, base] = century;
  const year = base + Number(value.slice(0, 2));
  const month = encodedMonth - offset;
  const day = Number(value.slice(4, 6));
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

const nipValid = (value: string) => {
  const digits = digitsOf(value);
  const check = weighted(digits, [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11;
  return digits.length === 10 && check !== 10 && check === digits[9] && digits[0] !== 0 && !allSame(digits);
};

const regonCheck = (digits: readonly number[], weights: readonly number[]) => (weighted(digits, weights) % 11) % 10;
const regonValid = (value: string) => {
  const digits = digitsOf(value);
  if (allSame(digits)) return false;
  const short = regonCheck(digits, [8, 9, 2, 3, 4, 5, 6, 7]) === digits[8];
  return digits.length === 9 ? short : short && regonCheck(digits, [2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8]) === digits[13];
};

const captures = (pattern: RegExp, text: string) => [...text.matchAll(pattern)].map((match) => match[1] ?? match[2] ?? match[0]);
const capturesNear = (pattern: RegExp, near: RegExp, text: string) => [...text.matchAll(pattern)]
  .filter((match) => near.test(text.slice(Math.max(0, match.index - KEYWORD_BEFORE), match.index + match[0].length + KEYWORD_AFTER)))
  .map((match) => match[1] ?? match[0]);

const groupedIbanValid = (candidate: string) => {
  const groups = candidate.split(/[ -]/u);
  return groups.some((_, index) => index >= 3 && ibanValid(groups.slice(0, index + 1).join('')));
};

const DETECTORS: readonly [SensitiveContentMatch, (text: string) => boolean][] = [
  ['amount', (text) => AMOUNT_SUFFIX.test(text) || AMOUNT_PREFIX.test(text)],
  ['iban', (text) => captures(IBAN_COMPACT, text).some(ibanValid) || captures(IBAN_GROUPED, text).some(groupedIbanValid)],
  ['pesel', (text) => captures(PESEL, text).some(peselValid)],
  ['nip', (text) => captures(NIP_MARKED, text).some(nipValid) || capturesNear(NIP_BARE, NIP_KEYWORD, text).some(nipValid)],
  ['regon', (text) => capturesNear(REGON, REGON_KEYWORD, text).some(regonValid)],
  ['email', (text) => EMAIL.test(text)],
  ['phone', (text) => PHONE_INTERNATIONAL.test(text) || captures(PHONE_DASHED, text).length > 0 || capturesNear(PHONE_SPACED, PHONE_KEYWORD, text).length > 0],
];

export const detectSensitiveContent = (texts: readonly string[], denyTerms: readonly string[] = []): SensitiveContentMatch[] => {
  const terms = denyTerms.map((term) => term.trim().toLowerCase()).filter((term) => term.length > 0);
  const found = new Set<SensitiveContentMatch>();
  for (const text of texts) {
    for (const [name, detect] of DETECTORS) {
      if (!found.has(name) && detect(text)) found.add(name);
    }
    const lower = text.toLowerCase();
    if (terms.some((term) => lower.includes(term))) found.add('deny_term');
  }
  return [...found].sort();
};
