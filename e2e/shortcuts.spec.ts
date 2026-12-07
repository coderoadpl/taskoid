import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  API_ROUTES, envelopeSchema, labelWriteOutputSchema, pageSchema, projectWireSchema, sectionWriteOutputSchema, statusWireSchema, taskCreateOutputSchema,
  taskGetOutputSchema, toProblem,
} from '@taskoid/contract';
import { availableShortcuts, SHORTCUTS } from '@taskoid/domain';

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

const originOf = (page: Page) => new URL(page.url()).origin;

const keyFor = (base: string, testInfo: TestInfo) => (testInfo.retry === 0 ? base : `${base}R`);

const seedProject = async (page: Page, key: string, titles: readonly string[]) => {
  const origin = originOf(page);
  const created = await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key, name: `Keys ${key}` } });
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

const readTask = async (page: Page, idOrRef: string) => {
  const response = await page.request.get(`/api/v1/tasks/${idOrRef}`);
  if (response.status() === 404) return null;
  const result = envelopeSchema(taskGetOutputSchema).parse(await response.json());
  if (!result.ok) throw new Error(`Task read failed: ${result.detail}`);
  return result.data.task;
};

const statusesOf = async (page: Page, projectId: string) => {
  const statuses = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await page.request.get(`${API_ROUTES.statuses.path}?projectId=${projectId}`)).json());
  if (!statuses.ok) throw new Error('Statuses fixture failed');
  return (name: string) => {
    const found = statuses.data.items.find((status) => status.name === name);
    if (found === undefined) throw new Error(`Missing status ${name}`);
    return found.id;
  };
};

const patchTask = async (page: Page, id: string, data: Record<string, string>) => {
  const task = await readTask(page, id);
  if (task === null) throw new Error('Task to patch is missing');
  const response = await page.request.patch(API_ROUTES.taskUpdate.path.replace(':id', id), { headers: { origin: originOf(page), 'if-match': `"${task.version}"` }, data });
  expect(response.status(), await response.text()).toBe(200);
};

const rowOf = (page: Page, task: Seeded) => page.locator(`[data-shortcut-row="${task.id}"]`);

const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

const undo = async (page: Page, text: string) => {
  const shown = toast(page, text);
  await expect(shown).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(shown).toBeHidden();
};

const openList = async (page: Page, projectId: string, first: Seeded) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/tasks?project=${projectId}`);
  await expect(page.getByRole('button', { name: first.title, exact: true })).toBeVisible();
};

const press = async (page: Page, keys: string) => {
  for (const key of keys.split(' ')) await page.keyboard.press(key);
};

const ringsIn = (root: Locator) => root.evaluate((element) => [element, ...element.querySelectorAll('*')].filter((node) => {
  const style = getComputedStyle(node);
  return (style.outlineStyle !== 'none' && style.outlineWidth !== '0px') || /(^|, )rgba?\([^)]*\) 0px 0px 0px 2px/u.test(style.boxShadow);
}).length);

const cursorOn = async (row: Locator) => {
  await expect(row).toHaveAttribute('data-cursor', '');
  await expect(row.locator('[data-row-open]')).toBeFocused();
};

test('q opens quick add, g i/t/u/b go to their views, a broken sequence times out and ? lists every shortcut in two columns', async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  await page.goto('/app/settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

  await press(page, 'q');
  const quickAdd = page.getByRole('dialog', { name: 'Quick add' });
  await expect(quickAdd.getByLabel('New task title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(quickAdd).toBeHidden();

  for (const [keys, path, search] of [
    ['g t', '/app/today', ''],
    ['g u', '/app/upcoming', ''],
    ['g b', '/app/tasks', '?view=board'],
    ['g i', '/app/inbox', ''],
  ] as const) {
    await press(page, keys);
    await expect(page).toHaveURL((url) => url.pathname === path && url.search === search);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  }

  await press(page, 'g');
  await page.clock.fastForward(1500);
  await press(page, 't');
  await expect(page.getByRole('main').getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/inbox$/u);

  const invoker = page.getByRole('link', { name: 'Settings', exact: true });
  await invoker.focus();
  await press(page, 'Shift+?');
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet.getByRole('heading', { name: 'Anywhere' })).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Lists, board and task' })).toBeVisible();
  await expect(sheet.locator('[data-shortcut]')).toHaveCount(availableShortcuts().length);
  for (const binding of SHORTCUTS.filter((candidate) => !candidate.available)) {
    await expect(sheet.locator(`[data-shortcut="${binding.id}"]`)).toHaveCount(0);
  }
  expect(Math.round((await sheet.boundingBox())?.width ?? 0)).toBe(640);
  const global = await sheet.getByRole('heading', { name: 'Anywhere' }).boundingBox();
  const tasks = await sheet.getByRole('heading', { name: 'Lists, board and task' }).boundingBox();
  expect(global !== null && tasks !== null && Math.abs(global.y - tasks.y) < 2 && tasks.x > global.x + 200).toBe(true);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(invoker).toBeFocused();
});

test('j/k move the cursor, x marks, Escape clears the marks, e completes them with undo and Enter or o opens the cursor task', async ({ page }, testInfo) => {
  await signIn(page);
  const { projectId, tasks } = await seedProject(page, keyFor('KBC', testInfo), ['Cursor one', 'Cursor two', 'Cursor three']);
  const [one, two, three] = tasks;
  if (one === undefined || two === undefined || three === undefined) throw new Error('Fixture rows missing');
  await openList(page, projectId, one);

  await press(page, 'j');
  await cursorOn(rowOf(page, one));
  await expect(rowOf(page, one).locator('[data-row-open]')).toHaveCSS('outline-style', 'none');
  expect(await ringsIn(rowOf(page, one))).toBe(1);
  await press(page, 'j j');
  await cursorOn(rowOf(page, three));
  await press(page, 'k');
  await cursorOn(rowOf(page, two));
  await press(page, 'k');
  await cursorOn(rowOf(page, one));

  await press(page, 'x');
  await expect(rowOf(page, one)).toHaveAttribute('data-marked', '');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-marked]')).toHaveCount(0);

  await press(page, 'x j x');
  await expect(rowOf(page, one)).toHaveAttribute('data-marked', '');
  await expect(rowOf(page, two)).toHaveAttribute('data-marked', '');
  await press(page, 'e');
  await expect(toast(page, `Completed ${one.ref}, ${two.ref}`)).toBeVisible();
  await expect.poll(async () => (await readTask(page, one.ref))?.completedAt ?? null).not.toBeNull();
  await expect.poll(async () => (await readTask(page, two.ref))?.completedAt ?? null).not.toBeNull();
  await undo(page, 'Completed');
  await expect.poll(async () => (await readTask(page, one.ref))?.completedAt).toBeNull();
  await expect.poll(async () => (await readTask(page, two.ref))?.completedAt).toBeNull();
  await expect(rowOf(page, two)).toHaveAttribute('data-cursor', '');

  await rowOf(page, two).locator('[data-row-open]').focus();
  await press(page, 'o');
  await expect(page).toHaveURL(new RegExp(`[?&]task=${two.ref}`, 'u'));
  await expect(page.getByRole('complementary', { name: `Task ${two.ref}` })).toBeVisible();

  await rowOf(page, three).locator('[data-row-open]').focus();
  await cursorOn(rowOf(page, three));
  await press(page, 'Enter');
  await expect(page).toHaveURL(new RegExp(`[?&]task=${three.ref}`, 'u'));
  await expect(page.getByRole('complementary', { name: `Task ${three.ref}` })).toBeVisible();
});

test('on the board j/k walk the cards column by column past a collapsed Done column, x marks, e completes with undo and Enter or o opens the cursor card', async ({ page }, testInfo) => {
  await signIn(page);
  const { projectId, tasks } = await seedProject(page, keyFor('KBB', testInfo), ['Board todo', 'Board doing', 'Board done']);
  const [todo, doing, done] = tasks;
  if (todo === undefined || doing === undefined || done === undefined) throw new Error('Fixture cards missing');
  const status = await statusesOf(page, projectId);
  await patchTask(page, doing.id, { statusId: status('In progress') });
  await patchTask(page, done.id, { statusId: status('Done') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/tasks?project=${projectId}&view=board`);
  const cardOf = (task: Seeded) => page.locator(`[data-task-card="${task.id}"]`);
  const cursorAt = async (task: Seeded) => {
    await expect(cardOf(task)).toHaveAttribute('data-cursor', '');
    await expect(cardOf(task)).toBeFocused();
  };
  await expect(cardOf(doing)).toBeVisible();
  await expect(cardOf(done)).toHaveCount(0);

  await press(page, 'j');
  await cursorAt(todo);
  expect(await ringsIn(cardOf(todo))).toBe(1);
  await press(page, 'j');
  await cursorAt(doing);
  await press(page, 'j');
  await cursorAt(doing);
  await press(page, 'k');
  await cursorAt(todo);

  await press(page, 'x j x');
  await expect(cardOf(todo)).toHaveAttribute('data-marked', '');
  await expect(cardOf(doing)).toHaveAttribute('data-marked', '');
  await press(page, 'e');
  await expect(toast(page, `Completed ${todo.ref}, ${doing.ref}`)).toBeVisible();
  await expect.poll(async () => (await readTask(page, doing.ref))?.completedAt ?? null).not.toBeNull();
  await undo(page, 'Completed');
  await expect.poll(async () => (await readTask(page, todo.ref))?.statusId).toBe(status('Todo'));
  await expect.poll(async () => (await readTask(page, doing.ref))?.statusId).toBe(status('In progress'));
  await expect(cardOf(doing)).toBeVisible();

  await page.getByRole('button', { name: /^Expand Done/u }).click();
  await expect(cardOf(done)).toBeVisible();
  await cardOf(doing).focus();
  await cursorAt(doing);
  await press(page, 'j');
  await cursorAt(done);

  await press(page, 'o');
  await expect(page).toHaveURL(new RegExp(`[?&]task=${done.ref}`, 'u'));
  await expect(page.getByRole('complementary', { name: `Task ${done.ref}` })).toBeVisible();
  await cardOf(todo).focus();
  await cursorAt(todo);
  await press(page, 'Enter');
  await expect(page).toHaveURL(new RegExp(`[?&]task=${todo.ref}`, 'u'));
  await expect(page.getByRole('complementary', { name: `Task ${todo.ref}` })).toBeVisible();
});

test('s/p/d/l/a/m open their pickers on the cursor task and change it with undo; Backspace and Delete delete with undo', async ({ page }, testInfo) => {
  await signIn(page);
  const key = keyFor('KBP', testInfo);
  const origin = originOf(page);
  const target = await seedProject(page, `${key}M`, []);
  const labelResponse = await page.request.post(API_ROUTES.labelCreate.path, { headers: { origin }, data: { name: `Picked ${key}`, color: 'violet' } });
  expect(labelResponse.status(), await labelResponse.text()).toBe(200);
  const label = envelopeSchema(labelWriteOutputSchema).parse(await labelResponse.json());
  if (!label.ok || !('id' in label.data)) throw new Error('Label fixture failed');
  const labelId = label.data.id;
  const { projectId, tasks } = await seedProject(page, key, ['Picker one', 'Picker two', 'Picker three']);
  const [one, two, three] = tasks;
  if (one === undefined || two === undefined || three === undefined) throw new Error('Fixture rows missing');
  const before = await readTask(page, one.ref);
  if (before === null) throw new Error('Fixture task missing');
  await openList(page, projectId, one);
  await press(page, 'j');
  await cursorOn(rowOf(page, one));

  const pick = async (shortcut: string, title: string, choose: (picker: Locator) => Promise<void>) => {
    await press(page, shortcut);
    const picker = page.getByRole('dialog', { name: title });
    await expect(picker.getByRole('combobox', { name: title })).toBeFocused();
    const write = page.waitForResponse((response) => response.request().method() === 'PATCH'
      && new URL(response.url()).pathname === API_ROUTES.taskUpdate.path.replace(':id', one.id));
    const [response] = await Promise.all([write, choose(picker)]);
    expect(response.status(), await response.text()).toBe(200);
    await expect(picker).toBeHidden();
  };
  const current = async () => {
    const task = await readTask(page, one.id);
    if (task === null) throw new Error('Task gone');
    return task;
  };

  await pick('p', 'Set priority', (picker) => picker.getByRole('option', { name: /^P1/u }).click());
  await expect.poll(async () => (await current()).priority).toBe(1);
  await undo(page, `Updated ${one.ref}`);
  await expect.poll(async () => (await current()).priority).toBe(before.priority);

  await pick('s', 'Change status', (picker) => picker.getByRole('option', { name: /^In progress/u }).click());
  await expect.poll(async () => (await current()).statusId).not.toBe(before.statusId);
  await undo(page, `Updated ${one.ref}`);
  await expect.poll(async () => (await current()).statusId).toBe(before.statusId);

  await pick('d', 'Set the due date', async (picker) => {
    await picker.getByRole('combobox').fill('24/12/2026');
    await expect(picker.getByRole('option').first()).toContainText('Due on the typed day');
    await page.keyboard.press('Enter');
  });
  await expect.poll(async () => (await current()).due).toEqual({ kind: 'date', date: '2026-12-24' });
  await undo(page, `Updated ${one.ref}`);
  await expect.poll(async () => (await current()).due).toEqual(before.due);

  await pick('l', 'Edit labels', (picker) => picker.getByRole('option', { name: new RegExp(`^Picked ${key}`, 'u') }).click());
  await expect.poll(async () => (await current()).labelIds).toEqual([labelId]);
  await undo(page, `Updated ${one.ref}`);
  await expect.poll(async () => (await current()).labelIds).toEqual([]);

  await pick('a', 'Assign', (picker) => picker.getByRole('option', { name: /^Assign to me/u }).click());
  await expect.poll(async () => (await current()).assigneeActorId).not.toBeNull();
  await undo(page, `Updated ${one.ref}`);
  await expect.poll(async () => (await current()).assigneeActorId).toBe(before.assigneeActorId);

  const sectionResponse = await page.request.post(API_ROUTES.sectionCreate.path, { headers: { origin }, data: { projectId, name: `Kept ${key}` } });
  expect(sectionResponse.status(), await sectionResponse.text()).toBe(200);
  const section = envelopeSchema(sectionWriteOutputSchema).parse(await sectionResponse.json());
  if (!section.ok || !('id' in section.data)) throw new Error('Section fixture failed');
  const sectionId = section.data.id;
  const review = (await statusesOf(page, projectId))('Review');
  await patchTask(page, one.id, { statusId: review, sectionId });
  await pick('m', 'Move to a project', (picker) => picker.getByRole('option', { name: new RegExp(`^${target.name}`, 'u') }).click());
  await expect.poll(async () => (await current()).projectId).toBe(target.projectId);
  await expect(rowOf(page, one)).toHaveCount(0);
  await undo(page, `Updated ${one.ref}`);
  await expect.poll(async () => (await current()).projectId).toBe(projectId);
  expect(await current()).toMatchObject({ statusId: review, sectionId });
  await expect(rowOf(page, one)).toBeVisible();

  for (const [deleted, keyName] of [[two, 'Backspace'], [three, 'Delete']] as const) {
    await rowOf(page, deleted).locator('[data-row-open]').focus();
    await press(page, keyName);
    await expect(toast(page, `Deleted ${deleted.ref}`)).toBeVisible();
    await expect(rowOf(page, deleted)).toHaveCount(0);
    await expect.poll(() => readTask(page, deleted.ref)).toBeNull();
    await undo(page, `Deleted ${deleted.ref}`);
    await expect.poll(async () => (await readTask(page, deleted.ref))?.ref).toBe(deleted.ref);
    await expect(rowOf(page, deleted)).toBeVisible();
  }
});

test('nothing fires while typing in a field, during an IME composition or with an undeclared modifier', async ({ page }, testInfo) => {
  await signIn(page);
  const { projectId, tasks } = await seedProject(page, keyFor('KBG', testInfo), ['Guard one', 'Guard two']);
  const [one] = tasks;
  if (one === undefined) throw new Error('Fixture rows missing');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/tasks?project=${projectId}&task=${one.ref}`);
  const title = page.getByRole('complementary', { name: `Task ${one.ref}` }).getByRole('textbox', { name: 'Task title' });
  await expect(title).toHaveValue(one.title);

  await title.focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' gi jxe?q/');
  await expect(title).toHaveValue(`${one.title} gi jxe?q/`);
  await expect(page).toHaveURL(new RegExp(`/app/tasks\\?project=${projectId}&task=${one.ref}$`, 'u'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-cursor], [data-marked]')).toHaveCount(0);

  const row = rowOf(page, one).locator('[data-row-open]');
  await row.focus();
  await cursorOn(rowOf(page, one));
  const composed = await row.evaluate((element) => {
    for (const init of [{ key: 'j', isComposing: true }, { key: 'j', keyCode: 229 }, { key: 'q', isComposing: true }]) {
      element.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
    }
    return document.activeElement === element;
  });
  expect(composed).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await cursorOn(rowOf(page, one));

  for (const chord of ['Alt+j', 'Control+j', 'Alt+e', 'Control+x']) await page.keyboard.press(chord);
  await cursorOn(rowOf(page, one));
  await expect(page.locator('[data-marked]')).toHaveCount(0);
  await expect.poll(async () => (await readTask(page, one.ref))?.completedAt).toBeNull();
});

test('an IME composition ending on an Escape that reports keyCode 27 keeps the overlay inspector open (#35)', async ({ page }, testInfo) => {
  await signIn(page);
  const { projectId, tasks } = await seedProject(page, keyFor('IME', testInfo), ['Compose a note']);
  const [task] = tasks;
  if (task === undefined) throw new Error('Fixture task missing');
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`/app/tasks?project=${projectId}&task=${task.ref}`);
  const overlay = page.getByRole('dialog', { name: `Task ${task.ref}` });
  const composer = overlay.getByRole('textbox', { name: 'New comment' });
  await composer.click();
  await composer.pressSequentially('Zażółć');

  const reached = await composer.evaluate((element) => {
    let seen = 0;
    const count = () => {
      seen += 1;
    };
    window.addEventListener('keydown', count);
    const event = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value: 27 });
    Object.defineProperty(event, 'which', { value: 27 });
    element.dispatchEvent(event);
    window.removeEventListener('keydown', count);
    return { seen, keyCode: event.keyCode, isComposing: event.isComposing };
  });
  expect(reached).toEqual({ seen: 0, keyCode: 27, isComposing: true });
  await expect(overlay).toBeVisible();
  await expect(composer).toHaveValue('Zażółć');
  await expect(page).toHaveURL(new RegExp(`[?&]task=${task.ref}`, 'u'));

  await overlay.getByRole('tab', { name: 'History' }).click();
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
  await expect(page).not.toHaveURL(/[?&]task=/u);
});

test('Back to the login page and Forward again keeps the comment draft and the unsent comment while still signed in (#35)', async ({ page }, testInfo) => {
  await signIn(page);
  const { projectId, tasks } = await seedProject(page, keyFor('BCK', testInfo), ['Keep my draft']);
  const [task] = tasks;
  if (task === undefined) throw new Error('Fixture task missing');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/v1/tasks/*/comments', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify(toProblem({ code: 'internal', message: 'down' }, { instance: '/api/v1/tasks', requestId: 'e2e' })),
    });
  });

  await page.goto('/login');
  await expect(page.locator('#login-email')).toBeVisible();
  const app = `/app/tasks?project=${projectId}&task=${task.ref}`;
  await page.evaluate((href) => {
    const state: unknown = window.history.state;
    const index = typeof state === 'object' && state !== null && '__TSR_index' in state && typeof state.__TSR_index === 'number' ? state.__TSR_index : 0;
    window.history.pushState({ __TSR_index: index + 1 }, '', href);
  }, app);
  const inspector = page.getByRole('complementary', { name: `Task ${task.ref}` });
  const composer = inspector.getByRole('textbox', { name: 'New comment' });
  await composer.fill('Private note');
  await composer.press('Enter');
  await expect(inspector.getByText('Not sent.')).toBeVisible();
  await composer.fill('Half a thought');

  await page.goBack();
  await expect(page).toHaveURL(/\/login$/u);
  await expect(page.locator('#login-email')).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`[?&]task=${task.ref}`, 'u'));
  await expect(composer).toHaveValue('Half a thought');
  await expect(inspector.getByText('Private note')).toBeVisible();
  await expect(inspector.getByText('Not sent.')).toBeVisible();
});
