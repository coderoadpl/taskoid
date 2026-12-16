import { styled } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type Hue } from '../../theme/taskoid-tokens.js';

interface EpicProgressValue {
  total: number;
  notStarted: number;
  started: number;
  completed: number;
  cancelled: number;
  percent: number | null;
  points: { total: number; completed: number; unestimated: number } | null;
}

const Root = styled('div', { shouldForwardProp: (prop) => prop !== 'size' })<{ size: 'compact' | 'full' }>(
  ({ theme, size }) => ({
    display: 'flex',
    alignItems: 'center',
    gap: size === 'full' ? 12 : 8,
    minWidth: 0,
    ...theme.typography.caption,
    color: tk(theme).text.tertiary,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
);

const Track = styled('div', { shouldForwardProp: (prop) => prop !== 'size' })<{ size: 'compact' | 'full' }>(
  ({ theme, size }) => ({
    display: 'flex',
    flex: size === 'full' ? '1 1 auto' : 'none',
    width: size === 'full' ? 'auto' : 72,
    minWidth: size === 'full' ? 120 : 72,
    height: size === 'full' ? 7 : 5,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: tk(theme).progressTrack,
  }),
);

const Segment = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' && prop !== 'kind' })<{
  hue: Hue;
  kind: 'completed' | 'started';
}>(({ theme, hue, kind }) => ({
  display: 'block',
  height: '100%',
  borderRadius: 4,
  backgroundColor: kind === 'completed'
    ? tk(theme).hue[hue]
    : `color-mix(in srgb, ${tk(theme).hue[hue]} 38%, transparent)`,
  transition: `width ${theme.transitions.duration.short}ms`,
}));

const Strong = styled('span')(({ theme }) => ({ color: tk(theme).text.secondary, fontWeight: 600 }));

const share = (part: number, whole: number) => `${whole === 0 ? 0 : (100 * part) / whole}%`;

interface EpicProgressProps {
  progress: EpicProgressValue;
  color: string;
  size?: 'compact' | 'full';
}

export const EpicProgress = ({ progress, color, size = 'compact' }: EpicProgressProps) => {
  const { f } = useI18n();
  const hue = hueOf(color);
  const scope = progress.total - progress.cancelled;
  const percent = progress.percent;
  return (
    <Root size={size}>
      <Track
        size={size}
        role="progressbar"
        aria-label={f.epicProgressLabel(progress.completed, scope)}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === null ? {} : { 'aria-valuenow': percent })}
        aria-valuetext={f.epicProgressValue(progress.completed, scope, percent)}
      >
        <Segment hue={hue} kind="completed" style={{ width: share(progress.completed, scope) }} />
        <Segment hue={hue} kind="started" style={{ width: share(progress.started, scope) }} />
      </Track>
      <span>
        <Strong>{f.epicProgressCount(progress.completed, scope)}</Strong>
        {percent === null ? null : ` · ${f.percent(percent)}`}
        {progress.points !== null ? ` · ${f.epicPoints(progress.points.completed, progress.points.total)}` : null}
        {size === 'full' && progress.cancelled > 0 ? ` · ${f.cancelledCount(progress.cancelled)}` : null}
      </span>
    </Root>
  );
};
