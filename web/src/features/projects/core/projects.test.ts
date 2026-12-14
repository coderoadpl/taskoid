import { describe, expect, it } from 'vitest';

import { canSubmit, changedFields, emptyDraft, keyChanged, nameChanged, normalizeKey, suggestKey } from './form.js';
import { canHaveSubproject, createParentOptions, depthOf, descendantsOf, editParentOptions, subtreeHeight, type ProjectNode } from './tree.js';

const node = (id: string, parentId: string | null = null, isInbox = false): ProjectNode => ({ id, name: id.toUpperCase(), parentId, isInbox });

const projects = [
  node('inbox', null, true),
  node('life'),
  node('home', 'life'),
  node('garden', 'home'),
  node('work'),
  node('client', 'work'),
  node('solo'),
];

const ids = (options: readonly { id: string }[]) => options.map(({ id }) => id);

describe('project key suggestion', () => {
  it('suggests an uppercase ASCII key from the name', () => {
    expect(suggestKey('Kamper', new Set())).toBe('KAMP');
    expect(suggestKey('Plan 3 filarów 2027', new Set())).toBe('PF');
    expect(suggestKey('Overview życia', new Set())).toBe('OZ');
    expect(suggestKey('Łódź', new Set())).toBe('LODZ');
    expect(suggestKey('Ab', new Set())).toBe('AB');
    expect(suggestKey('7', new Set())).toBe('');
  });

  it('steps past keys that are already taken', () => {
    expect(suggestKey('Kamper', new Set(['KAMP']))).toBe('KAM');
    expect(suggestKey('Kamper', new Set(['KAMP', 'KAM', 'KAMPE', 'KAMPER', 'KA']))).toBe('KAMP');
  });

  it('follows the name until the key is typed, then keeps the typed key', () => {
    const taken = new Set<string>();
    const named = nameChanged(emptyDraft(null), 'Garden', taken);
    expect(named.key).toBe('GARD');
    const typed = keyChanged(named, 'gr-ś1');
    expect(typed).toMatchObject({ key: 'GRS', keyEdited: true });
    expect(nameChanged(typed, 'Garden shed', taken).key).toBe('GRS');
    expect(normalizeKey('abcdefgh')).toBe('ABCDEF');
  });

  it('submits only a named draft with a valid key', () => {
    expect(canSubmit(nameChanged(emptyDraft(null), 'Garden', new Set()))).toBe(true);
    expect(canSubmit(nameChanged(emptyDraft(null), '   ', new Set()))).toBe(false);
    expect(canSubmit(keyChanged(nameChanged(emptyDraft(null), 'Garden', new Set()), 'G'))).toBe(false);
  });

  it('sends only the fields that changed', () => {
    const before = { name: 'Garden', key: 'GARD', parentId: 'home', color: 'green' };
    expect(changedFields(before, { ...before, keyEdited: true })).toEqual({});
    expect(changedFields(before, { ...before, keyEdited: true, name: ' Yard ', parentId: null, color: 'blue', key: 'YARD' }))
      .toEqual({ name: 'Yard', parentId: null, color: 'blue', key: 'YARD' });
  });
});

describe('project tree', () => {
  it('measures depth, descendants and subtree height', () => {
    expect(['life', 'home', 'garden', 'missing'].map((id) => depthOf(projects, id))).toEqual([1, 2, 3, 0]);
    expect([...descendantsOf(projects, 'life')].sort()).toEqual(['garden', 'home']);
    expect(['life', 'home', 'garden', 'solo'].map((id) => subtreeHeight(projects, id))).toEqual([3, 2, 1, 1]);
  });

  it('survives a parent cycle in stale data', () => {
    const cyclic = [node('a', 'b'), node('b', 'a')];
    expect(depthOf(cyclic, 'a')).toBe(2);
    expect([...descendantsOf(cyclic, 'a')]).toEqual(['b']);
  });

  it('offers parents at depth one and two for a new project, never the Inbox', () => {
    expect(ids(createParentOptions(projects))).toEqual(['life', 'home', 'work', 'client', 'solo']);
    expect(createParentOptions(projects).find((option) => option.id === 'home')?.depth).toBe(2);
  });

  it('never offers a project itself, its descendants or a parent that would push its subtree past depth three', () => {
    expect(ids(editParentOptions(projects, 'life'))).toEqual([]);
    expect(ids(editParentOptions(projects, 'home'))).toEqual(['life', 'work', 'solo']);
    expect(ids(editParentOptions(projects, 'garden'))).toEqual(['life', 'home', 'work', 'client', 'solo']);
    expect(ids(editParentOptions(projects, 'work'))).toEqual(['life', 'solo']);
  });

  it('allows a subproject only above depth three and never under the Inbox', () => {
    expect(['life', 'home', 'garden', 'inbox', 'missing'].map((id) => canHaveSubproject(projects, id))).toEqual([true, true, false, false, false]);
  });
});
