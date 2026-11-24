import { expect, it } from 'vitest';
import { projectFieldsSchema } from './project.js';
import { statusSchema } from './status.js';
import { sectionSchema } from './section.js';

it.each([
  [projectFieldsSchema.shape.name, 120], [statusSchema.shape.name, 40], [sectionSchema.shape.name, 120],
] as const)('catalog names count Unicode code points up to %s / %i', (schema, limit) => {
  expect(schema.safeParse('😀'.repeat(limit)).success).toBe(true);
  expect(schema.safeParse('😀'.repeat(limit + 1)).success).toBe(false);
});

it.each(['\u0000', '\uD800', '\uDC00', 'bad\uD800text'])('rejects unpersistable Unicode %j in every free-text catalog field', (text) => {
  for (const schema of [projectFieldsSchema.shape.name, projectFieldsSchema.shape.description, projectFieldsSchema.shape.icon, statusSchema.shape.name, sectionSchema.shape.name]) {
    expect(schema.safeParse(text).success).toBe(false);
  }
});
