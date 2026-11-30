import { describe, expect, it } from 'vitest';

import { parseInline, parseMarkdown } from './markdown.js';

describe('markdown subset', () => {
  it('reads emphasis, code and safe links inline', () => {
    expect(parseInline('a **b** *c* _d_ `e` [f](https://x.test)')).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'strong', children: [{ kind: 'text', text: 'b' }] },
      { kind: 'text', text: ' ' },
      { kind: 'em', children: [{ kind: 'text', text: 'c' }] },
      { kind: 'text', text: ' ' },
      { kind: 'em', children: [{ kind: 'text', text: 'd' }] },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'e' },
      { kind: 'text', text: ' ' },
      { kind: 'link', href: 'https://x.test', children: [{ kind: 'text', text: 'f' }] },
    ]);
  });

  it('keeps a link with an unsafe scheme as plain text', () => {
    expect(parseInline('[x](javascript:alert(1))')).toEqual([{ kind: 'text', text: '[x](javascript:alert(1)' }, { kind: 'text', text: ')' }]);
    expect(parseInline('<b>raw</b>')).toEqual([{ kind: 'text', text: '<b>raw</b>' }]);
  });

  it('leaves snake_case and a lone star alone', () => {
    expect(parseInline('snake_case_name and 2 * 3')).toEqual([{ kind: 'text', text: 'snake_case_name and 2 * 3' }]);
  });

  it('splits paragraphs, lists and fenced code', () => {
    expect(parseMarkdown('one\ntwo\n\n- a\n* b\nafter\n```\nx *y*\n```')).toEqual([
      { kind: 'paragraph', lines: [[{ kind: 'text', text: 'one' }], [{ kind: 'text', text: 'two' }]] },
      { kind: 'list', items: [[{ kind: 'text', text: 'a' }], [{ kind: 'text', text: 'b' }]] },
      { kind: 'paragraph', lines: [[{ kind: 'text', text: 'after' }]] },
      { kind: 'code', text: 'x *y*' },
    ]);
    expect(parseMarkdown('')).toEqual([]);
  });
});
