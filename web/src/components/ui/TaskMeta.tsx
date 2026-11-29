import { useI18n } from '../../i18n/locale.js';
import type { ReactNode } from 'react';
import { styled } from '@mui/material/styles';
import { Calendar, Target, type LucideIcon } from 'lucide-react';

import { describeDeadline, describeDue, type DueSpec } from '../../lib/due.js';
import { tk } from '../../theme/taskoid-theme.js';
import type { DueUrgency } from '../../theme/taskoid-tokens.js';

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
    ...(tone === undefined ? {} : { color: tk(theme).due[tone] }),
  }),
);

const SrOnly = styled('span')({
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
