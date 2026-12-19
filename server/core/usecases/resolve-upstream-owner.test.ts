import { describe, expect, it } from 'vitest';

import type { UpstreamIdentity, UpstreamLinkReader } from '../upstream-sign-in-port.js';
import { resolveUpstreamOwner, type UpstreamOwnerPolicy } from './resolve-upstream-owner.js';

const policy: UpstreamOwnerPolicy = {
  issuer: 'https://id.together.example',
  subject: 'subject-of-the-owner',
  userId: 'owner-fixture',
  requiredClaims: {},
};

const owner: UpstreamIdentity = {
  issuer: policy.issuer,
  subject: policy.subject,
  claims: { sub: policy.subject, email: 'owner@together.example' },
};

const linksTo = (...userIds: string[]) => {
  const asked: string[] = [];
  const links: UpstreamLinkReader = {
    findLinkedUserIds: async (subject) => {
      asked.push(subject);
      return userIds;
    },
  };
  return { links, asked };
};

const denialOf = async (identity: UpstreamIdentity, overrides: Partial<UpstreamOwnerPolicy>, ...linked: string[]) => {
  const { links, asked } = linksTo(...linked);
  const result = await resolveUpstreamOwner(identity, { links, policy: { ...policy, ...overrides } });
  return { result, asked };
};

describe('resolveUpstreamOwner', () => {
  it('maps the pinned subject to the pinned user when the link points at it', async () => {
    const { links, asked } = linksTo('owner-fixture');
    const result = await resolveUpstreamOwner(owner, { links, policy });
    expect(result).toEqual({ ok: true, value: { userId: 'owner-fixture' } });
    expect(asked).toEqual(['subject-of-the-owner']);
  });

  it('denies another issuer before any lookup', async () => {
    const { result, asked } = await denialOf({ ...owner, issuer: 'https://id.together.example/' }, {}, 'owner-fixture');
    expect(result).toMatchObject({ ok: false, error: { code: 'sign_in_denied', details: { reason: 'issuer' } } });
    expect(asked).toEqual([]);
  });

  it.each(['another-subject', 'Subject-Of-The-Owner', 'subject-of-the-owner ', ''])(
    'denies the subject %j before any lookup',
    async (subject) => {
      const { result, asked } = await denialOf({ ...owner, subject }, {}, 'owner-fixture');
      expect(result).toMatchObject({ ok: false, error: { code: 'sign_in_denied', details: { reason: 'subject' } } });
      expect(asked).toEqual([]);
    },
  );

  it('denies an empty subject even when the pinned subject is empty too', async () => {
    const { result } = await denialOf({ ...owner, subject: '' }, { subject: '' }, 'owner-fixture');
    expect(result).toMatchObject({ ok: false, error: { details: { reason: 'subject' } } });
  });

  it('ignores the e-mail claim: the same e-mail under another subject is denied', async () => {
    const { result } = await denialOf({ ...owner, subject: 'impostor' }, {}, 'owner-fixture');
    expect(result).toMatchObject({ ok: false, error: { details: { reason: 'subject' } } });
  });

  it.each([
    ['a missing link', []],
    ['a link to another user', ['somebody-else']],
    ['two links for one subject', ['owner-fixture', 'somebody-else']],
    ['a duplicated link to the owner', ['owner-fixture', 'owner-fixture']],
  ])('denies %s', async (_label, linked) => {
    const { result } = await denialOf(owner, {}, ...linked);
    expect(result).toMatchObject({ ok: false, error: { code: 'sign_in_denied', details: { reason: 'link' } } });
  });

  it('accepts required claims that match exactly', async () => {
    const identity = { ...owner, claims: { ...owner.claims, workspace: 'acme', level: 2, verified: true } };
    const { result } = await denialOf(
      identity,
      { requiredClaims: { workspace: 'acme', level: 2, verified: true } },
      'owner-fixture',
    );
    expect(result).toEqual({ ok: true, value: { userId: 'owner-fixture' } });
  });

  it.each([
    ['a missing claim', {}],
    ['another value', { workspace: 'other' }],
    ['another type', { workspace: ['acme'] }],
    ['an inherited property', Object.create({ workspace: 'acme' })],
  ])('denies %s before any lookup', async (_label, extra: Record<string, unknown>) => {
    const { result, asked } = await denialOf(
      { ...owner, claims: extra },
      { requiredClaims: { workspace: 'acme' } },
      'owner-fixture',
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'sign_in_denied', details: { reason: 'claim' } } });
    expect(asked).toEqual([]);
  });

  it('compares a numeric claim without coercion', async () => {
    const { result } = await denialOf(
      { ...owner, claims: { level: '2' } },
      { requiredClaims: { level: 2 } },
      'owner-fixture',
    );
    expect(result).toMatchObject({ ok: false, error: { details: { reason: 'claim' } } });
  });
});
