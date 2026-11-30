export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'strong' | 'em'; readonly children: readonly Inline[] }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly Inline[] };

export type Block =
  | { readonly kind: 'paragraph'; readonly lines: readonly (readonly Inline[])[] }
  | { readonly kind: 'list'; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: 'code'; readonly text: string };

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])|(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/u;
const BULLET = /^\s*[-*]\s+(.*)$/;
const FENCE = /^```/;

export const parseInline = (source: string): Inline[] => {
  const out: Inline[] = [];
  let rest = source;
  for (let match = INLINE.exec(rest); match !== null; match = INLINE.exec(rest)) {
    if (match.index > 0) out.push({ kind: 'text', text: rest.slice(0, match.index) });
    const [whole, code, strong, star, underscore, label, href] = match;
    if (code !== undefined) out.push({ kind: 'code', text: code });
    else if (strong !== undefined) out.push({ kind: 'strong', children: parseInline(strong) });
    else if (star !== undefined || underscore !== undefined) out.push({ kind: 'em', children: parseInline(star ?? underscore ?? '') });
    else if (label !== undefined && href !== undefined && SAFE_HREF.test(href)) out.push({ kind: 'link', href, children: parseInline(label) });
    else out.push({ kind: 'text', text: whole });
    rest = rest.slice(match.index + whole.length);
  }
  if (rest !== '') out.push({ kind: 'text', text: rest });
  return out;
};

export const parseMarkdown = (source: string): Block[] => {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', lines: paragraph.map(parseInline) });
    if (list.length > 0) blocks.push({ kind: 'list', items: list.map(parseInline) });
    paragraph = [];
    list = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (FENCE.test(line)) {
      flush();
      const body: string[] = [];
      for (index += 1; index < lines.length && !FENCE.test(lines[index] ?? ''); index += 1) body.push(lines[index] ?? '');
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet !== null) {
      if (paragraph.length > 0) flush();
      list.push(bullet[1] ?? '');
    } else if (line.trim() === '') {
      flush();
    } else {
      if (list.length > 0) flush();
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
};
