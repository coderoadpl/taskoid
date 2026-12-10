import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { API_ROUTES, envelopeSchema, projectWireSchema, taskCreateOutputSchema, taskGetOutputSchema } from '@taskoid/contract';

import { pressPaletteShortcut } from './palette-shortcut.js';

interface Seeded {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
}

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const seedProject = async (page: Page, key: string, titles: readonly string[]) => {
  const origin = new URL(page.url()).origin;
  const created = await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key, name: `Palette ${key}` } });
  const project = envelopeSchema(projectWireSchema).parse(await created.json());
  if (!project.ok) throw new Error(`Project fixture failed: ${project.detail}`);
  const tasks: Seeded[] = [];
  for (const title of titles) {
    const response = await page.request.post(API_ROUTES.tasks.path, { headers: { origin }, data: { projectId: project.data.id, title } });
    expect(response.status(), await response.text()).toBe(200);
    const result = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
    if (!result.ok) throw new Error('Task fixture failed');
    tasks.push({ id: result.data.task.id, ref: result.data.task.ref, title });
  }
  return { projectId: project.data.id, name: project.data.name, tasks };
};

const readTask = async (page: Page, ref: string) => {
  const response = await page.request.get(`/api/v1/tasks/${ref}`);
  if (response.status() === 404) return null;
  const result = envelopeSchema(taskGetOutputSchema).parse(await response.json());
  if (!result.ok) throw new Error(`Task read failed: ${result.detail}`);
  return result.data.task;
};

const keyFor = (base: string, testInfo: TestInfo) => (testInfo.retry === 0 ? base : `${base}R`);

const openPalette = async (page: Page, title = 'Command palette', input = 'Type a command or search') => {
  await pressPaletteShortcut(page);
  const palette = page.getByRole('dialog', { name: title });
  const field = palette.getByRole('combobox', { name: input });
  await expect(field).toBeFocused();
  return { palette, field };
};

const option = (palette: Locator, label: string) => palette.getByRole('option', { name: new RegExp(`^${label}`, 'u') });

const activeOptionId = (field: Locator) => field.getAttribute('aria-activedescendant');

test('Ctrl+K opens from a text field, filters, steps with the arrows, runs a view on Enter and Escape gives focus back', async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, tasks } = await seedProject(page, keyFor('PLA', testInfo), ['Palette focus']);
  const [task] = tasks;
  if (task === undefined) throw new Error('Fixture task missing');
  await page.goto(`/app/tasks?project=${projectId}&task=${task.ref}`);
  const title = page.getByRole('complementary', { name: `Task ${task.ref}` }).getByRole('textbox', { name: 'Task title' });
  await expect(title).toHaveValue(task.title);
  await title.focus();

  const { palette, field } = await openPalette(page);
  for (const group of ['Commands', 'Views', 'Projects', 'Appearance', 'Tasks']) {
    await expect(palette.getByRole('group', { name: group, exact: true })).toBeVisible();
  }
  const quickAdd = option(palette, 'Quick add a task');
  await expect(quickAdd.locator('svg')).toBeVisible();
  await expect(quickAdd.locator('[data-kbd]')).toHaveText('Q');
  const complete = option(palette, 'Complete or reopen');
  await expect(complete).toContainText(task.ref);
  await expect(complete.locator('[data-kbd]')).toHaveText('E');

  const options = palette.getByRole('option');
  const start = await activeOptionId(field);
  expect(start).toBe(await options.first().getAttribute('id'));
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  expect(await activeOptionId(field)).toBe(await options.nth(1).getAttribute('id'));
  await page.keyboard.press('ArrowUp');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  expect(await activeOptionId(field)).toBe(start);

  await field.fill('upcom');
  await expect(options.first()).toHaveText(/^Upcoming/u);
  await expect(options.first().locator('[data-kbd]')).toHaveText('GU');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page).toHaveURL(/\/app\/upcoming$/u);

  await page.goto(`/app/tasks?project=${projectId}`);
  const row = page.getByRole('button', { name: task.title, exact: true });
  await row.focus();
  const again = await openPalette(page);
  await page.keyboard.press('Escape');
  await expect(again.palette).toBeHidden();
  await expect(row).toBeFocused();
});

test('finds projects and tasks by name or number and opens them', async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, name, tasks } = await seedProject(page, keyFor('PLF', testInfo), ['Find the gasket']);
  const [task] = tasks;
  if (task === undefined) throw new Error('Fixture task missing');
  await page.goto('/app/inbox');
  await expect(page.getByRole('main').getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();

  const projects = await openPalette(page);
  await projects.field.fill(name);
  const project = projects.palette.getByRole('group', { name: 'Projects', exact: true }).getByRole('option', { name, exact: true });
  await expect(project).toBeVisible();
  await project.click();
  await expect(page).toHaveURL(new RegExp(`[?&]project=${projectId}`, 'u'));
  await expect(page.getByRole('button', { name: task.title, exact: true })).toBeVisible();

  const search = await openPalette(page);
  await search.field.fill(task.ref.toLowerCase());
  const found = search.palette.getByRole('group', { name: 'Tasks', exact: true }).getByRole('option').first();
  await expect(found).toContainText(task.title);
  await expect(found).toContainText(`${task.ref} · ${name}`);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary', { name: `Task ${task.ref}` })).toBeVisible();

  await page.getByRole('main').getByRole('button', { name: task.title, exact: true }).focus();
  await page.keyboard.press('/');
  const tasksOnly = page.getByRole('dialog', { name: 'Command palette' });
  const field = tasksOnly.getByRole('combobox', { name: 'Search tasks by number or title' });
  await expect(field).toBeFocused();
  await field.fill('gasket');
  await expect(tasksOnly.getByRole('group')).toHaveCount(1);
  await expect(tasksOnly.getByRole('option').first()).toContainText(task.ref);
  await page.keyboard.press('Escape');
  await expect(tasksOnly).toBeHidden();
});

test('runs the task commands on the cursor task with their keys, including delete with undo, and opens quick add and the cheat sheet', async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, tasks } = await seedProject(page, keyFor('PLC', testInfo), ['Command target']);
  const [task] = tasks;
  if (task === undefined) throw new Error('Fixture task missing');
  await page.goto(`/app/tasks?project=${projectId}`);
  const row = page.locator(`[data-shortcut-row="${task.id}"]`);
  await expect(row).toBeVisible();
  await page.keyboard.press('j');
  await expect(row).toHaveAttribute('data-cursor', '');

  const listed = await openPalette(page);
  const commands = listed.palette.getByRole('group', { name: 'Commands', exact: true });
  for (const [label, kbd] of [
    ['Quick add a task', 'Q'], ['Complete or reopen', 'E'], ['Change status', 'S'], ['Set priority', 'P'], ['Set the due date', 'D'],
    ['Edit labels', 'L'], ['Assign', 'A'], ['Move to a project', 'M'], ['Delete the task', ''], ['Keyboard shortcuts', '?'],
  ] as const) {
    await expect(option(commands, label).locator('[data-kbd]')).toHaveText(kbd);
  }
  await expect(option(commands, 'Delete the task').locator('[data-kbd]').getByRole('img', { name: 'Backspace' })).toBeVisible();
  for (const label of ['Set the epic', 'Sign out']) await expect(option(commands, label)).toBeVisible();
  await page.keyboard.press('Escape');

  const run = async (label: string) => {
    const { palette, field } = await openPalette(page);
    await field.fill(label);
    await option(palette, label).click();
    await expect(palette).toBeHidden();
  };

  await run('Complete or reopen');
  await expect(page.getByRole('status').filter({ hasText: `Completed ${task.ref}` })).toBeVisible();
  await expect.poll(async () => (await readTask(page, task.ref))?.completedAt ?? null).not.toBeNull();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await readTask(page, task.ref))?.completedAt).toBeNull();

  await run('Set priority');
  const priority = page.getByRole('dialog', { name: 'Set priority' });
  await priority.getByRole('option', { name: /^P2/u }).click();
  await expect.poll(async () => (await readTask(page, task.ref))?.priority).toBe(2);

  await run('Set the epic');
  const epic = page.getByRole('dialog', { name: 'Set the epic' });
  await expect(epic.getByRole('option', { name: /^No epic/u })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(epic).toBeHidden();

  await run('Delete the task');
  await expect(page.getByRole('status').filter({ hasText: `Deleted ${task.ref}` })).toBeVisible();
  await expect.poll(() => readTask(page, task.ref)).toBeNull();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await readTask(page, task.ref))?.ref).toBe(task.ref);
  await expect(row).toBeVisible();

  await run('Quick add a task');
  const quickAdd = page.getByRole('main').getByRole('textbox', { name: 'New task title' });
  await expect(quickAdd).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(quickAdd).toBeHidden();

  await run('Keyboard shortcuts');
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet.getByRole('heading', { name: 'Anywhere' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('Tab cycles the scope with a labelled footer, the copy commands fill the clipboard and F6 steps focus through the regions', async ({ page }, testInfo) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, tasks } = await seedProject(page, keyFor('PLS', testInfo), ['Scoped target']);
  const [task] = tasks;
  if (task === undefined) throw new Error('Fixture task missing');
  await page.goto(`/app/tasks?project=${projectId}`);
  const row = page.locator(`[data-shortcut-row="${task.id}"]`);
  await expect(row).toBeVisible();
  await page.keyboard.press('j');
  await expect(row).toHaveAttribute('data-cursor', '');

  const { palette } = await openPalette(page);
  const field = palette.getByRole('combobox');
  const scope = palette.getByLabel('Search scope');
  const commands = palette.getByRole('group', { name: 'Commands', exact: true });
  const found = palette.getByRole('group', { name: 'Tasks', exact: true });
  await expect(scope).toHaveText('Everything');
  const footer = palette.getByRole('note', { name: 'Palette keys' });
  await expect(footer).toHaveText('↑↓navigateopenTabscopeEscclose');
  await expect(footer.getByRole('img', { name: 'Enter' })).toBeVisible();
  expect((await footer.boundingBox())?.height).toBe(40);
  await field.fill('Scoped');
  await expect(found).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(scope).toHaveText('Tasks');
  await expect(field).toHaveAccessibleName('Search tasks by number or title');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Scoped');
  await expect(found.getByRole('option', { name: new RegExp(`^Scoped target ${task.ref}`, 'u') })).toBeVisible();
  await expect(commands).toHaveCount(0);
  await field.fill('');
  await page.keyboard.press('Tab');
  await expect(scope).toHaveText('Commands');
  await expect(commands).toBeVisible();
  await expect(found).toHaveCount(0);
  await expect(palette.getByRole('group', { name: 'Views', exact: true })).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(scope).toHaveText('Tasks');
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  for (const [label, expected] of [
    ['Copy reference', (text: string) => expect(text).toBe(task.ref)],
    ['Copy link', (text: string) => {
      const link = new URL(text);
      expect(link.pathname).toBe('/app/tasks');
      expect(link.searchParams.get('task')).toBe(task.ref);
      expect(link.searchParams.get('project')).toBe(projectId);
    }],
  ] as const) {
    const opened = await openPalette(page);
    await opened.field.fill(label);
    await option(opened.palette, label).click();
    await expect(opened.palette).toBeHidden();
    await expect.poll(clipboard).not.toBe('');
    expected(await clipboard());
    await page.evaluate(() => navigator.clipboard.writeText(''));
  }

  const region = () => page.evaluate(() => {
    const active = document.activeElement;
    if (active?.closest('.task-inspector') instanceof Element) return 'inspector';
    return active?.closest('[data-focus-region]')?.getAttribute('data-focus-region') ?? null;
  });
  await row.locator('[data-row-open]').focus();
  await page.keyboard.press('F6');
  await expect.poll(region).toBe('sidebar');
  await page.keyboard.press('F6');
  await expect.poll(region).toBe('main');
  await expect(row.locator('[data-row-open]')).toBeFocused();
  await page.keyboard.press('o');
  await expect(page.getByRole('complementary', { name: `Task ${task.ref}` })).toBeVisible();
  await row.locator('[data-row-open]').focus();
  await page.keyboard.press('F6');
  await expect.poll(region).toBe('inspector');
  await page.keyboard.press('F6');
  await expect.poll(region).toBe('sidebar');
  for (const edge of [page.getByRole('button', { name: 'Switch tenant' }), page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Settings' })]) {
    await edge.focus();
    await expect.poll(region).toBe('sidebar');
    await page.keyboard.press('F6');
    await expect.poll(region).toBe('main');
  }
});

test('wraps the palette key hints at phone width so none is clipped by the paper', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 360, height: 780 });
  const { palette } = await openPalette(page);
  const footer = palette.getByRole('note', { name: 'Palette keys' });
  await expect(footer).toHaveText('↑↓navigateopenTabscopeEscclose');
  await expect(footer.getByRole('img', { name: 'Enter' })).toBeVisible();
  const paper = await palette.boundingBox();
  const area = await footer.boundingBox();
  if (paper === null || area === null) throw new Error('Palette not laid out');
  expect(paper.width).toBeLessThanOrEqual(360);
  const hints = footer.locator(':scope > span');
  await expect(hints).toHaveCount(4);
  for (const hint of await hints.all()) {
    const box = await hint.boundingBox();
    if (box === null) throw new Error('Hint not laid out');
    expect(box.x).toBeGreaterThanOrEqual(paper.x);
    expect(box.x + box.width).toBeLessThanOrEqual(paper.x + paper.width);
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
  }
  expect(area.y + area.height).toBeLessThanOrEqual(paper.y + paper.height + 0.5);
  expect(await footer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('switches color, density, theme and language from the palette and speaks Polish once the language changes', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

  const pick = async (label: string, title?: string, input?: string) => {
    const { palette, field } = await openPalette(page, title, input);
    await field.fill(label);
    await palette.getByRole('option', { name: label, exact: true }).click();
    await expect(palette).toBeHidden();
  };

  await pick('Color: Dark');
  await expect(page.locator('html')).toHaveAttribute('data-taskoid-scheme', 'dark');
  await pick('Density: Compact');
  await expect(page.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await pick('Theme: Logbook');
  await expect(page.getByRole('button', { name: 'Logbook', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await pick('Language: Polski');
  await expect(page.getByRole('heading', { name: 'Ustawienia', level: 1 })).toBeVisible();
  const { palette } = await openPalette(page, 'Paleta poleceń', 'Wpisz polecenie lub szukaj');
  for (const group of ['Polecenia', 'Widoki', 'Projekty', 'Wygląd']) {
    await expect(palette.getByRole('group', { name: group, exact: true })).toBeVisible();
  }
  await expect(option(palette, 'Szybko dodaj zadanie')).toBeVisible();
  await expect(option(palette, 'Język: English')).toBeVisible();
  await page.keyboard.press('Escape');
  await pick('Język: English', 'Paleta poleceń', 'Wpisz polecenie lub szukaj');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
});

test('signs out from the palette', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/inbox');
  await expect(page.getByRole('main').getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  const { palette, field } = await openPalette(page);
  await field.fill('sign out');
  await expect(palette.getByRole('option').first()).toHaveText(/^Sign out/u);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/login$/u);
  await expect(page.locator('#login-email')).toBeVisible();
  await page.goto('/app/inbox');
  await expect(page).toHaveURL(/\/login$/u);
});
