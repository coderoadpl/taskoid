import { describe, expect, it } from 'vitest';
import { detectSensitiveContent } from './sensitive-content.js';

describe('detectSensitiveContent', () => {
  it.each([
    ['Invoice for 1 250,00 zł', 'amount'],
    ['Paid $1,200.50 upfront', 'amount'],
    ['Budget: EUR 300', 'amount'],
    ['Wire to PL61 1090 1014 0000 0712 1981 2874 today', 'iban'],
    ['DE89370400440532013000', 'iban'],
    ['GB82 WEST 1234 5698 7654 32', 'iban'],
    ['PESEL 44051401359.', 'pesel'],
    ['NIP: PL 1234563218', 'nip'],
    ['NIP 123-456-32-18', 'nip'],
    ['123-456-32-18', 'nip'],
    ['NIP firmy: 1234563218', 'nip'],
    ['REGON 123456785', 'regon'],
    ['REGON 12345678512347', 'regon'],
    ['Write to jan.kowalski@example.com', 'email'],
    ['mailto:jan@firma.pl', 'email'],
    ['Call +48 600 700 800', 'phone'],
    ['Call 600-700-800', 'phone'],
    ['tel. 600 700 800', 'phone'],
    ['600 700 800 (komórka)', 'phone'],
    ['Paid $10 upfront', 'amount'],
    ['Paid $5.50 upfront', 'amount'],
  ] as const)('flags %j as %s', (text, detector) => {
    expect(detectSensitiveContent([text])).toContain(detector);
  });

  it.each([
    '019b0000-0000-7000-8000-000000000001',
    '019B0000-0000-7000-8000-0000000000A1',
    '50c8ffe0123456789012345678901234567890ab',
    '1234567890123456789012345678901234567890',
    'b315bfd0d7f0e82091db849e4fd5baf5cea932c0',
    '2026-12-07T10:00:00.000Z and 2026-12-07T10:00:00+01:00 and 20261207T100000Z',
    'https://github.com/coderoadpl/taskoid/pull/53',
    'https://github.com/coderoadpl/taskoid/pull/12345678901',
    'git@github.com:coderoadpl/taskoid.git',
    'ssh://git@github.com/coderoadpl/taskoid.git',
    'Ran 4 tests in 12.5s, 90.69% statements, PR #53 merged',
    'PL61 1090 1014 0000 0712 1981 2875',
    '44051401358',
    '1234563219',
    '123456786',
    'v1.2.3 and node 24.11.1',
    'echo $1, $2 and $0',
    "awk '{print $1}' && echo ${HOME} $\"x\" $'y' $`z`",
    'Build 600 700 800 finished',
    'Order 1234563218 shipped',
    'Batch 123456785 queued',
    'Batch 12345678512347 queued',
  ])('never flags %j', (text) => {
    expect(detectSensitiveContent([text])).toEqual([]);
  });

  it('matches deny terms case-insensitively and returns unique sorted names without the matched text', () => {
    const matched = detectSensitiveContent(['Client ACME Corp owes 500 PLN', 'ping jan@acme.pl', 'acme again'], ['acme corp', ' ', '']);
    expect(matched).toEqual(['amount', 'deny_term', 'email']);
    expect(JSON.stringify(matched)).not.toContain('500');
  });

  it('returns nothing for empty input', () => {
    expect(detectSensitiveContent([])).toEqual([]);
    expect(detectSensitiveContent([''], [])).toEqual([]);
  });
});
