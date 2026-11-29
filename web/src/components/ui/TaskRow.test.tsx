import { createTheme, ThemeProvider } from '@mui/material/styles';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalendarPlus } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import { THEME_STORAGE_KEY, ThemeModeProvider } from '../../theme-mode.js';
import { taskoidDark, taskoidLight } from '../../theme/taskoid-tokens.js';

import { EmptyState } from './EmptyState.js';
import { EpicChip } from './EpicChip.js';
import { Section, SectionHeader } from './SectionHeader.js';
import { TaskCheckbox } from './TaskCheckbox.js';
import { MetaItem, TaskMeta } from './TaskMeta.js';
import { TaskList, TaskRow } from './TaskRow.js';

const ringOf = (name: string): HTMLElement => {
  const ring = screen.getByRole('img', { name }).firstElementChild;
  if (!(ring instanceof HTMLElement)) throw new Error(`no ring inside ${name}`);
  return ring;
};

describe('TaskRow', () => {
  it('renders title, description, meta, ref and aside as one list item', () => {
    render(
      <TaskList>
        <TaskRow
          title="Kupić uszczelkę"
          priority={2}
          description="Okno dachowe Heki 2"
          taskRef="KAM-14"
          aside={<span>MC</span>}
          meta={
            <TaskMeta>
              <MetaItem icon={CalendarPlus} srPrefix="Added">
                28 Nov
              </MetaItem>
            </TaskMeta>
          }
        />
      </TaskList>,
    );

    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent('Kupić uszczelkę');
    expect(row).toHaveTextContent('Okno dachowe Heki 2');
    expect(row).toHaveTextContent('Added 28 Nov');
    expect(row).toHaveTextContent('KAM-14');
    expect(row).toHaveTextContent('MC');
    expect(screen.getByRole('img', { name: 'Priority 2' })).toBeInTheDocument();
  });

  it('keeps the ref visible when actions is null, as for a subtask', () => {
    render(
      <TaskList>
        <TaskRow title="Subtask" taskRef="KAM-15" actions={null} />
      </TaskList>,
    );

    const ref = screen.getByText('KAM-15');
    expect(ref.parentElement).not.toHaveAttribute('data-actions');
    expect(ref.parentElement?.querySelector('.taskoid-row-actions')).toBeNull();
  });

  it('hides the description but keeps metadata in compact mode', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === THEME_STORAGE_KEY ? JSON.stringify({ density: 'compact' }) : null,
    });
    try {
      render(
        <ThemeModeProvider>
          <TaskList>
            <TaskRow title="Replace filter" description="Find spare in the garage" meta={<span>Added 28 Nov</span>} />
          </TaskList>
        </ThemeModeProvider>,
      );
      const row = screen.getByRole('listitem');
      expect(row).toHaveAttribute('data-density', 'compact');
      expect(row).toHaveTextContent('Added 28 Nov');
      expect(row).not.toHaveTextContent('Find spare in the garage');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('completes through the checkbox when the list can complete tasks', async () => {
    const onToggle = vi.fn();
    render(
      <TaskList>
        <TaskRow title="Wymienić filtr" priority={3} onToggle={onToggle} />
      </TaskList>,
    );

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Wymienić filtr' }));

    expect(onToggle).toHaveBeenCalledWith(true);
  });
});

describe('TaskCheckbox', () => {
  it('reflects a completed task and reports an uncheck', async () => {
    const onChange = vi.fn();
    render(<TaskCheckbox title="Done thing" priority={1} state="completed" onChange={onChange} />);

    const box = screen.getByRole('checkbox', { name: 'Complete Done thing' });
    expect(box).toBeChecked();
    await userEvent.click(box);

    expect(onChange).toHaveBeenCalledWith(false);
  });

  it.each([1, 2, 3, 4] as const)('draws the p%i ring in its priority color', (priority) => {
    render(<TaskCheckbox title="Ring" priority={priority} />);

    expect(ringOf(`Priority ${priority}`)).toHaveStyle({ borderColor: taskoidLight.priority[`p${priority}`].ring });
  });

  it('takes the ring color from the active theme', () => {
    render(
      <ThemeProvider theme={createTheme({ palette: { taskoid: taskoidDark } })}>
        <TaskCheckbox title="Ring" priority={1} />
      </ThemeProvider>,
    );

    expect(ringOf('Priority 1')).toHaveStyle({ borderColor: taskoidDark.priority.p1.ring });
  });

  it('marks a cancelled task without the completed check', () => {
    render(<TaskCheckbox title="Dropped" priority={2} state="cancelled" />);

    const ring = ringOf('Priority 2, cancelled');
    expect(ring).toHaveStyle({ borderColor: taskoidLight.text.disabled });
    expect(ring.querySelector('.taskoid-check')).toHaveStyle({ opacity: '0' });
  });
});

describe('EpicChip', () => {
  it('renders nothing until an epic is passed', () => {
    const { container } = render(<EpicChip />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the epic name and falls back to gray for an unknown hue', () => {
    render(
      <>
        <EpicChip epic={{ name: 'Sezon 2027', color: 'amber' }} />
        <EpicChip epic={{ name: 'Unknown hue', color: 'neon' }} />
      </>,
    );

    expect(screen.getByText('Sezon 2027')).toHaveStyle({ color: taskoidLight.hue.amber });
    expect(screen.getByText('Unknown hue')).toHaveStyle({ color: taskoidLight.hue.gray });
  });
});

describe('SectionHeader', () => {
  it('renders a level-2 heading with its count inside a section', () => {
    render(
      <Section>
        <SectionHeader title="Przed sezonem" count={4} />
      </Section>,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Przed sezonem' })).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
  });
});

describe('EmptyState', () => {
  it('renders one sentence and an optional action', () => {
    render(
      <EmptyState icon={CalendarPlus} action={<button type="button">Add task</button>}>
        Nothing due today.
      </EmptyState>,
    );

    expect(screen.getByText('Nothing due today.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toBeInTheDocument();
  });
});
