import { useState } from 'react';
import { ButtonBase } from '@mui/material';
import { styled } from '@mui/material/styles';
import { createLink } from '@tanstack/react-router';
import { Copy, ExternalLink } from 'lucide-react';

import type { WorkLogAgentKind, WorkLogOpen } from '@taskoid/domain';

import { useI18n } from '../../i18n/locale.js';
import { copyText } from '../../lib/clipboard.js';
import { intlLocale, type Message } from '../../lib/copy.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type Hue } from '../../theme/taskoid-tokens.js';
import { openAction } from './core/index.js';

export const AGENT_LABELS: Record<WorkLogAgentKind, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  't3-code': 'T3 Code',
  antigravity: 'Antigravity',
  other: 'Agent',
};

type StateTone = 'live' | 'attention' | 'done';
type ChipState = 'active' | 'idle' | 'waiting' | 'interrupted' | 'failed' | 'stalled' | 'ended';

export const STATE_CHIPS: Record<ChipState, { readonly copyKey: Message; readonly tone: StateTone }> = {
  active: { copyKey: 'workLogStateActive', tone: 'live' },
  idle: { copyKey: 'workLogStateIdle', tone: 'done' },
  waiting: { copyKey: 'workLogStateWaiting', tone: 'attention' },
  interrupted: { copyKey: 'workLogStateInterrupted', tone: 'attention' },
  failed: { copyKey: 'workLogStateFailed', tone: 'attention' },
  stalled: { copyKey: 'workLogStateStalled', tone: 'attention' },
  ended: { copyKey: 'workLogStateEnded', tone: 'done' },
};

export const StateChip = styled('span', { shouldForwardProp: (prop) => prop !== 'tone' })<{ tone: StateTone }>(({ theme, tone }) => ({
  flex: 'none',
  padding: '0 6px',
  borderRadius: 4,
  fontSize: '11px',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: tone === 'live' ? tk(theme).accentInk : tone === 'attention' ? tk(theme).warn.text : tk(theme).text.secondary,
  backgroundColor: tone === 'live' ? tk(theme).accentSoft : tone === 'attention' ? tk(theme).warn.wash : tk(theme).bg.hover,
}));

const ACTOR_TOKEN = { 'claude-code': 'claude', codex: 'codex', 't3-code': 't3', antigravity: 'human', other: 'human' } as const;

const BadgeRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'kind' })<{ kind: WorkLogAgentKind }>(({ theme, kind }) => ({
  flex: 'none',
  padding: '1px 7px',
  lineHeight: '18px',
  borderRadius: 999,
  fontSize: '12px',
  fontWeight: 600,
  whiteSpace: 'nowrap',
  color: tk(theme).actor[ACTOR_TOKEN[kind]].ink,
  backgroundColor: tk(theme).actor[ACTOR_TOKEN[kind]].bg,
}));

export const AgentBadge = ({ kind }: { kind: WorkLogAgentKind }) => <BadgeRoot kind={kind}>{AGENT_LABELS[kind]}</BadgeRoot>;

export const Dot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ theme, hue }) => ({
  flex: 'none',
  width: 8,
  height: 8,
  borderRadius: '50%',
  backgroundColor: tk(theme).hue[hueOf(hue)],
}));

const DiamondRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: Hue }>(({ theme, hue }) => ({
  width: 15,
  height: 15,
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  '&::before': {
    content: '""',
    width: 9,
    height: 9,
    borderRadius: 2,
    transform: 'rotate(45deg)',
    backgroundColor: tk(theme).hue[hue],
  },
}));

export const EpicDiamond = ({ color }: { color: string }) => <DiamondRoot hue={hueOf(color)} aria-hidden />;

export const BlockedPill = styled('span')(({ theme }) => ({
  flex: 'none',
  padding: '0 7px',
  borderRadius: 999,
  fontSize: '12px',
  lineHeight: '18px',
  fontWeight: 600,
  boxShadow: `inset 0 0 0 1px ${tk(theme).warn.border}`,
  color: tk(theme).warn.text,
  backgroundColor: tk(theme).warn.wash,
}));

export const Ref = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  flex: 'none',
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

export const Muted = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}));

const TextAnchor = styled('a')(({ theme }) => ({
  color: tk(theme).text.primary,
  textDecoration: 'none',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
  borderRadius: 4,
  '&:hover': { color: tk(theme).accentInk, textDecoration: 'underline', textUnderlineOffset: 3 },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 2 },
}));

export const TextLink = createLink(TextAnchor);

const ActionAnchor = styled('a')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 36,
  padding: '0 12px',
  borderRadius: 9,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  backgroundColor: tk(theme).bg.raised,
  ...theme.typography.body2,
  color: tk(theme).text.primary,
  textDecoration: 'none',
  whiteSpace: 'nowrap',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

export const ActionLink = createLink(ActionAnchor);

const Ghost = styled(ButtonBase)(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 28,
  padding: '0 8px',
  borderRadius: 6,
  ...theme.typography.body2,
  fontSize: '13px',
  color: tk(theme).text.secondary,
  whiteSpace: 'nowrap',
  '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
  '&.Mui-focusVisible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

const ThreadAnchor = styled('a')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 28,
  padding: '0 8px',
  borderRadius: 6,
  fontSize: '13px',
  color: tk(theme).accent,
  textDecoration: 'none',
  whiteSpace: 'nowrap',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

export const OpenThread = ({ open }: { open: WorkLogOpen }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const action = openAction(open);
  if (action.kind === 'link') {
    return (
      <ThreadAnchor href={action.url} target="_blank" rel="noopener noreferrer">
        <ExternalLink size={13} aria-hidden />
        {t('workLogOpenThread')}
      </ThreadAnchor>
    );
  }
  const label = action.kind === 'copy' ? action.label : t(action.kind === 'copyLink' ? 'workLogCopyLink' : 'workLogCopyCommand');
  return (
    <Ghost onClick={() => void copyText(action.text).then(setCopied)} title={action.text} aria-label={label}>
      <Copy size={13} aria-hidden />
      <span role="status">{copied ? t('workLogCopied') : label}</span>
    </Ghost>
  );
};

export const EditorialDate = ({ now }: { now: Date }) => {
  const { locale } = useI18n();
  return <time>{new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }).format(now)}</time>;
};

export const useInstant = () => {
  const { locale } = useI18n();
  const format = new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (at: string) => format.format(new Date(at));
};
