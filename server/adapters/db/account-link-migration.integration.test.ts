import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

const database = `taskoid_0032_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('The account link migration integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const target = '0032_account_provider_subject_unique';
const duplicate = { code: '23505', constraint: 'account_provider_subject_uidx' };
const secondOwnerLink = { code: '23505', constraint: 'account_together_user_uidx' };

let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const replay = async (tag: string) => {
  const migration = await readFile(`server/drizzle/${tag}.sql`, 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) await pool.query(statement);
};

const link = (id: string, provider: string, subject: string, userId: string) =>
  pool.query(
    `INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ($1, $2, $3, $4, now())`,
    [id, subject, provider, userId],
  );

const linkIds = async () => {
  const result = await pool.query('SELECT id FROM account ORDER BY id');
  return z.array(z.object({ id: z.string() })).parse(result.rows).map(({ id }) => id);
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  const journal = z.object({ entries: z.array(z.object({ tag: z.string() })) }).parse(
    JSON.parse(await readFile('server/drizzle/meta/_journal.json', 'utf8')),
  );
  const tags = journal.entries.map(({ tag }) => tag);
  const index = tags.indexOf(target);
  expect(tags[index - 1]).toBe('0031_agent_feed_indexes');
  for (const tag of tags.slice(0, index)) await replay(tag);
  await pool.query(`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES
    ('owner', 'Owner', 'owner@taskoid.example', true, now(), now()),
    ('intruder', 'Intruder', 'intruder@taskoid.example', true, now(), now())`);
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

it('refuses to migrate over a subject linked twice and then rejects every duplicate link at the database', async () => {
  await link('link-owner', 'together', 'pinned-subject', 'owner');
  await link('link-intruder', 'together', 'pinned-subject', 'intruder');

  await expect(replay(target)).rejects.toMatchObject({ code: '23505' });
  expect(await linkIds()).toEqual(['link-intruder', 'link-owner']);

  await pool.query(`DELETE FROM account WHERE id = 'link-intruder'`);
  for (let run = 0; run < 2; run += 1) {
    await replay(target);
    await expect(link('link-intruder', 'together', 'pinned-subject', 'intruder')).rejects.toMatchObject(duplicate);
    await expect(link('link-again', 'together', 'pinned-subject', 'owner')).rejects.toMatchObject(duplicate);
  }

  await link('link-other-provider', 'google', 'pinned-subject', 'intruder');
  await link('link-other-subject', 'together', 'another-subject', 'intruder');
  await expect(
    pool.query(`UPDATE account SET account_id = 'pinned-subject' WHERE id = 'link-other-subject'`),
  ).rejects.toMatchObject(duplicate);
  expect(await linkIds()).toEqual(['link-other-provider', 'link-other-subject', 'link-owner']);
});

it('refuses to migrate over a user linked to two subjects and then rejects a second subject for that user', async () => {
  await pool.query('DELETE FROM account; DROP INDEX account_together_user_uidx');
  await link('link-first', 'together', 'first-subject', 'owner');
  await link('link-second', 'together', 'second-subject', 'owner');

  await expect(replay(target)).rejects.toMatchObject({ code: '23505' });
  expect(await linkIds()).toEqual(['link-first', 'link-second']);

  await pool.query(`DELETE FROM account WHERE id = 'link-second'`);
  for (let run = 0; run < 2; run += 1) {
    await replay(target);
    await expect(link('link-second', 'together', 'second-subject', 'owner')).rejects.toMatchObject(secondOwnerLink);
  }

  await link('link-google-first', 'google', 'first-google-subject', 'owner');
  await link('link-google-second', 'google', 'second-google-subject', 'owner');
  await link('link-intruder', 'together', 'intruder-subject', 'intruder');
  await expect(
    pool.query(`UPDATE account SET user_id = 'owner' WHERE id = 'link-intruder'`),
  ).rejects.toMatchObject(secondOwnerLink);
  expect(await linkIds()).toEqual(['link-first', 'link-google-first', 'link-google-second', 'link-intruder']);
});
