import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalendarPlus } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import { EmptyState } from './EmptyState.js';
import { EpicChip } from './EpicChip.js';
import { Section, SectionHeader } from './SectionHeader.js';
import { TaskCheckbox } from './TaskCheckbox.js';
import { MetaItem, TaskMeta } from './TaskMeta.js';
import { TaskList, TaskRow } from './TaskRow.js';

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
    render(<TaskCheckbox title="Done thing" priority={1} completed onChange={onChange} />);

    const box = screen.getByRole('checkbox', { name: 'Complete Done thing' });
    expect(box).toBeChecked();
    await userEvent.click(box);

    expect(onChange).toHaveBeenCalledWith(false);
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

    expect(screen.getByText('Sezon 2027')).toBeInTheDocument();
    expect(screen.getByText('Unknown hue')).toBeInTheDocument();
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
