import { epicToWire, taskToWire } from '@taskoid/contract';
import { epicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from '../../i18n/locale.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { InspectorProperties } from './InspectorProperties.js';
import type { TaskFields } from './types.js';

const EPIC = epicFixture(1, { name: 'Launch', targetOn: '2026-12-24' });

const task = (patch: Parameters<typeof taskFixture>[0] = {}) => ({ ...taskToWire(taskFixture(patch)), openBlockerCount: 0, openBlockerRef: null });

const renderProperties = (locale: 'en' | 'pl', patch: Parameters<typeof taskFixture>[0] = {}) => {
  const save = vi.fn<(fields: TaskFields) => void>();
  const edit = vi.fn();
  renderWithProviders(
    <LocaleProvider workspaceLocale={locale}>
      <InspectorProperties task={task(patch)} meActorId={null} save={save} edit={edit} />
    </LocaleProvider>,
  );
  return { save, edit };
};

describe('InspectorProperties', () => {
  it.each([
    ['en', 'Due', '24/12/2026', 'dd/mm/yyyy'],
    ['pl', 'Termin', '24.12.2026', 'dd.mm.rrrr'],
  ] as const)('shows a %s due day in the locale order with a matching hint, never mm/dd/yyyy (#37)', (locale, label, shown, hint) => {
    renderProperties(locale, { due: { kind: 'date', date: '2026-12-24' } });
    const input = screen.getByRole('textbox', { name: label });
    expect(input).toHaveValue(shown);
    expect(input).toHaveAttribute('placeholder', hint);
    expect(input).not.toHaveAttribute('type', 'date');
  });

  it('commits a typed day-first date on Enter and clears it when emptied', async () => {
    const { save, edit } = renderProperties('pl', { due: { kind: 'date', date: '2026-12-24' } });
    const input = screen.getByRole('textbox', { name: 'Termin' });

    await userEvent.clear(input);
    await userEvent.type(input, '3.1.2027{Enter}');
    expect(edit).toHaveBeenCalledWith('due');
    expect(save).toHaveBeenLastCalledWith({ due: { kind: 'date', date: '2027-01-03' } });

    await userEvent.clear(input);
    await userEvent.tab();
    expect(save).toHaveBeenLastCalledWith({ due: null });
  });

  it('marks an impossible date invalid and puts the saved one back on blur without saving', async () => {
    const { save } = renderProperties('en', { deadline: { kind: 'date', date: '2026-12-24' } });
    const input = screen.getByRole('textbox', { name: 'Deadline' });

    await userEvent.clear(input);
    await userEvent.type(input, '31/02/2027');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await userEvent.tab();
    expect(save).not.toHaveBeenCalled();
    expect(input).toHaveValue('24/12/2026');
    expect(input).toHaveAttribute('aria-invalid', 'false');
  });

  it('keeps the epic chip, its progress, its target day and the picker in the one Epic row (#37)', async () => {
    server.use(http.get('*/api/v1/epics', () => HttpResponse.json({ ok: true, data: { items: [epicToWire(EPIC, epicProgress([]))], nextCursor: null } })));
    renderProperties('en', { epicId: EPIC.id });

    const picker = screen.getByRole('button', { name: 'Epic' });
    const row = picker.closest('dd');
    expect(row?.previousElementSibling).toHaveTextContent('Epic');
    if (!(row instanceof HTMLElement)) throw new Error('Epic row missing');
    expect(await within(row).findByText('Launch')).toBeInTheDocument();
    expect(within(row).getByRole('progressbar')).toBeInTheDocument();
    expect(getComputedStyle(row).flexWrap).toBe('nowrap');
  });
});
