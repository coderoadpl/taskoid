import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DateField } from './DateField.js';

const markIncomplete = (input: HTMLElement, incomplete: boolean) => {
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: incomplete } });
};

describe('DateField', () => {
  it('keeps the stored date when a segment is left incomplete, and clears it only on a real clear', () => {
    const onCommit = vi.fn();
    const onEditStart = vi.fn();
    render(<DateField label="Target" value="2026-12-12" onCommit={onCommit} onEditStart={onEditStart} />);
    const input = screen.getByLabelText('Target');

    markIncomplete(input, true);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue('2026-12-12');

    markIncomplete(input, false);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(null);
    expect(onEditStart).toHaveBeenCalledTimes(2);
  });

  it('signals the start of an edit once per draft', () => {
    const onEditStart = vi.fn();
    render(<DateField label="Start" value={null} onCommit={vi.fn()} onEditStart={onEditStart} />);
    const input = screen.getByLabelText('Start');

    fireEvent.change(input, { target: { value: '2026-12-01' } });
    fireEvent.change(input, { target: { value: '2026-12-02' } });
    expect(onEditStart).toHaveBeenCalledTimes(1);
  });
});
