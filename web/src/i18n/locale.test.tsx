import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { phrasesFor } from '../lib/phrases.js';
import { initializeDocumentLocale, LocaleProvider, useI18n } from './locale.js';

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
  it('sets the document language before mounting a Polish browser and restores it on sign-out', () => {
    const initial = document.documentElement.lang;
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['pl-PL']);
    initializeDocumentLocale();
    expect(document.documentElement).toHaveAttribute('lang', 'pl');
    const view = render(<LocaleProvider userId="alice" workspaceLocale="en"><Probe /></LocaleProvider>);
    expect(document.documentElement).toHaveAttribute('lang', 'en');
    view.unmount();
    expect(document.documentElement).toHaveAttribute('lang', 'pl');
    document.documentElement.lang = initial;
  });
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

  it('uses the cached workspace locale from the first render while the workspace is unresolved', () => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-US']);
    const initial = render(<LocaleProvider userId="alice" workspaceId="polish" workspaceLocale="pl"><Probe /></LocaleProvider>);
    initial.unmount();

    const frames: string[] = [];
    const RecordLocale = () => {
      const { t } = useI18n();
      frames.push(t('tasks'));
      return <Probe />;
    };
    const reload = render(<LocaleProvider userId="alice" workspaceId="polish"><RecordLocale /></LocaleProvider>);
    expect(frames).toEqual(['Zadania']);
    expect(document.documentElement).toHaveAttribute('lang', 'pl');
    reload.unmount();

    const otherWorkspace = render(<LocaleProvider userId="alice" workspaceId="english"><Probe /></LocaleProvider>);
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeInTheDocument();
    otherWorkspace.unmount();
    render(<LocaleProvider userId="bob" workspaceId="polish"><Probe /></LocaleProvider>);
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


describe('Polish interpolated copy', () => {
  const f = phrasesFor('pl');

  it('keeps the task and column names intact in accessible movement labels', () => {
    expect(f.moveCard('Wersja 2.0', 'left', true)).toBe('Przenieś „Wersja 2.0” w lewo (zapisywanie)');
    expect(f.moveCardTo('Wersja 2.0', 'Gotowe', false, 'pełna kolumna')).toBe('Przenieś „Wersja 2.0” do kolumny „Gotowe” (zablokowane: pełna kolumna)');
    expect(f.wip('Do sprawdzenia', 3, 5)).toBe('Do sprawdzenia, prace w toku: 3 z 5');
    expect(f.complete('Zamów część')).toBe('Ukończ „Zamów część”');
    expect(f.priorityMark(1, 'cancelled')).toBe('Priorytet 1, anulowane');
  });

  it('preserves the exact DNS destination, account name and address being changed', () => {
    expect(f.dnsCname('app.example.com')).toBe('Dodaj rekord CNAME wskazujący na app.example.com.');
    expect(f.dnsIp('192.0.2.1')).toBe('Dodaj rekord A wskazujący na 192.0.2.1.');
    expect(f.removeStaff('Ada')).toContain('„Ada”');
    expect(f.removeDomain('app.example.com')).toContain('app.example.com');
    expect(f.unverifiedEmail('ada@example.com')).toContain('ada@example.com');
  });
});
