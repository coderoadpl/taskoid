import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { z } from 'zod';

import type { API_ROUTES } from '@taskoid/contract';
import type { Card, CardMove, NewCard, TeamColumn } from '@taskoid/domain';

// Type-only on purpose: the workspace packages export `src/index.js`, which
// Playwright's loader cannot map back to `.ts` the way tsx and Vite do, so the
// spec pins the contract at compile time and parses the wire shape itself.
const ROUTES: Pick<typeof API_ROUTES, 'cards' | 'cardsCreate' | 'cardsMove'> = {
  cards: { method: 'GET', path: '/api/cards' },
  cardsCreate: { method: 'POST', path: '/api/cards' },
  cardsMove: { method: 'POST', path: '/api/cards/move' },
};
const ENTRY_COLUMN: TeamColumn = 'todo';
const IN_DEV_LIMIT = 3;

const wireCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  column: z.string(),
}) satisfies z.ZodType<Pick<Card, 'id' | 'title' | 'column'>>;
type WireCard = z.output<typeof wireCardSchema>;

const envelopeOf = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
  ]);

const signIn = async (page: Page): Promise<void> => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'taskoid' })).toBeVisible();
  await page.getByLabel('email').fill('demo@taskoid.test');
  await page.getByLabel('password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: 'sign in' }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const cardsEnvelopeSchema = envelopeOf(z.object({ cards: z.array(wireCardSchema) }));
const cardEnvelopeSchema = envelopeOf(z.object({ card: wireCardSchema }));

const failOn = (response: APIResponse, error: { code: string; message: string }): never => {
  throw new Error(`${response.url()}: ${error.code} ${error.message}`);
};

// Setup and cleanup cards go through the real API with the browser's session:
// driving them through the UI as well pushed the scenario past its 30 s budget
// on a loaded runner, while the UI path under test is the walker's.
const teamApi = (page: Page) => {
  const sendCard = async (route: 'cardsCreate' | 'cardsMove', data: NewCard | CardMove): Promise<WireCard> => {
    const response = await page.request.fetch(ROUTES[route].path, { method: ROUTES[route].method, data });
    const envelope = cardEnvelopeSchema.parse(await response.json());
    return envelope.ok ? envelope.data.card : failOn(response, envelope.error);
  };
  return {
    list: async (): Promise<WireCard[]> => {
      const response = await page.request.fetch(`${ROUTES.cards.path}?board=team`, {
        method: ROUTES.cards.method,
      });
      const envelope = cardsEnvelopeSchema.parse(await response.json());
      return envelope.ok ? envelope.data.cards : failOn(response, envelope.error);
    },
    create: (title: string) => sendCard('cardsCreate', { title, board: 'team', column: ENTRY_COLUMN }),
    move: (cardId: string, toColumn: TeamColumn) =>
      sendCard('cardsMove', { cardId, board: 'team', toColumn, toIndex: 0 }),
  };
};

const column = (page: Page, name: string) => page.locator(`section[aria-label="${name}"]`);

// Card titles render as the only <p> elements inside a column section; filter to
// this attempt's own cards so retries and parallel runs never interfere.
const titlesIn = async (page: Page, columnName: string, mine: string[]): Promise<string[]> => {
  const texts = await column(page, columnName).locator('p').allTextContents();
  return texts.filter((text) => mine.includes(text));
};

const addCard = async (page: Page, title: string): Promise<void> => {
  await column(page, 'todo').getByLabel('New card in todo').fill(title);
  await column(page, 'todo').getByRole('button', { name: 'add' }).click();
  await expect(column(page, 'todo').getByText(title)).toBeVisible();
};

const settled = async (page: Page): Promise<void> => {
  await expect(page.locator('section[aria-label] [aria-busy="true"]')).toHaveCount(0);
};

const moveTo = async (page: Page, title: string, target: string): Promise<void> => {
  await page.getByRole('button', { name: `Move ${title} to ${target}` }).click();
};

// The WIP counter reads "occupancy of limit" — the spec fills in-dev to its
// limit RELATIVE to whatever the database already holds (a failed attempt's
// leftovers included), so the test is idempotent across retries.
const inDevOccupancy = async (page: Page): Promise<number> => {
  const label = await column(page, 'in-dev')
    .getByLabel(/in-dev work-in-progress/)
    .textContent();
  const occupancy = Number((label ?? '0/3').split('/')[0]);
  return Number.isNaN(occupancy) ? 0 : occupancy;
};

test('team board: entry column only, WIP guard blocks visibly and releases, legal chain persists', async ({
  page,
}) => {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const walker = `e2e team walker ${stamp}`;
  const api = teamApi(page);

  await signIn(page);

  const fillers: string[] = [];
  let occupancy = (await api.list()).filter((card) => card.column === 'in-dev').length;
  while (occupancy < IN_DEV_LIMIT) {
    const filler = `e2e team filler ${fillers.length} ${stamp}`;
    fillers.push(filler);
    const created = await api.create(filler);
    expect(created.column).toBe(ENTRY_COLUMN);
    expect((await api.move(created.id, 'in-dev')).column).toBe('in-dev');
    occupancy += 1;
  }

  await page.goto('/app/team-board');
  await expect(page.getByRole('heading', { name: 'Team board' })).toBeVisible();
  await settled(page);

  // Team cards are born in the entry column only — the other columns simply
  // have no add form (the server refuses direct creation too: entry-column rule).
  await expect(page.getByLabel('New card in todo')).toBeVisible();
  await expect(page.getByLabel('New card in done')).toHaveCount(0);
  await expect(page.getByLabel('New card in review')).toHaveCount(0);

  await expect.poll(() => inDevOccupancy(page)).toBe(IN_DEV_LIMIT);
  await expect.poll(() => titlesIn(page, 'in-dev', fillers)).toEqual(expect.arrayContaining(fillers));
  await addCard(page, walker);
  await settled(page);

  // The walker's move is a real button, visibly DISABLED, with the rejecting
  // rule in its accessible name and the card's caption — not a hidden option.
  const blockedMove = page.getByRole('button', {
    name: `Move ${walker} to in-dev (blocked: wip-limit)`,
  });
  await expect(blockedMove).toBeVisible();
  await expect(blockedMove).toBeDisabled();
  await expect(column(page, 'todo').getByText('blocked: wip-limit').first()).toBeVisible();

  // Free a slot: the guard releases and the same move becomes enabled. Any
  // in-dev card will do — prefer one of ours, fall back to a leftover.
  const inDevMine = await titlesIn(page, 'in-dev', fillers);
  const leftover = await column(page, 'in-dev').locator('p').first().textContent();
  const toRelease = inDevMine[0] ?? leftover ?? '';
  await moveTo(page, toRelease, 'review');
  await expect(page.getByRole('button', { name: `Move ${walker} to in-dev` })).toBeEnabled();
  await moveTo(page, toRelease, 'done');
  await settled(page);

  // The legal chain: todo -> in-dev -> review -> done, each step an enabled
  // button (the oracle allows it).
  await moveTo(page, walker, 'in-dev');
  await expect.poll(() => titlesIn(page, 'in-dev', [walker])).toContain(walker);
  await moveTo(page, walker, 'review');
  await expect.poll(() => titlesIn(page, 'review', [walker])).toContain(walker);
  await moveTo(page, walker, 'done');
  await expect.poll(() => titlesIn(page, 'done', [walker])).toContain(walker);
  await settled(page);

  // Drain our cards into the unbounded done column so retries never inherit
  // saturated WIP columns from us.
  const drained = fillers.filter((title) => title !== toRelease);
  const ours = (await api.list()).filter((card) => drained.includes(card.title));
  expect(ours.map((card) => card.title)).toEqual(expect.arrayContaining(drained));
  for (const card of ours) {
    expect((await api.move(card.id, 'review')).column).toBe('review');
    expect((await api.move(card.id, 'done')).column).toBe('done');
  }

  // Reload: the island store dies, the server truth does not — positions AND
  // the verdicts survive, because `visited` history is recorded server-side.
  // The walker walked through in-dev, so moving back into review is allowed.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Team board' })).toBeVisible();
  await expect.poll(() => titlesIn(page, 'done', [walker])).toContain(walker);
  await expect.poll(() => titlesIn(page, 'done', drained)).toEqual(expect.arrayContaining(drained));
  await expect(page.getByRole('button', { name: `Move ${walker} to review` })).toBeEnabled();
});
