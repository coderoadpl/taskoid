import { Fragment } from 'react';
import { styled } from '@mui/material/styles';

import { parseMarkdown, type Inline } from '../../lib/markdown.js';
import { tk } from '../../theme/taskoid-theme.js';

const Root = styled('div')(({ theme }) => ({
  overflowWrap: 'anywhere',
  '& > * + *': { marginTop: 8 },
  '& p, & ul, & pre': { margin: 0 },
  '& ul': { paddingLeft: 20 },
  '& code': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '0.92em', padding: '1px 4px', borderRadius: 4, backgroundColor: tk(theme).bg.hover },
  '& pre': { padding: '8px 10px', borderRadius: 6, backgroundColor: tk(theme).bg.hover, overflowX: 'auto' },
  '& pre code': { padding: 0, backgroundColor: 'transparent' },
  '& a': { color: tk(theme).accent },
}));

const InlineRun = ({ nodes }: { nodes: readonly Inline[] }) => nodes.map((node, index) => {
  switch (node.kind) {
    case 'text': return <Fragment key={index}>{node.text}</Fragment>;
    case 'code': return <code key={index}>{node.text}</code>;
    case 'strong': return <strong key={index}><InlineRun nodes={node.children} /></strong>;
    case 'em': return <em key={index}><InlineRun nodes={node.children} /></em>;
    case 'link': return <a key={index} href={node.href} target="_blank" rel="noopener noreferrer nofollow"><InlineRun nodes={node.children} /></a>;
  }
});

export const Markdown = ({ source, className }: { source: string; className?: string }) => (
  <Root className={className}>
    {parseMarkdown(source).map((block, index) =>
      block.kind === 'code' ? <pre key={index}><code>{block.text}</code></pre>
        : block.kind === 'list' ? <ul key={index}>{block.items.map((item, at) => <li key={at}><InlineRun nodes={item} /></li>)}</ul>
          : <p key={index}>{block.lines.map((line, at) => <Fragment key={at}>{at === 0 ? null : <br />}<InlineRun nodes={line} /></Fragment>)}</p>)}
  </Root>
);
