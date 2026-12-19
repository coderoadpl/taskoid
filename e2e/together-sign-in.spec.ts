import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const TOGETHER_APP = 'http://localhost:29391';
const SUBJECT_CONTROL = 'http://127.0.0.1:29392/__e2e/subject';
const DENIED_SUBJECT = 'e2e-intruder-subject';

const useSubject = async (request: APIRequestContext, subject: string): Promise<void> => {
  const response = await request.put(SUBJECT_CONTROL, { data: subject });
  expect(response.status()).toBe(204);
};

const togetherButton = (page: Page) => page.getByRole('button', { name: 'continue with Together' });

test.describe.configure({ mode: 'serial' });

test.afterEach(async ({ request }) => {
  await useSubject(request, '');
});

test('a dormant instance shows no Together sign-in', async ({ page }) => {
  await page.goto('/login');
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.getByRole('button', { name: /sign in/i })).toBeVisible();
  await expect(togetherButton(page)).toHaveCount(0);
});

test('the linked Together owner lands on the app beside the password form', async ({ page }) => {
  await page.goto(`${TOGETHER_APP}/login`);
  await expect(page.locator('#login-password')).toBeVisible();
  await togetherButton(page).click();

  await expect(page).toHaveURL(`${TOGETHER_APP}/app`);
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
});

test('another Together subject is denied and sees only its own id', async ({ page, request }) => {
  await useSubject(request, DENIED_SUBJECT);
  await page.goto(`${TOGETHER_APP}/login`);
  await togetherButton(page).click();

  await expect(page).toHaveURL(`${TOGETHER_APP}/login?error=sign_in_denied#subject=${DENIED_SUBJECT}`);
  await expect(page.getByText('This Together account cannot sign in to this instance.')).toBeVisible();
  await expect(page.getByText(`Your Together account id: ${DENIED_SUBJECT}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toHaveCount(0);
});

test('a replayed callback URL fails even with the original binder cookie', async ({ page, request }) => {
  const callback = page.waitForRequest((sent) => new URL(sent.url()).pathname.endsWith('/together/callback'));
  await page.goto(`${TOGETHER_APP}/login`);
  await togetherButton(page).click();
  const sent = await callback;
  const cookie = (await sent.allHeaders())['cookie'] ?? '';
  await expect(page).toHaveURL(`${TOGETHER_APP}/app`);
  expect(cookie).not.toBe('');

  const replay = await request.get(sent.url(), { headers: { cookie }, maxRedirects: 0 });
  expect(replay.status()).toBe(302);
  expect(replay.headers()['location']).toBe(`${TOGETHER_APP}/login?error=sign_in_failed`);
  expect(replay.headers()['set-cookie'] ?? '').not.toContain('session_token=');

  await page.context().clearCookies();
  await page.goto(`${TOGETHER_APP}/login?error=sign_in_failed`);
  await expect(page.getByText('Sign-in with Together did not complete. Try again.')).toBeVisible();
});
