import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeModeProvider, useThemeMode } from '../../theme-mode.js';
import { ThemeSwitcher } from './ThemeSwitcher.js';

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
};

const State = () => {
  const { mode, scheme } = useThemeMode();
  return (
    <>
      <span data-testid="mode">{mode}</span>
      <span data-testid="scheme">{scheme}</span>
    </>
  );
};

const setup = () =>
  render(
    <ThemeModeProvider>
      <ThemeSwitcher />
      <State />
    </ThemeModeProvider>,
  );

const themeGroup = () => screen.getByRole('group', { name: 'theme' });
const schemeGroup = () => screen.getByRole('group', { name: 'color scheme' });

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

describe('ThemeSwitcher', () => {
  it('starts on taskoid and switches between all three modes', async () => {
    setup();
    expect(within(themeGroup()).getByRole('button', { name: 'Taskoid' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(within(themeGroup()).getByRole('button', { name: 'Material' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('material');

    await userEvent.click(within(themeGroup()).getByRole('button', { name: 'Logbook' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('logbook');

    await userEvent.click(within(themeGroup()).getByRole('button', { name: 'Taskoid' }));
    expect(screen.getByTestId('mode')).toHaveTextContent('taskoid');
  });

  it('ignores a toggle that would deselect the active mode', async () => {
    setup();

    await userEvent.click(within(themeGroup()).getByRole('button', { name: 'Material' }));
    await userEvent.click(within(themeGroup()).getByRole('button', { name: 'Material' }));

    expect(screen.getByTestId('mode')).toHaveTextContent('material');
  });

  it('switches the color scheme in taskoid mode and ignores a deselect', async () => {
    setup();
    expect(within(schemeGroup()).getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(within(schemeGroup()).getByRole('button', { name: 'Dark' }));
    expect(screen.getByTestId('scheme')).toHaveTextContent('dark');

    await userEvent.click(within(schemeGroup()).getByRole('button', { name: 'Dark' }));
    expect(screen.getByTestId('scheme')).toHaveTextContent('dark');

    await userEvent.click(within(schemeGroup()).getByRole('button', { name: 'Light' }));
    expect(screen.getByTestId('scheme')).toHaveTextContent('light');
  });

  it('disables the color scheme for the light-only modes', async () => {
    setup();

    await userEvent.click(within(themeGroup()).getByRole('button', { name: 'Logbook' }));

    for (const name of ['System', 'Light', 'Dark']) {
      expect(within(schemeGroup()).getByRole('button', { name })).toBeDisabled();
    }
    expect(within(schemeGroup()).getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
  });
});
