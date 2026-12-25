import { describe, expect, it } from 'vitest';

import type { FirstAccount, FirstAccountState, FirstAccountStore } from '../first-account-port.js';
import type { PlannedProvision } from '../ports.js';
import { createFirstAccount, FIRST_ACCOUNT_MARKER } from './create-first-account.js';

const request = { email: 'owner@taskoid.example', name: 'Owner' };
const empty: FirstAccountState = { users: 0, workspaces: 0, provisioned: null };

const accountOf = (userId: string, email = request.email): FirstAccount => ({
  userId,
  email,
  tenantId: `personal-${userId}`,
  workspaceId: '019b0000-0000-7000-8000-000000000042',
  workspaceSlug: 'owner-workspace',
});

const holding = (account: FirstAccount | null): FirstAccountState => ({ users: 1, workspaces: 1, provisioned: account });

type Created = { user: { id: string; email: string; name: string }; plan: PlannedProvision };

const run = async (initial: FirstAccountState, afterCreate: (userId: string) => FirstAccountState = (id) => holding(accountOf(id))) => {
  const created: Created[] = [];
  const markers: string[] = [];
  const store: FirstAccountStore = {
    read: async (marker) => {
      markers.push(marker);
      const [first] = created;
      return first ? afterCreate(first.user.id) : initial;
    },
    createIfEmpty: async (user, plan) => {
      created.push({ user, plan });
    },
  };
  let next = 0;
  const ids = { nextId: () => `019b0000-0000-7000-8000-${String((next += 1)).padStart(12, '0')}` };
  const result = await createFirstAccount(request, { store, ids, clock: { nowIso: () => '2026-12-25T12:00:00.000Z' } });
  return { result, created, markers };
};

const refusal = (reason: string) => ({ ok: false, error: { code: 'conflict', details: { reason } } });

describe('createFirstAccount', () => {
  it('creates the user with the personal workspace under the marker', async () => {
    const { result, created, markers } = await run(empty);

    expect(created).toHaveLength(1);
    const [{ user, plan } = { user: null, plan: null }] = created;
    expect(user).toMatchObject(request);
    expect(plan).toMatchObject({
      tenantId: `personal-${user?.id}`,
      personalUserId: user?.id,
      managedDomain: null,
      request: { requestId: FIRST_ACCOUNT_MARKER, source: 'system', actorUserId: user?.id },
    });
    expect(result).toEqual({ ok: true, value: { change: 'created', account: accountOf(user?.id ?? '') } });
    expect(markers).toEqual([FIRST_ACCOUNT_MARKER, FIRST_ACCOUNT_MARKER]);
  });

  it('changes nothing on a second run with the same email', async () => {
    const { result, created } = await run(holding(accountOf('earlier-user')));

    expect(result).toEqual({ ok: true, value: { change: 'unchanged', account: accountOf('earlier-user') } });
    expect(created).toEqual([]);
  });

  it('still recognises the first account after its owner adds a workspace', async () => {
    const { result, created } = await run({ ...holding(accountOf('earlier-user')), workspaces: 2 });

    expect(result).toEqual({ ok: true, value: { change: 'unchanged', account: accountOf('earlier-user') } });
    expect(created).toEqual([]);
  });

  it.each([
    ['an account that signed up', holding(null), 'account_exists'],
    ['a first account with another email', holding(accountOf('earlier-user', 'other@taskoid.example')), 'account_exists'],
    ['a second account next to the first', { ...holding(accountOf('earlier-user')), users: 2 }, 'account_exists'],
    ['a workspace without an account', { users: 0, workspaces: 1, provisioned: null }, 'workspace_exists'],
  ])('refuses %s without writing', async (_name, state, reason) => {
    const { result, created } = await run(state);

    expect(result).toMatchObject(refusal(reason));
    expect(created).toEqual([]);
  });

  it('reports the account of a concurrent run as unchanged', async () => {
    const { result } = await run(empty, () => holding(accountOf('winner')));

    expect(result).toEqual({ ok: true, value: { change: 'unchanged', account: accountOf('winner') } });
  });

  it('reports the created account when someone signs up right after the write', async () => {
    const { result } = await run(empty, (id) => ({ ...holding(accountOf(id)), users: 2 }));

    expect(result).toMatchObject({ ok: true, value: { change: 'created' } });
  });

  it('refuses when someone signs up between the check and the write', async () => {
    const { result } = await run(empty, () => holding(null));

    expect(result).toMatchObject(refusal('account_exists'));
  });

  it('refuses to report success when nothing was written', async () => {
    const { result } = await run(empty, () => empty);

    expect(result).toMatchObject(refusal('unsettled'));
  });
});
