import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { catalogProblems, emittedKeys, missingKeyProblems, parseStringCatalog, type StringCatalog } from './apple-localization-check.js';

const repoRoot = join(import.meta.dirname, '..');

const catalog = (key: string, value: string, state = 'translated'): StringCatalog => ({
  sourceLanguage: 'en',
  strings: { [key]: { localizations: { pl: { stringUnit: { state, value } } } } },
});

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('apple-localization-check', () => {
  it.each(['apple/Apps/Localization/Localizable.xcstrings', 'apple/Apps/SharedIntents/AppShortcuts.xcstrings'])(
    'finds a complete Polish translation in %s',
    (path) => {
      const committed = parseStringCatalog(readFileSync(join(repoRoot, path), 'utf8'));
      expect(Object.keys(committed.strings).length).toBeGreaterThan(0);
      expect(catalogProblems(committed)).toEqual([]);
    },
  );

  it('reports missing, empty and unreviewed Polish values', () => {
    expect(catalogProblems({ sourceLanguage: 'en', strings: { Inbox: {} } })).toHaveLength(1);
    expect(catalogProblems(catalog('Inbox', ' '))).toHaveLength(1);
    expect(catalogProblems(catalog('Inbox', 'Skrzynka', 'needs_review'))).toHaveLength(1);
    expect(catalogProblems({ sourceLanguage: 'en', strings: { '%@': { shouldTranslate: false } } })).toEqual([]);
  });

  it('accepts reordered placeholders and reports changed ones', () => {
    expect(catalogProblems(catalog('%@ has %lld', '%2$lld: %1$@'))).toEqual([]);
    expect(catalogProblems(catalog('%@ has %lld', '%lld: %@'))).toHaveLength(1);
    expect(catalogProblems(catalog('Open ${target}', 'Otwórz'))).toHaveLength(1);
  });

  it('compares the catalogue with the keys the compiler emitted for existing sources', () => {
    const root = mkdtempSync(join(tmpdir(), 'apple-localization-'));
    scratchDirs.push(root);
    mkdirSync(join(root, 'App.build'));
    const source = join(root, 'View.swift');
    writeFileSync(source, '');
    const emit = (name: string, from: string, key: string): void => {
      writeFileSync(join(root, 'App.build', name), JSON.stringify({ source: from, tables: { Localizable: [{ key }] }, version: 1 }));
    };
    emit('View.stringsdata', source, 'Inbox');
    emit('Deleted.stringsdata', join(root, 'Deleted.swift'), 'Old title');

    const keys = emittedKeys(root);
    expect([...keys]).toEqual(['Inbox']);
    expect(missingKeyProblems(catalog('Inbox', 'Skrzynka'), keys)).toEqual([]);
    expect(missingKeyProblems(catalog('Today', 'Dziś'), keys)).toHaveLength(1);
  });
});
