import { describe, expect, it } from 'vitest';

import type {
  UpstreamOwnerLinkChange,
  UpstreamOwnerLinkState,
  UpstreamOwnerLinkStore,
  UpstreamOwnerLinkTarget,
} from '../upstream-sign-in-port.js';
import { linkUpstreamOwner } from './link-upstream-owner.js';

const target: UpstreamOwnerLinkTarget = {
  subject: 'subject-of-the-owner',
  userId: 'owner-fixture',
  workspaceId: '019b0000-0000-7000-8000-000000000022',
  host: 'taskoid.example',
};

const TENANT = 'tenant-owner';

const fresh: UpstreamOwnerLinkState = {
  userExists: true,
  tenantId: TENANT,
  ownsWorkspace: true,
  subjectUserIds: [],
  ownerSubjects: [],
  host: null,
};

const linked: UpstreamOwnerLinkState = {
  ...fresh,
  subjectUserIds: [target.userId],
  ownerSubjects: [target.subject],
  host: { tenantId: TENANT, verified: true },
};

interface Applied {
  target: UpstreamOwnerLinkTarget;
  tenantId: string;
  change: UpstreamOwnerLinkChange;
}

const storeOf = (initial: UpstreamOwnerLinkState, afterApply: UpstreamOwnerLinkState = linked) => {
  const applied: Applied[] = [];
  const asked: UpstreamOwnerLinkTarget[] = [];
  const store: UpstreamOwnerLinkStore = {
    read: async (requested) => {
      asked.push(requested);
      return applied.length === 0 ? initial : afterApply;
    },
    apply: async (requested, tenantId, change) => {
      applied.push({ target: requested, tenantId, change });
    },
  };
  return { store, applied, asked };
};

const refusalOf = async (state: Partial<UpstreamOwnerLinkState>) => {
  const { store, applied } = storeOf({ ...fresh, ...state });
  return { result: await linkUpstreamOwner(target, { store }), applied };
};

describe('linkUpstreamOwner', () => {
  it('writes the link and the verified host row for a fresh owner', async () => {
    const { store, applied, asked } = storeOf(fresh);

    const result = await linkUpstreamOwner(target, { store });

    expect(result).toEqual({ ok: true, value: { link: 'created', host: 'created' } });
    expect(applied).toEqual([{ target, tenantId: TENANT, change: { link: 'created', host: 'created' } }]);
    expect(asked).toEqual([target, target]);
  });

  it('changes nothing on a second run', async () => {
    const { store, applied } = storeOf(linked);

    const result = await linkUpstreamOwner(target, { store });

    expect(result).toEqual({ ok: true, value: { link: 'unchanged', host: 'unchanged' } });
    expect(applied).toEqual([]);
  });

  it('verifies an unverified host row of the owner workspace and keeps the existing link', async () => {
    const { store, applied } = storeOf({ ...linked, host: { tenantId: TENANT, verified: false } });

    const result = await linkUpstreamOwner(target, { store });

    expect(result).toEqual({ ok: true, value: { link: 'unchanged', host: 'verified' } });
    expect(applied).toEqual([{ target, tenantId: TENANT, change: { link: 'unchanged', host: 'verified' } }]);
  });

  it('adds only the link when the host row is already verified', async () => {
    const { store, applied } = storeOf({ ...fresh, host: { tenantId: TENANT, verified: true } });

    const result = await linkUpstreamOwner(target, { store });

    expect(result).toEqual({ ok: true, value: { link: 'created', host: 'unchanged' } });
    expect(applied).toHaveLength(1);
  });

  it.each([
    ['the pinned user is missing', { userExists: false }, 'not_found', 'user'],
    ['the pinned workspace is missing', { tenantId: null }, 'not_found', 'workspace'],
    ['the pinned user does not own the workspace', { ownsWorkspace: false }, 'conflict', 'workspace_owner'],
    ['the subject is linked to another user', { subjectUserIds: ['someone-else'] }, 'conflict', 'subject_linked'],
    [
      'the subject is linked to the owner and to another user',
      { subjectUserIds: ['owner-fixture', 'someone-else'] },
      'conflict',
      'subject_linked',
    ],
    ['the owner is linked to another subject', { ownerSubjects: ['another-subject'] }, 'conflict', 'owner_linked'],
    [
      'the host belongs to another workspace',
      { host: { tenantId: 'tenant-other', verified: true } },
      'conflict',
      'host_attached',
    ],
  ] as const)('refuses without writing when %s', async (_name, state, code, reason) => {
    const { result, applied } = await refusalOf(state);

    expect(result).toMatchObject({ ok: false, error: { code, details: { reason } } });
    expect(applied).toEqual([]);
  });

  it('refuses a missing user before it looks at any link', async () => {
    const { result } = await refusalOf({ userExists: false, subjectUserIds: ['someone-else'] });

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'user' } } });
  });

  it('refuses when a concurrent writer took the subject between the decision and the write', async () => {
    const { store } = storeOf(fresh, { ...fresh, subjectUserIds: ['someone-else'] });

    const result = await linkUpstreamOwner(target, { store });

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'subject_linked' } } });
  });

  it('refuses when the write did not converge', async () => {
    const { store } = storeOf(fresh, fresh);

    const result = await linkUpstreamOwner(target, { store });

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'unsettled' } } });
  });
});
