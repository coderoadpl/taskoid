import { useState } from 'react';
import { Alert } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLink } from '@tanstack/react-router';
import { Diamond } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { DateField } from '../../components/ui/DateField.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { HuePicker } from '../../components/ui/HuePicker.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { localDate } from '../../lib/due.js';
import { groupEpics, targetTone } from '../../lib/epic.js';
import { tk } from '../../theme/taskoid-theme.js';
import type { Hue } from '../../theme/taskoid-tokens.js';
import { DeletedEpicSnackbar } from './DeletedEpicSnackbar.js';
import { EpicDiamond, OwnerBadge, TargetDate, type EpicItem } from './parts.js';

const GROUP_TITLE = {
  active: 'epicGroupActive',
  planned: 'epicGroupPlanned',
  completed: 'epicGroupCompleted',
  cancelled: 'epicGroupCancelled',
} as const;

const List = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });

const Row = styled('li')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto 200px',
  alignItems: 'center',
  columnGap: 16,
  rowGap: 6,
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-within': { backgroundColor: tk(theme).bg.rowSelected },
  minHeight: 48,
  padding: '10px 0 9px',
  borderBottom: `1px solid ${tk(theme).divider}`,
  [theme.breakpoints.down('md')]: { gridTemplateColumns: 'minmax(0, 1fr) auto', '& > :last-child': { gridColumn: '1 / -1' } },
}));

const Lead = styled('div')({ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 });

const Ref = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
  flex: 'none',
  minWidth: 28,
}));

const NameAnchor = styled('a')(({ theme }) => ({
  ...theme.typography.body1,
  fontWeight: 500,
  color: tk(theme).text.primary,
  textDecoration: 'none',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
  borderRadius: 4,
  '&:hover': { textDecoration: 'underline', textDecorationColor: tk(theme).text.disabled },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 2 },
}));

const NameLink = createLink(NameAnchor);

const Meta = styled('div')({ display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'flex-end' });

const EpicRow = ({ epic, now }: { epic: EpicItem; now: Date }) => (
  <Row>
    <Lead>
      <EpicDiamond color={epic.color} />
      <Ref>{epic.ref}</Ref>
      <NameLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }}>{epic.name}</NameLink>
    </Lead>
    <Meta>
      {epic.targetOn === null ? null : <TargetDate targetOn={epic.targetOn} tone={targetTone(epic.targetOn, epic.state, localDate(now))} now={now} />}
      <OwnerBadge ownerActorId={epic.ownerActorId} />
    </Meta>
    <EpicProgress progress={epic.progress} color={epic.color} />
  </Row>
);

const CreateEpic = () => {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [color, setColor] = useState<Hue>('blue');
  const [startOn, setStartOn] = useState<string | null>(null);
  const [targetOn, setTargetOn] = useState<string | null>(null);
  const create = useMutation({
    ...actions.createEpic,
    onSettled: () => Promise.all(actions.epicsInvalidates().map((filter) => queryClient.invalidateQueries(filter))),
  });
  return (
    <>
      <InlineAdd
        actionLabel={t('newEpic')}
        inputLabel={t('epicName')}
        placeholder={t('epicNamePlaceholder')}
        pending={create.isPending}
        extra={
          <>
            <HuePicker label={t('epicColor')} value={color} onChange={setColor} />
            <DateField label={t('epicStartOn')} value={startOn} max={targetOn ?? undefined} onChange={setStartOn} />
            <DateField label={t('epicTargetOn')} value={targetOn} min={startOn ?? undefined} onChange={setTargetOn} />
          </>
        }
        onSubmit={(name, reset) => create.mutate(
          { name, color, startOn, targetOn },
          {
            onSuccess: () => {
              reset();
              setStartOn(null);
              setTargetOn(null);
            },
          },
        )}
      />
      {create.isError ? <Alert>{t(errorMessage(create.error))}</Alert> : null}
    </>
  );
};

export const EpicsPage = () => {
  const { t } = useI18n();
  const epics = useQuery(actions.epics);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const now = useMinuteClock(epics.dataUpdatedAt);
  const groups = groupEpics(epics.data?.items ?? []);
  const toggle = (state: string) => {
    const next = new Set(toggled);
    if (next.has(state)) next.delete(state);
    else next.add(state);
    setToggled(next);
  };

  return (
    <PageColumn title={t('epics')}>
      {epics.isPending ? <LoadingLine>{t('loadingEpics')}</LoadingLine> : null}
      {epics.isError ? <Alert>{t(errorMessage(epics.error))}</Alert> : null}
      {epics.data && epics.data.items.length === 0 ? <EmptyState icon={Diamond}>{t('noEpics')}</EmptyState> : null}
      {groups.map((group) => {
        const closed = group.state === 'completed' || group.state === 'cancelled';
        const collapsed = closed !== toggled.has(group.state);
        return (
          <Section key={group.state}>
            <SectionHeader
              title={t(GROUP_TITLE[group.state])}
              count={group.epics.length}
              collapsed={collapsed}
              onToggle={() => toggle(group.state)}
            />
            {collapsed ? null : (
              <List>
                {group.epics.map((epic) => <EpicRow key={epic.id} epic={epic} now={now} />)}
              </List>
            )}
          </Section>
        );
      })}
      <CreateEpic />
      <DeletedEpicSnackbar />
    </PageColumn>
  );
};
