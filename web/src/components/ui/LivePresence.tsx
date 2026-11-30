import { keyframes, styled } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { MOTION } from '../../theme/taskoid-tokens.js';
import { useLivePresence } from './live-presence-context.js';
import { SrOnly } from './TaskMeta.js';

const flash = keyframes({ from: { opacity: 1, transform: 'scaleX(0.98)' }, to: { opacity: 0, transform: 'scaleX(1)' } });
const fade = keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });
const pulse = keyframes({ '0%': { boxShadow: '0 0 0 0 currentColor' }, '70%': { boxShadow: '0 0 0 5px transparent' }, '100%': { boxShadow: '0 0 0 0 transparent' } });

const Flash = styled('span')(({ theme }) => ({
  position: 'absolute',
  inset: 0,
  borderRadius: 'inherit',
  pointerEvents: 'none',
  opacity: 0,
  backgroundColor: tk(theme).bg.selected,
  boxShadow: `inset 0 0 0 1px ${tk(theme).accent}`,
  animation: `${flash} ${MOTION.move}ms ${MOTION.easing}`,
  '@media (prefers-reduced-motion: reduce)': { transform: 'none', animation: `${fade} ${MOTION.fast}ms linear` },
}));

export const AgentDot = styled('span')(({ theme }) => ({
  display: 'inline-block',
  flex: 'none',
  width: 8,
  height: 8,
  borderRadius: '50%',
  color: tk(theme).hue.amber,
  backgroundColor: 'currentColor',
  animation: `${pulse} 1.6s ${MOTION.easing} infinite`,
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
}));

const Corner = styled('span')({
  position: 'absolute',
  display: 'flex',
  pointerEvents: 'none',
  '&[data-placement="card"]': { top: 6, right: 6 },
  '&[data-placement="row"]': { top: 18, left: -10 },
  '[data-density="compact"] > &[data-placement="row"]': { top: 12 },
});

export const AgentMark = ({ active }: { active: boolean }) => {
  const { t } = useI18n();
  return active ? <><AgentDot aria-hidden data-agent-pulse="" /><SrOnly>{` ${t('liveAgentActive')}`}</SrOnly></> : null;
};

export const LivePresenceMarks = ({ id, placement }: { id: string | undefined; placement: 'row' | 'card' }) => {
  const { touchedAt, agent } = useLivePresence(id);
  return (
    <>
      {touchedAt === null ? null : <Flash key={touchedAt} aria-hidden data-live-flash="" />}
      {agent ? <Corner data-placement={placement}><AgentMark active /></Corner> : null}
    </>
  );
};
