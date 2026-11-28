import { Checkbox } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Check } from 'lucide-react';

import { tk } from '../../theme/taskoid-theme.js';
import type { Priority } from '../../theme/taskoid-tokens.js';

export type TaskState = 'open' | 'completed' | 'cancelled';

interface RingProps {
  priority: Priority;
  checked: boolean;
  cancelled?: boolean;
}

const RingRoot = styled('span', {
  shouldForwardProp: (prop) => prop !== 'priority' && prop !== 'checked' && prop !== 'cancelled',
})<RingProps>(({ theme, priority, checked, cancelled = false }) => {
  const tone = cancelled
    ? { ring: tk(theme).text.disabled, fill: 'transparent' }
    : tk(theme).priority[`p${priority}`];
  return {
    width: 18,
    height: 18,
    flex: 'none',
    boxSizing: 'border-box',
    display: 'grid',
    placeItems: 'center',
    borderRadius: '50%',
    border: `1.5px solid ${tone.ring}`,
    backgroundColor: checked ? tone.ring : tone.fill,
    color: checked ? tk(theme).bg.canvas : tone.ring,
    transition: `background-color ${theme.transitions.duration.shortest}ms ${theme.transitions.easing.easeOut}`,
    '& .taskoid-check': {
      opacity: checked ? 1 : 0,
      transition: `opacity ${theme.transitions.duration.shortest}ms`,
    },
    '@media (forced-colors: active)': { borderColor: 'CanvasText' },
  };
});

const Ring = ({ priority, checked, cancelled = false }: RingProps) => (
  <RingRoot priority={priority} checked={checked} cancelled={cancelled}>
    <Check className="taskoid-check" size={11} strokeWidth={2.6} aria-hidden />
  </RingRoot>
);

const HitArea = styled(Checkbox)({
  padding: 7,
  margin: '-5px -7px -7px',
  alignSelf: 'flex-start',
  borderRadius: '50%',
  '&:hover .taskoid-check, &.Mui-focusVisible .taskoid-check': { opacity: 1 },
});

const Static = styled('span')({ display: 'inline-flex', marginTop: 2, alignSelf: 'flex-start' });

interface TaskCheckboxProps {
  title: string;
  priority: Priority;
  state?: TaskState;
  onChange?: (completed: boolean) => void;
}

const STATE_SUFFIX: Record<TaskState, string> = { open: '', completed: ', completed', cancelled: ', cancelled' };

/**
 * Round priority checkbox. Without `onChange` it renders the ring as a
 * read-only status mark, so a list that cannot complete tasks yet never
 * offers a control that does nothing.
 */
export const TaskCheckbox = ({ title, priority, state = 'open', onChange }: TaskCheckboxProps) =>
  onChange === undefined ? (
    <Static role="img" aria-label={`Priority ${priority}${STATE_SUFFIX[state]}`}>
      <Ring priority={priority} checked={state === 'completed'} cancelled={state === 'cancelled'} />
    </Static>
  ) : (
    <HitArea
      disableRipple
      checked={state === 'completed'}
      onChange={(_event, checked) => onChange(checked)}
      icon={<Ring priority={priority} checked={false} />}
      checkedIcon={<Ring priority={priority} checked />}
      slotProps={{ input: { 'aria-label': `Complete ${title}` } }}
    />
  );
