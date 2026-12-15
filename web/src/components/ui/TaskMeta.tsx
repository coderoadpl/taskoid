import { useI18n } from '../../i18n/locale.js';
import type { ReactNode } from 'react';
import { styled } from '@mui/material/styles';
import { Calendar, Link2, LockKeyhole, Tag, Target, type LucideIcon } from 'lucide-react';

import { describeDeadline, describeDue, type DueSpec } from '../../lib/due.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type DueUrgency, type Hue } from '../../theme/taskoid-tokens.js';

export const TaskMeta = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 12,
  rowGap: 2,
  marginTop: 3,
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
}));

const ItemRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'tone' })<{ tone?: DueUrgency }>(
  ({ theme, tone }) => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    ...(tone === undefined ? {} : { color: tk(theme).due[tone], fontWeight: 500 }),
    ...(tone === 'overdue' || tone === 'today' ? {
      borderRadius: 999,
      padding: '0 5px',
      backgroundColor: `color-mix(in srgb, currentColor 6%, ${tk(theme).bg.raised})`,
    } : {}),
  }),
);

export const SrOnly = styled('span')({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
});

interface MetaItemProps {
  icon: LucideIcon;
  tone?: DueUrgency;
  srPrefix?: string;
  children: ReactNode;
}

export const MetaItem = ({ icon: Icon, tone, srPrefix, children }: MetaItemProps) => (
  <ItemRoot {...(tone === undefined ? {} : { tone })}>
    <Icon size={13} strokeWidth={1.9} aria-hidden />
    {srPrefix === undefined ? null : <SrOnly>{srPrefix} </SrOnly>}
    {children}
  </ItemRoot>
);

export const DueMeta = ({ due, now }: { due: DueSpec; now: Date }) => {
  const { t, locale } = useI18n();
  const { urgency, label } = describeDue(due, now, locale);
  return (
    <MetaItem icon={Calendar} tone={urgency} srPrefix={t('due')}>
      {label}
    </MetaItem>
  );
};

export const DeadlineMeta = ({ deadline, now }: { deadline: DueSpec; now: Date }) => {
  const { t, locale } = useI18n();
  const { urgent, label } = describeDeadline(deadline, now, locale);
  return (
    <MetaItem icon={Target} {...(urgent ? { tone: 'overdue' as const } : {})} srPrefix={t('deadline')}>
      {label}
    </MetaItem>
  );
};

const ManualBlockRoot = styled('span')(({ theme }) => ({
  display: 'inline-flex', alignItems: 'baseline', gap: 4, minWidth: 0,
  overflowWrap: 'anywhere', color: tk(theme).due.overdue,
  '& svg': { flex: 'none', alignSelf: 'center' },
}));

export const TaskBlockingMeta = ({ blockerRef, manual, reason }: { blockerRef: string | null; manual: boolean; reason: string | null }) => {
  const { t, f } = useI18n();
  return <>
    {manual ? <ManualBlockRoot><LockKeyhole size={13} strokeWidth={1.9} aria-hidden /><span>{reason ? f.manualBlockedReason(reason) : t('taskManuallyBlocked')}</span></ManualBlockRoot> : null}
    {blockerRef ? <MetaItem icon={Link2} tone="overdue">{f.blockedBy(blockerRef)}</MetaItem> : null}
  </>;
};

const ProjectDot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: Hue }>(({ theme, hue }) => ({
  width: 8,
  height: 8,
  flex: 'none',
  borderRadius: '50%',
  backgroundColor: tk(theme).hue[hue],
}));

const ProjectRoot = styled('span')({ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' });

export const ProjectTag = ({ name, color }: { name: string; color: string }) => (
  <ProjectRoot>
    <ProjectDot hue={hueOf(color)} aria-hidden />
    {name}
  </ProjectRoot>
);

const LabelRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: Hue }>(({ theme, hue }) => ({
  display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', color: tk(theme).hue[hue],
}));

export const LabelMeta = ({ name, color }: { name: string; color: string }) => {
  const { t } = useI18n();
  return (
    <LabelRoot hue={hueOf(color)}>
      <Tag size={13} strokeWidth={1.9} aria-hidden />
      <SrOnly>{t('labels')} </SrOnly>
      {name}
    </LabelRoot>
  );
};
