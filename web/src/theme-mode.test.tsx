import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { THEME_STORAGE_KEY, ThemeModeProvider, useThemeMode } from './theme-mode.js';

const LEGACY_KEY = 'taskoid-theme-mode';

interface FakeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  writes: string[];
}

const memoryStorage = (): FakeStorage => {
  const map = new Map<string, string>();
  const writes: string[] = [];
  return {
    writes,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      writes.push(key);
      map.set(key, value);
    },
  };
};

const install = (storage: Pick<FakeStorage, 'getItem' | 'setItem'>) => vi.stubGlobal('localStorage', storage);

const Probe = () => {
  const { mode, scheme, setMode, setScheme } = useThemeMode();
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <span data-testid="scheme">{scheme}</span>
      <button type="button" onClick={() => setMode('material')}>
        to material
      </button>
      <button type="button" onClick={() => setScheme('dark')}>
        to dark
      </button>
    </div>
  );
};

const renderInProvider = () =>
  render(
    <ThemeModeProvider>
      <Probe />
    </ThemeModeProvider>,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-taskoid-scheme');
});

describe('ThemeModeProvider', () => {
  it('defaults to taskoid with the system scheme and writes nothing on mount', () => {
    const storage = memoryStorage();
    install(storage);

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
    expect(screen.getByTestId('scheme')).toHaveTextContent('system');
    expect(storage.writes).toEqual([]);
  });

  it('ignores the legacy key that every old browser holds', () => {
    const storage = memoryStorage();
    storage.setItem(LEGACY_KEY, 'logbook');
    install(storage);

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
  });

  it('restores a persisted explicit choice', () => {
    const storage = memoryStorage();
    storage.setItem(THEME_STORAGE_KEY, JSON.stringify({ mode: 'material', scheme: 'dark' }));
    install(storage);

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('material');
    expect(screen.getByTestId('scheme')).toHaveTextContent('dark');
  });

  it('keeps the valid half of a partly corrupt record', () => {
    const storage = memoryStorage();
    storage.setItem(THEME_STORAGE_KEY, JSON.stringify({ mode: 'neon', scheme: 'dark' }));
    install(storage);

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
    expect(screen.getByTestId('scheme')).toHaveTextContent('dark');
  });

  it('falls back to the defaults for unreadable JSON', () => {
    const storage = memoryStorage();
    storage.setItem(THEME_STORAGE_KEY, '{not json');
    install(storage);

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
    expect(screen.getByTestId('scheme')).toHaveTextContent('system');
  });

  it('falls back to the defaults for a non-object record', () => {
    const storage = memoryStorage();
    storage.setItem(THEME_STORAGE_KEY, '"dark"');
    install(storage);

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
  });

  it('persists both settings under the new key only on an explicit change', async () => {
    const storage = memoryStorage();
    install(storage);

    renderInProvider();
    await userEvent.click(screen.getByRole('button', { name: 'to dark' }));

    expect(screen.getByTestId('scheme')).toHaveTextContent('dark');
    expect(storage.writes).toEqual([THEME_STORAGE_KEY]);
    expect(JSON.parse(storage.getItem(THEME_STORAGE_KEY) ?? '')).toEqual({ mode: 'taskoid', scheme: 'dark', density: 'comfortable' });

    await userEvent.click(screen.getByRole('button', { name: 'to material' }));

    expect(screen.getByTestId('mode')).toHaveTextContent('material');
    expect(JSON.parse(storage.getItem(THEME_STORAGE_KEY) ?? '')).toEqual({ mode: 'material', scheme: 'dark', density: 'comfortable' });
    expect(storage.getItem(LEGACY_KEY)).toBeNull();
  });

  it('applies an explicit dark scheme to the document in taskoid mode', async () => {
    install(memoryStorage());

    renderInProvider();
    await userEvent.click(screen.getByRole('button', { name: 'to dark' }));

    expect(document.documentElement).toHaveAttribute('data-taskoid-scheme', 'dark');
  });

  it('keeps the app mounted across mode switches, so local state survives', async () => {
    install(memoryStorage());
    const Switcher = () => {
      const { setMode } = useThemeMode();
      return (
        <>
          {(['material', 'logbook', 'taskoid'] as const).map((mode) => (
            <button key={mode} type="button" onClick={() => setMode(mode)}>
              {`mode ${mode}`}
            </button>
          ))}
        </>
      );
    };
    render(
      <ThemeModeProvider>
        <Switcher />
        <input aria-label="draft" />
      </ThemeModeProvider>,
    );
    const draft = screen.getByLabelText('draft');
    await userEvent.type(draft, 'half-typed');

    for (const mode of ['material', 'logbook', 'taskoid']) {
      await userEvent.click(screen.getByRole('button', { name: `mode ${mode}` }));
      expect(screen.getByLabelText('draft')).toBe(draft);
    }
    expect(draft).toHaveValue('half-typed');
  });

  it('falls back to the defaults when reading storage throws', () => {
    install({
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => undefined,
    });

    renderInProvider();

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
  });

  it('keeps working when writing storage throws', async () => {
    install({
      getItem: () => null,
      setItem: () => {
        throw new Error('storage blocked');
      },
    });

    renderInProvider();
    await userEvent.click(screen.getByRole('button', { name: 'to material' }));

    expect(screen.getByTestId('mode')).toHaveTextContent('material');
  });
});

describe('useThemeMode', () => {
  it('exposes an inert default outside a provider', async () => {
    install(memoryStorage());

    render(<Probe />);
    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');

    await userEvent.click(screen.getByRole('button', { name: 'to material' }));
    await userEvent.click(screen.getByRole('button', { name: 'to dark' }));

    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
    expect(screen.getByTestId('scheme')).toHaveTextContent('system');
  });
});
