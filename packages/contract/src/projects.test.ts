import { expect, it } from 'vitest';
import { API_ROUTES } from './routes.js';
import { PROJECT_SCOPE_BY_ROUTE } from './scopes.js';
import { decodeRankCursor, encodeRankCursor, projectCreateInputSchema, projectUpdateInputSchema, sectionUpdateInputSchema, statusUpdateInputSchema } from './project-input.js';

it('declares project scope names without issuing tokens or granting human-only deletion', () => {
  const routes = Object.keys(API_ROUTES).filter((key) => /^(project|status|section)/.test(key));
  expect(Object.keys(PROJECT_SCOPE_BY_ROUTE).sort()).toEqual(routes.sort());
  expect(PROJECT_SCOPE_BY_ROUTE.projectDelete).toBeNull();
  expect(PROJECT_SCOPE_BY_ROUTE.statusUpdate).toBe('projects:update');
});
it('reordering accepts public-id anchors but never positions or status semantics on sections', () => {
  expect(sectionUpdateInputSchema.safeParse({ position: 0 }).success).toBe(false);
  expect(statusUpdateInputSchema.safeParse({ index: 0 }).success).toBe(false);
  expect(statusUpdateInputSchema.safeParse({ category: 'completed' }).success).toBe(false);
  expect(sectionUpdateInputSchema.safeParse({ category: 'completed' }).success).toBe(false);
  expect(projectCreateInputSchema.safeParse({ key: 'OK', name: 'Okay', isInbox: true }).success).toBe(false);
  expect(projectUpdateInputSchema.safeParse({}).success).toBe(false);
});
it('rank cursors reject malformed encodings, alphabets and identifiers', () => {
  const id = '019b0000-0000-7000-8000-000000000001';
  expect(decodeRankCursor(encodeRankCursor('V', id))).toEqual({ rank: 'V', id });
  for (const value of ['!', btoa('["!","bad"]'), btoa('{}')]) expect(decodeRankCursor(value)).toBeNull();
});
