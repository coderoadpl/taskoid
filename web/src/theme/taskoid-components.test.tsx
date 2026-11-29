import { Button, IconButton } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { createTaskoidTheme } from './taskoid-theme.js';

const renderTaskoid = (ui: ReactNode) =>
  render(
    <ThemeProvider theme={createTaskoidTheme()} storageManager={null}>
      {ui}
    </ThemeProvider>,
  );

const styleOf = (name: string) => getComputedStyle(screen.getByRole('button', { name }));

describe('taskoid button overrides', () => {
  it('restyle only brand-colored buttons, so an error button keeps its palette color', () => {
    renderTaskoid(
      <>
        <Button>Quiet</Button>
        <Button color="error">Delete</Button>
        <Button variant="outlined" color="error">Revoke</Button>
      </>,
    );

    expect(styleOf('Quiet').color).toBe('var(--mui-palette-taskoid-text-secondary)');
    expect(styleOf('Delete').color).toBe('var(--variant-textcolor)');
    expect(styleOf('Delete').getPropertyValue('--variant-textColor')).toBe('var(--mui-palette-error-main)');
    expect(styleOf('Revoke').color).toBe('var(--variant-outlinedcolor)');
    expect(styleOf('Revoke').getPropertyValue('--variant-outlinedColor')).toBe('var(--mui-palette-error-main)');
  });
});

describe('taskoid focus ring', () => {
  it('outlines a keyboard-focused icon button in the accent', async () => {
    renderTaskoid(<IconButton aria-label="Open sidebar">≡</IconButton>);

    await userEvent.tab();

    expect(screen.getByRole('button', { name: 'Open sidebar' })).toHaveFocus();
    expect(styleOf('Open sidebar').outline).toBe('2px solid var(--mui-palette-taskoid-accent)');
  });
});
