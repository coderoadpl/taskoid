import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeModeProvider, useThemeMode } from '../../theme-mode.js';
import { WorkspaceMenu } from './WorkspaceMenu.js';

const Mode = () => <span data-testid="mode">{useThemeMode().mode}</span>;

const menuTree = (ready = true) => (
  <ThemeModeProvider>
    <WorkspaceMenu
      name="Acme"
      hue={200}
      email="demo@taskoid.test"
      signingOut={false}
      onSignOut={() => undefined}
      ready={ready}
      renderItems={() => null}
    />
    <Mode />
  </ThemeModeProvider>
);
const renderMenu = (ready = true) => render(menuTree(ready));

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('WorkspaceMenu appearance', () => {
  it('reaches the theme and color choices with the arrow keys and applies one with Enter', async () => {
    renderMenu();

    screen.getByRole('button', { name: 'Switch tenant' }).focus();
    await userEvent.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    const logbook = within(menu).getByRole('menuitemradio', { name: 'Logbook' });

    for (let step = 0; step < 6 && document.activeElement !== logbook; step += 1) {
      await userEvent.keyboard('{ArrowDown}');
    }
    expect(logbook).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    expect(screen.getByTestId('mode')).toHaveTextContent('logbook');
    expect(within(menu).getByRole('menuitemradio', { name: 'Logbook' })).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getByRole('menuitemradio', { name: 'Taskoid' })).toHaveAttribute('aria-checked', 'false');
    expect(within(menu).getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('labels each choice group for assistive technology', async () => {
    renderMenu();

    await userEvent.click(screen.getByRole('button', { name: 'Switch tenant' }));
    const menu = await screen.findByRole('menu');

    expect(within(menu).getByRole('group', { name: 'Theme' })).toContainElement(
      within(menu).getByRole('menuitemradio', { name: 'Material' }),
    );
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Dark' }));
    expect(within(menu).getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getByRole('group', { name: 'Color' })).toBeInTheDocument();
  });
});

describe('WorkspaceMenu readiness', () => {
  it('holds a requested open until its rows have settled, so no choice shifts under the pointer', async () => {
    const view = renderMenu(false);
    const trigger = screen.getByRole('button', { name: 'Switch tenant' });

    await userEvent.click(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    view.rerender(menuTree(true));
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });
});
