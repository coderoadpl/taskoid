import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider, useI18n } from './locale.js';

const Probe = () => {
  const { t, setLocale } = useI18n();
  return <button onClick={() => setLocale('en')}>{t('tasks')}</button>;
};

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('web locale preferences', () => {
  it('prefers workspace locale over the browser, but persists an explicit choice only for its user', async () => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-US']);
    const { rerender } = render(<LocaleProvider key="alice" userId="alice" workspaceLocale="pl"><Probe /></LocaleProvider>);
    expect(screen.getByRole('button', { name: 'Zadania' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Zadania' }));
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeInTheDocument();
    rerender(<LocaleProvider key="bob" userId="bob" workspaceLocale="pl"><Probe /></LocaleProvider>);
    expect(screen.getByRole('button', { name: 'Zadania' })).toBeInTheDocument();
    rerender(<LocaleProvider key="alice" userId="alice" workspaceLocale="pl"><Probe /></LocaleProvider>);
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeInTheDocument();
  });

  it('falls back to a supported browser language and switches with storage blocked', async () => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['de-DE', 'pl-PL']);
    const blocked = () => { throw new Error('Blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    render(<LocaleProvider userId="alice"><Probe /></LocaleProvider>);
    expect(screen.getByRole('button', { name: 'Zadania' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Zadania' }));
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeInTheDocument();
  });
});
