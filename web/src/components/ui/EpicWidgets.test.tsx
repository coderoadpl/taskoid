import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BoardCard, BoardColumn, BoardColumns } from './BoardCard.js';
import { DateField } from './DateField.js';
import { EpicChipLink } from './EpicChip.js';
import { EpicMenu } from './EpicMenu.js';
import { EpicProgress } from './EpicProgress.js';
import { HuePicker } from './HuePicker.js';
import { SectionHeader } from './SectionHeader.js';
import { TaskList, TaskRow } from './TaskRow.js';

const progress = { total: 5, notStarted: 1, started: 1, completed: 2, cancelled: 1, percent: 50, points: { total: 8, completed: 3, unestimated: 1 } };

describe('EpicProgress', () => {
  it('shows completed over the scope without cancelled work and the percentage', () => {
    render(<EpicProgress progress={progress} color="green" />);
    const bar = screen.getByRole('progressbar', { name: 'Progress: 2 of 4 tasks done' });
    expect(bar).toHaveAttribute('aria-valuenow', '50');
    expect(bar).toHaveAttribute('aria-valuetext', '50% — 2 of 4 tasks done');
    expect(screen.getByText('2 / 4')).toBeInTheDocument();
    expect(screen.getByText(/3 \/ 8 pts/)).toBeInTheDocument();
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument();
  });

  it('adds the cancelled count in the full size, and no value without a scope', () => {
    const { rerender } = render(<EpicProgress progress={progress} color="green" size="full" />);
    expect(screen.getByText(/3 \/ 8 pts/)).toBeInTheDocument();
    expect(screen.getByText(/1 cancelled/)).toBeInTheDocument();
    rerender(<EpicProgress progress={{ ...progress, total: 0, notStarted: 0, started: 0, completed: 0, cancelled: 0, percent: null, points: null }} color="neon" size="full" />);
    const bar = screen.getByRole('progressbar');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar).toHaveAttribute('aria-valuetext', 'No tasks counted yet');
    expect(screen.getByText('0 / 0')).toBeInTheDocument();
  });
});

describe('EpicChipLink', () => {
  it('renders the epic name as a link', () => {
    render(<EpicChipLink epic={{ name: 'Launch', color: 'violet' }} href="/app/epics/E-1" />);
    expect(screen.getByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/app/epics/E-1');
  });
});

describe('EpicMenu', () => {
  const options = [{ id: 'epc_a', ref: 'E-1', name: 'Launch', color: 'blue' }, { id: 'epc_b', ref: 'E-2', name: 'Docs', color: 'amber' }];

  it('links, relinks and clears an epic', async () => {
    const onPick = vi.fn();
    const { rerender } = render(<EpicMenu label="Set epic for Task" options={options} value={null} onPick={onPick} />);
    await userEvent.click(screen.getByRole('button', { name: 'Set epic for Task' }));
    expect(screen.queryByRole('menuitem', { name: 'No epic' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: /Docs/ }));
    expect(onPick).toHaveBeenLastCalledWith('epc_b');

    rerender(<EpicMenu label="Set epic for Task" options={options} value="epc_b" onPick={onPick} />);
    await userEvent.click(screen.getByRole('button', { name: 'Set epic for Task' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Docs/ }));
    expect(onPick).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Set epic for Task' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'No epic' }));
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it('explains where to create an epic when none is open', async () => {
    render(<EpicMenu label="Set epic" options={[]} value={null} onPick={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Set epic' }));
    expect(screen.getByText('No open epics. Create one on the Epics page.')).toBeInTheDocument();
  });
});

describe('HuePicker', () => {
  it('marks the current hue and reports a pick', async () => {
    const onChange = vi.fn();
    render(<HuePicker label="Epic color" value="unknown" onChange={onChange} />);
    expect(screen.getByRole('radiogroup', { name: 'Epic color' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Gray' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Violet' }));
    expect(onChange).toHaveBeenCalledWith('violet');
  });
});

describe('DateField', () => {
  it('reports a date and a cleared field', () => {
    const onChange = vi.fn();
    render(<DateField label="Target" value="2026-12-12" min="2026-12-01" onChange={onChange} />);
    const input = screen.getByLabelText('Target');
    expect(input).toHaveValue('2026-12-12');
    expect(input).toHaveAttribute('min', '2026-12-01');
    fireEvent.change(input, { target: { value: '2026-12-20' } });
    expect(onChange).toHaveBeenLastCalledWith('2026-12-20');
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

describe('BoardCard', () => {
  it('renders a column of cards with ref, meta and a completing checkbox', async () => {
    const onToggle = vi.fn();
    render(
      <BoardColumns>
        <BoardColumn name="To do" count={1}>
          <BoardCard title="Ship it" priority={1} taskRef="TSK-1" meta={<span>chip</span>} actions={<button type="button">act</button>} onToggle={onToggle} />
          <BoardCard title="Done one" state="completed" />
        </BoardColumn>
      </BoardColumns>,
    );
    expect(screen.getByRole('region', { name: 'To do' })).toHaveTextContent('To do1');
    expect(screen.getByText('TSK-1')).toBeInTheDocument();
    expect(screen.getByText('chip')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Ship it' }));
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(screen.getByText('Done one')).toHaveStyle({ textDecoration: 'line-through' });
  });
});

describe('row actions and section collapse', () => {
  it('renders hover actions beside the ref', () => {
    render(<TaskList><TaskRow title="Row" taskRef="INB-1" actions={<button type="button">pick</button>} /></TaskList>);
    expect(screen.getByRole('button', { name: 'pick' })).toBeInTheDocument();
    expect(screen.getByText('INB-1')).toBeInTheDocument();
  });

  it('toggles a collapsible section header', async () => {
    const onToggle = vi.fn();
    const { rerender } = render(<SectionHeader title="Completed" count={2} collapsed onToggle={onToggle} />);
    const toggle = screen.getByRole('button', { name: 'Expand Completed' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(onToggle).toHaveBeenCalled();
    rerender(<SectionHeader title="Completed" count={2} onToggle={onToggle} />);
    expect(screen.getByRole('button', { name: 'Collapse Completed' })).toHaveAttribute('aria-expanded', 'true');
  });
});
