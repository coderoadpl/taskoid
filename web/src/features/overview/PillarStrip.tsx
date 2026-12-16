import { styled } from '@mui/material/styles';
import { CalendarDays, ChevronDown, ChevronRight } from 'lucide-react';

import { ProjectCover } from '../../components/ui/ProjectCover.js';
import { useI18n } from '../../i18n/locale.js';
import { formatCalendarDate } from '../../lib/due.js';
import { cardShadow, tk } from '../../theme/taskoid-theme.js';
import { hueOf } from '../../theme/taskoid-tokens.js';
import type { OverviewNode } from './core/index.js';

const Strip = styled('div')({
  display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 18, marginBottom: 24,
  '@container (min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  '@container (min-width: 930px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
});

const Print = styled('button', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ theme, hue }) => ({
  '--pillar': tk(theme).hue[hueOf(hue)],
  position: 'relative', display: 'flex', flexDirection: 'column', minWidth: 0, padding: 0,
  border: 0, borderRadius: 16, overflow: 'hidden', textAlign: 'left', cursor: 'pointer',
  font: 'inherit', color: tk(theme).text.primary, backgroundColor: tk(theme).bg.raised, boxShadow: cardShadow(theme),
  '&:hover': { boxShadow: cardShadow(theme, 'var(--pillar)') },
  '&[aria-pressed="true"]': { boxShadow: '0 0 0 2px var(--pillar)' },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 4 },
  '& > svg': { height: 'auto', aspectRatio: '46 / 15' },
}));

const Badge = styled('span')(({ theme }) => ({
  position: 'absolute', top: 12, left: 14, padding: '2px 8px', borderRadius: 6,
  backgroundColor: tk(theme).bg.canvas, textTransform: 'uppercase', fontWeight: 650, fontSize: 10, letterSpacing: '0.1em',
}));

const Body = styled('span')(({ theme }) => ({
  padding: '13px 17px 17px', width: '100%', display: 'grid', gap: 6, boxSizing: 'border-box',
  gridTemplateColumns: 'minmax(0, 1fr)', ...theme.typography.caption, color: tk(theme).text.secondary,
  '& strong': { ...theme.typography.h2, color: tk(theme).text.primary, fontWeight: 500, overflowWrap: 'anywhere' },
}));

const Line = styled('span')({ display: 'flex', gap: '4px 12px', alignItems: 'center', flexWrap: 'wrap' });

const Arrow = styled('span')(({ theme }) => ({
  display: 'grid', placeItems: 'center', marginLeft: 'auto', borderRadius: '50%', width: 26, height: 26,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  '[aria-pressed="true"] &': { backgroundColor: 'var(--pillar)', color: tk(theme).bg.raised, boxShadow: 'none' },
}));

const Track = styled('span')(({ theme }) => ({
  flex: '1 1 54px', height: 5, borderRadius: 5, backgroundColor: tk(theme).progressTrack,
  '& > span': { display: 'block', height: '100%', borderRadius: 5, backgroundColor: 'var(--pillar)' },
}));

const Deadline = styled('time')({ display: 'flex', alignItems: 'center', gap: 5 });

interface PillarStripProps {
  roots: readonly OverviewNode[];
  now: Date;
  active: string | null;
  select: (id: string | null) => void;
}

export const PillarStrip = ({ roots, now, active, select }: PillarStripProps) => {
  const { t, f, locale } = useI18n();
  return (
    <Strip>
      {roots.map((node, index) => {
        const selected = node.id === active;
        const due = node.subtreeNextDueOn;
        const average = node.subtreeAveragePercent;
        return (
          <Print key={node.id} type="button" hue={node.color} aria-pressed={selected} onClick={() => select(selected ? null : node.id)}>
            <ProjectCover color={node.color} projectKey={node.key} />
            <Badge>{t('pillar')} {String(index + 1).padStart(2, '0')} · {node.key}</Badge>
            <Body>
              <Line>
                <strong>{node.name}</strong>
                <Arrow>{selected ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}</Arrow>
              </Line>
              <Line>
                <span>{f.openCount(node.totalOpenCount)}</span>
                <span>{f.startedCount(node.totalStartedCount)}</span>
                <span>{f.epicCount(node.subtreeEpicCount)}</span>
              </Line>
              <Line>
                <Track aria-hidden><span style={{ width: `${String(average ?? 0)}%` }} /></Track>
                <b>{f.averagePercent(average)}</b>
                {due === null ? null : (
                  <Deadline dateTime={due} title={f.nextDue(formatCalendarDate(due, now, locale))}>
                    <CalendarDays size={13} aria-hidden />{formatCalendarDate(due, now, locale)}
                  </Deadline>
                )}
              </Line>
            </Body>
          </Print>
        );
      })}
    </Strip>
  );
};
