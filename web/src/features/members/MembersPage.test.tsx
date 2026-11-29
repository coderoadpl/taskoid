import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';

import { LocaleProvider } from '../../i18n/locale.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { MembersPage } from './MembersPage.js';

it('rejects an invalid member email with a Polish message', async () => {
  server.use(http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: [] } })));
  renderWithProviders(<LocaleProvider workspaceLocale="pl"><MembersPage /></LocaleProvider>);

  const email = screen.getByLabelText('Adres e-mail członka');
  expect(email.closest('form')).toHaveAttribute('novalidate');
  await userEvent.type(email, 'niepoprawny');
  await userEvent.click(screen.getByRole('button', { name: 'Dodaj ↵' }));

  expect(email).toHaveAccessibleDescription('Wpisz poprawny adres e-mail');
});
