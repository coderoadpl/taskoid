import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { serializeOpenApiDocument } from '@taskoid/contract';

import pkg from '../package.json' with { type: 'json' };
import { type Json, type JsonObject, serializeSwiftDocument, SWIFT_OPERATION_IDS, toSwiftDocument } from './openapi-swift.js';

const ref = (name: string): JsonObject => ({ $ref: `#/components/schemas/${name}` });

const jsonBody = (schema: JsonObject): JsonObject => ({ content: { 'application/json': { schema } } });

const documentWith = (options: {
  readonly response?: JsonObject;
  readonly request?: JsonObject;
  readonly schemas?: JsonObject;
  readonly extraPaths?: JsonObject;
}): JsonObject => ({
  openapi: '3.1.0',
  info: { title: 'fixture', version: '0.0.0' },
  paths: {
    '/things': {
      parameters: [],
      post: {
        operationId: 'thingCreate',
        ...(options.request === undefined ? {} : { requestBody: jsonBody(options.request) }),
        responses: { '200': jsonBody(options.response ?? { type: 'object' }) },
      },
    },
    ...options.extraPaths,
  },
  components: { schemas: options.schemas ?? {} },
});

const transform = (document: JsonObject): JsonObject => toSwiftDocument(document, ['thingCreate']);

const at = (value: Json | undefined, ...keys: readonly string[]): Json | undefined =>
  keys.reduce<Json | undefined>(
    (current, key) => (typeof current === 'object' && current !== null && !Array.isArray(current) ? current[key] : undefined),
    value,
  );

const keysAt = (value: Json | undefined, ...keys: readonly string[]): string[] => Object.keys(at(value, ...keys) ?? {});

const responseSchema = (document: JsonObject): Json | undefined =>
  at(document, 'paths', '/things', 'post', 'responses', '200', 'content', 'application/json', 'schema');

const requestSchema = (document: JsonObject): Json | undefined =>
  at(document, 'paths', '/things', 'post', 'requestBody', 'content', 'application/json', 'schema');

const componentSchemas = (document: JsonObject): Json | undefined => at(document, 'components', 'schemas');

describe('toSwiftDocument', () => {
  it('keeps only allow-listed operations and prunes unreachable schemas', () => {
    const result = transform(
      documentWith({
        response: ref('Kept'),
        schemas: { Kept: { type: 'object', properties: { child: ref('Child') } }, Child: { type: 'string' }, Orphan: { type: 'string' } },
        extraPaths: { '/other': { get: { operationId: 'otherGet', responses: { '200': jsonBody(ref('Orphan')) } } } },
      }),
    );
    expect(keysAt(result, 'paths')).toEqual(['/things']);
    expect(keysAt(result, 'paths', '/things')).toEqual(['parameters', 'post']);
    expect(keysAt(result, 'components', 'schemas')).toEqual(['Kept', 'Child']);
  });

  it('fails loudly when an allow-listed operationId is missing', () => {
    expect(() => toSwiftDocument(documentWith({}), ['thingCreate', 'ghostRead'])).toThrow(
      'allow-listed operationId(s) missing from the document: ghostRead',
    );
  });

  it('rejects refs outside components and refs to missing schemas', () => {
    expect(() => transform(documentWith({ response: { $ref: '#/paths/elsewhere' } }))).toThrow('unsupported $ref #/paths/elsewhere');
    expect(() => transform(documentWith({ response: ref('Ghost') }))).toThrow('$ref to missing schema Ghost');
  });

  it('removes nested $schema dialect markers', () => {
    const result = transform(
      documentWith({ response: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { a: { $schema: 'x', type: 'string' } } } }),
    );
    expect(responseSchema(result)).toEqual({ type: 'object', properties: { a: { type: 'string' } } });
  });

  it('drops additionalProperties:false in responses only', () => {
    const closed: JsonObject = { type: 'object', additionalProperties: false, properties: { a: { type: 'string' } } };
    const result = transform(documentWith({ response: ref('Out'), request: ref('In'), schemas: { Out: closed, In: closed } }));
    expect(componentSchemas(result)).toEqual({
      Out: { type: 'object', properties: { a: { type: 'string' } } },
      In: closed,
    });
  });

  it('refuses a schema shared by a request and a response', () => {
    expect(() => transform(documentWith({ response: ref('Both'), request: ref('Both'), schemas: { Both: { type: 'object' } } }))).toThrow(
      'schema(s) used by both a request and a response: Both',
    );
  });

  it('strips pattern from date and date-time strings only', () => {
    const result = transform(
      documentWith({
        response: {
          type: 'object',
          properties: {
            day: { type: 'string', format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            at: { type: 'string', format: 'date-time', pattern: '^.+Z$' },
            code: { type: 'string', pattern: '^[A-Z]+$' },
          },
        },
      }),
    );
    expect(responseSchema(result)).toEqual({
      type: 'object',
      properties: {
        day: { type: 'string', format: 'date' },
        at: { type: 'string', format: 'date-time' },
        code: { type: 'string', pattern: '^[A-Z]+$' },
      },
    });
  });

  it('widens open enums in responses and keeps them closed in requests', () => {
    const enumSchema: JsonObject = { type: 'string', enum: ['a', 'b'] };
    const result = transform(
      documentWith({
        response: {
          type: 'object',
          properties: {
            category: enumSchema,
            entityType: { anyOf: [enumSchema, { type: 'null' }] },
            state: enumSchema,
            kind: enumSchema,
          },
        },
        request: { type: 'object', properties: { category: enumSchema } },
      }),
    );
    expect(responseSchema(result)).toEqual({
      type: 'object',
      properties: {
        category: { type: 'string' },
        entityType: { type: ['string', 'null'] },
        state: enumSchema,
        kind: enumSchema,
      },
    });
    expect(requestSchema(result)).toEqual({ type: 'object', properties: { category: enumSchema } });
  });

  it('widens state only next to agentKind', () => {
    const enumSchema: JsonObject = { type: 'string', enum: ['running', 'done'] };
    const result = transform(documentWith({ response: { type: 'object', properties: { agentKind: enumSchema, state: enumSchema } } }));
    expect(responseSchema(result)).toEqual({ type: 'object', properties: { agentKind: { type: 'string' }, state: { type: 'string' } } });
  });

  it('adds a fallback branch to open tagged unions, nullable or not', () => {
    const branches: JsonObject[] = [{ type: 'object', properties: { kind: { type: 'string', const: 'url' } }, required: ['kind'] }];
    const fallback: JsonObject = { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'] };
    const result = transform(
      documentWith({
        response: { type: 'object', properties: { a: ref('Holder'), b: ref('NullableHolder'), c: ref('Plain') } },
        schemas: {
          Holder: { type: 'object', properties: { open: { oneOf: branches } } },
          NullableHolder: { type: 'object', properties: { open: { anyOf: [{ oneOf: branches }, { type: 'null' }] } }, required: ['open'] },
          Plain: { type: 'object', properties: { open: { type: 'string' } } },
        },
      }),
    );
    expect(componentSchemas(result)).toEqual({
      Holder: { type: 'object', properties: { open: { oneOf: [...branches, fallback] } } },
      NullableHolder: { type: 'object', properties: { open: { oneOf: [...branches, fallback] } }, required: [] },
      Plain: { type: 'object', properties: { open: { type: 'string' } } },
    });
  });

  it('rewrites anyOf-null into a nullable type or an optional composite', () => {
    const result = transform(
      documentWith({
        request: {
          type: 'object',
          properties: {
            note: { anyOf: [{ type: 'string', maxLength: 5 }, { type: 'null' }], description: 'kept' },
            due: { anyOf: [{ oneOf: [{ type: 'string' }, { type: 'number' }] }, { type: 'null' }] },
            plain: { type: 'string' },
            wide: { anyOf: [{ type: 'string' }, { type: 'number' }] },
          },
          required: ['note', 'due', 'plain'],
        },
      }),
    );
    expect(requestSchema(result)).toEqual({
      type: 'object',
      properties: {
        note: { description: 'kept', type: ['string', 'null'], maxLength: 5 },
        due: { oneOf: [{ type: 'string' }, { type: 'number' }] },
        plain: { type: 'string' },
        wide: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
      required: ['note', 'plain'],
    });
  });

  it('inlines JSON-value $defs as an unconstrained schema and rejects any other $defs', () => {
    const jsonValue = {
      anyOf: ['string', 'number', 'boolean', 'null', 'array', 'object'].map((type) => ({ type })),
    };
    const result = transform(
      documentWith({
        response: ref('Event'),
        schemas: {
          Event: {
            type: 'object',
            properties: { details: { $ref: '#/components/schemas/Event/$defs/__schema0', description: 'any' } },
            $defs: { __schema0: jsonValue },
          },
        },
      }),
    );
    expect(componentSchemas(result)).toEqual({ Event: { type: 'object', properties: { details: { description: 'any' } } } });
    expect(() =>
      transform(documentWith({ response: ref('Event'), schemas: { Event: { type: 'object', $defs: { bad: { type: 'string' } } } } })),
    ).toThrow('unsupported $defs entry Event/bad');
  });

  it('serializes the real contract deterministically with every allow-listed operation', () => {
    const generated = serializeOpenApiDocument(pkg.version);
    const first = serializeSwiftDocument(generated);
    expect(serializeSwiftDocument(generated)).toBe(first);
    expect(first.endsWith('}\n')).toBe(true);
    const document = z.record(z.string(), z.json()).parse(JSON.parse(first));
    const operationIds = keysAt(document, 'paths').flatMap((path) =>
      keysAt(document, 'paths', path).flatMap((method) => {
        const id = at(document, 'paths', path, method, 'operationId');
        return typeof id === 'string' ? [id] : [];
      }),
    );
    expect([...operationIds].sort()).toEqual([...SWIFT_OPERATION_IDS].sort());
    expect(first).not.toContain('"$schema"');
    expect(first).not.toContain('"$defs"');
  });
});
