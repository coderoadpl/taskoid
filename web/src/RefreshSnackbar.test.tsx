import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { RefreshSnackbar } from './RefreshSnackbar.js';
import { refreshToastStore } from './refresh-toast.js';

afterEach(() => act(() => refreshToastStore.dismiss()));

describe('RefreshSnackbar', () => {
  it('renders nothing while there is no toast', () => {
    render(<RefreshSnackbar />);

    expect(screen.queryByText(/couldn't refresh/)).not.toBeInTheDocument();
  });

  it('shows the refresh-failure notice pushed from the store', async () => {
    render(<RefreshSnackbar />);

    act(() => refreshToastStore.show('server exploded'));

    expect(await screen.findByText("couldn't refresh — server exploded")).toBeInTheDocument();
  });

  it('dismisses the notice from its close button', async () => {
    render(<RefreshSnackbar />);
    act(() => refreshToastStore.show('server exploded'));

    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));

    await waitFor(() => expect(screen.queryByText(/couldn't refresh/)).not.toBeInTheDocument());
  });

  it('sits 24 px above the bottom and centers on the main region beside the sidebar', async () => {
    render(<RefreshSnackbar />);
    act(() => refreshToastStore.show('server exploded'));

    const toast = (await screen.findByRole('status')).parentElement;
    expect(toast).toHaveStyle({ bottom: '24px' });
    expect(document.head.textContent).toContain('left:calc(50% + var(--taskoid-sidebar-width, 0px) / 2)');
  });
});
