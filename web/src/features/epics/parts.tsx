import { styled } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { Target } from 'lucide-react';
import type { z } from 'zod';

import type { epicWireSchema } from '@taskoid/contract';

import { actions } from '../../api.js';
import { SrOnly } from '../../components/ui/TaskMeta.js';
import { useI18n } from '../../i18n/locale.js';
import { formatCalendarDate } from '../../lib/due.js';
import type { EpicStateName, TargetTone } from '../../lib/epic.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type Hue } from '../../theme/taskoid-tokens.js';

export type EpicItem = z.output<typeof epicWireSchema>;

const DiamondRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' && prop !== 'size' })<{ hue: Hue; size: number }>(
  ({ theme, hue, size }) => ({
    width: size + 6,
    height: size + 6,
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    '&::before': {
      content: '""',
      width: size,
      height: size,
      borderRadius: size / 5,
      transform: 'rotate(45deg)',
      backgroundColor: tk(theme).hue[hue],
    },
  }),
);

export const EpicDiamond = ({ color, size = 9 }: { color: string; size?: number }) => (
  <DiamondRoot hue={hueOf(color)} size={size} aria-hidden />
);

const TargetRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'tone' })<{ tone: TargetTone }>(({ theme, tone }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  ...theme.typography.caption,
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
  color: tone === 'overdue' ? tk(theme).due.overdue : tone === 'soon' ? tk(theme).warn.text : tk(theme).text.tertiary,
  fontWeight: tone === 'normal' ? 400 : 500,
}));

export const TargetDate = ({ targetOn, tone, now }: { targetOn: string; tone: TargetTone; now: Date }) => {
  const { f, locale } = useI18n();
  return (
    <TargetRoot tone={tone}>
      <Target size={13} strokeWidth={1.9} aria-hidden />
      {f.epicTarget(formatCalendarDate(targetOn, now, locale))}
    </TargetRoot>
  );
};

const Avatar = styled('span')(({ theme }) => ({
  width: 20,
  height: 20,
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
  fontSize: '9px',
  lineHeight: 1,
  fontWeight: 600,
  letterSpacing: '0.02em',
  backgroundColor: tk(theme).actor.human.bg,
  color: tk(theme).actor.human.ink,
}));

const OwnerRoot = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  ...theme.typography.caption,
  color: tk(theme).text.secondary,
  whiteSpace: 'nowrap',
}));

const initials = (name: string) =>
  name.split(/\s+/u).filter(Boolean).slice(0, 2).map((part) => part.slice(0, 1).toUpperCase()).join('') || '?';

export const OwnerBadge = ({ ownerActorId, withName = false }: { ownerActorId: string | null; withName?: boolean }) => {
  const { t } = useI18n();
  const me = useQuery({ ...actions.currentMe, enabled: ownerActorId !== null });
  if (ownerActorId === null) return null;
  const name = me.data?.actor?.id === ownerActorId ? me.data.actor.displayName : t('epicOwnerOther');
  return (
    <OwnerRoot title={name}>
      <Avatar aria-hidden>{initials(name)}</Avatar>
      {withName ? name : <SrOnly>{name}</SrOnly>}
    </OwnerRoot>
  );
};

const STATE_LABEL = {
  planned: 'epicStatePlanned',
  active: 'epicStateActive',
  completed: 'epicStateCompleted',
  cancelled: 'epicStateCancelled',
} as const;

const PillRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'state' })<{ state: EpicStateName }>(({ theme, state }) => {
  const tone = {
    planned: { ink: tk(theme).text.secondary, fill: tk(theme).bg.hoverStrong },
    active: { ink: tk(theme).accentInk, fill: tk(theme).accentSoft },
    completed: { ink: tk(theme).due.today, fill: `color-mix(in srgb, ${tk(theme).due.today} ${tk(theme).tint}, transparent)` },
    cancelled: { ink: tk(theme).text.tertiary, fill: tk(theme).bg.hover },
  }[state];
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 24,
    padding: '0 10px 0 8px',
    borderRadius: 12,
    fontSize: '12px',
    lineHeight: '16px',
    fontWeight: 500,
    whiteSpace: 'nowrap',
    color: tone.ink,
    backgroundColor: tone.fill,
    '&::before': { content: '""', width: 7, height: 7, borderRadius: '50%', backgroundColor: 'currentColor' },
  };
});

export const StatePill = ({ state }: { state: EpicStateName }) => {
  const { t } = useI18n();
  return <PillRoot state={state}>{t(STATE_LABEL[state])}</PillRoot>;
};
