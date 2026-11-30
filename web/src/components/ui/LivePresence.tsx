import { keyframes, styled } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { MOTION } from '../../theme/taskoid-tokens.js';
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

const AgentWrap = styled('span')({ display: 'inline-flex', alignItems: 'center', flex: 'none' });

const AgentDot = styled('span')(({ theme }) => ({
  display: 'inline-block',
  flex: 'none',
  width: 6,
  height: 6,
  borderRadius: '50%',
  color: tk(theme).hue.amber,
  backgroundColor: 'currentColor',
  animation: `${pulse} 1.6s ${MOTION.easing} infinite`,
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
}));

export const AgentMark = ({ active, className }: { active: boolean; className?: string }) => {
  const { t } = useI18n();
  return active ? (
    <AgentWrap {...(className === undefined ? {} : { className })}>
      <AgentDot aria-hidden data-agent-pulse="" />
      <SrOnly>{` ${t('liveAgentActive')}`}</SrOnly>
    </AgentWrap>
  ) : null;
};

export const LiveFlash = ({ touchedAt }: { touchedAt: number | null }) =>
  touchedAt === null ? null : <Flash key={touchedAt} aria-hidden data-live-flash="" />;
