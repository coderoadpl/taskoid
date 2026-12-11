import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { serializeOpenApiDocument } from '@taskoid/contract';

import pkg from '../package.json' with { type: 'json' };
import { type Json, type JsonObject, OPEN_ENUMS, serializeSwiftDocument, SWIFT_OPERATION_IDS, toSwiftDocument } from './openapi-swift.js';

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

const parseDocument = (json: string): JsonObject => z.record(z.string(), z.json()).parse(JSON.parse(json));
const realDocument = () => parseDocument(serializeOpenApiDocument(pkg.version));

const objectNodes = (value: Json | undefined, document?: JsonObject, seen = new Set<JsonObject>()): JsonObject[] => {
  if (Array.isArray(value)) return value.flatMap((child) => objectNodes(child, document, seen));
  if (value === undefined || value === null || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  const ref = value['$ref'];
  const name = typeof ref === 'string' ? ref.match(/^#\/components\/schemas\/([^/]+)$/)?.[1] : undefined;
  return [
    value,
    ...Object.values(value).flatMap((child) => objectNodes(child, document, seen)),
    ...(name === undefined ? [] : objectNodes(at(document, 'components', 'schemas', name), document, seen)),
  ];
};

const responseNodes = (document: JsonObject): JsonObject[] => {
  const roots = keysAt(document, 'paths').flatMap((path) => keysAt(document, 'paths', path).flatMap((method) => {
    const id = at(document, 'paths', path, method, 'operationId');
    const responses = at(document, 'paths', path, method, 'responses');
    return typeof id === 'string' && SWIFT_OPERATION_IDS.includes(id) && responses !== undefined ? [responses] : [];
  }));
  return objectNodes(roots, document);
};

const enumValues = (node: JsonObject): string[] => {
  const values = node['enum'];
  return Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [];
};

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
        response: {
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
    expect(responseSchema(result)).toEqual({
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

  it('preserves explicit null and required keys in listed requests', () => {
    const result = transform(documentWith({
      request: ref('workLogRouteRequest'),
      schemas: {
        workLogRouteRequest: {
          type: 'object',
          properties: { projectId: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Route or unroute' } },
          required: ['projectId'],
        },
      },
    }));
    expect(componentSchemas(result)).toEqual({
      workLogRouteRequest: { type: 'object', properties: { projectId: { description: 'Route or unroute' } }, required: ['projectId'] },
    });
    const document = toSwiftDocument(realDocument());
    expect(at(document, 'components', 'schemas', 'workLogRouteRequest', 'properties', 'projectId')).toEqual({});
    expect(at(document, 'components', 'schemas', 'tasksCreateRequest', 'properties', 'epicId', 'type')).toEqual(['string', 'null']);
    expect(at(document, 'components', 'schemas', 'tasksCreateRequest', 'properties', 'parentId', 'type')).toEqual(['string', 'null']);
    expect(at(document, 'components', 'schemas', 'tasksCreateRequest', 'required')).toEqual(['title']);
  });

  it('collapses a defaulted create field only while it still defaults to null', () => {
    const create = (sectionId: JsonObject): JsonObject => transform(documentWith({
      request: ref('tasksCreateRequest'),
      schemas: { tasksCreateRequest: { type: 'object', properties: { sectionId } } },
    }));
    expect(at(create({ anyOf: [{ type: 'string' }, { type: 'null' }], default: null }), 'components', 'schemas', 'tasksCreateRequest', 'properties', 'sectionId'))
      .toEqual({ type: ['string', 'null'], default: null });
    expect(() => create({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toThrow(
      'toSwiftDocument: request schema at /components/schemas/tasksCreateRequest/properties/sectionId no longer defaults to null',
    );
  });

  it.each<JsonObject>([
    { anyOf: [{ type: 'string' }, { type: 'null' }] },
    { type: ['string', 'null'] },
    { type: 'string', nullable: true },
    { const: null },
    { enum: ['fixed', null] },
  ])('rejects an unlisted nullable request property: %j', (property) => {
    expect(() => transform(documentWith({ request: { type: 'object', properties: { 'a/b~c': property } } }))).toThrow(
      'toSwiftDocument: unlisted nullable request schema at /paths/~1things/post/requestBody/content/application~1json/schema/properties/a~1b~0c',
    );
  });

  it('rejects unsupported null schemas that remain nested in responses', () => {
    expect(() => transform(documentWith({
      response: ref('Out'),
      schemas: { Out: { properties: { values: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'null' }] } } } } },
    }))).toThrow('toSwiftDocument: unsupported null schema at /components/schemas/Out/properties/values/items/anyOf/1');
  });

  it('leaves no response enum containing the value set of a widened enum', () => {
    const document = realDocument();
    const widenedEnumValues = responseNodes(document).flatMap((node) => {
      const properties = node['properties'];
      return OPEN_ENUMS.flatMap(({ property, siblingProperty }) => {
        if (siblingProperty !== undefined && at(properties, siblingProperty) === undefined) return [];
        return objectNodes(at(properties, property)).map(enumValues).filter((values) => values.length > 0);
      });
    });
    expect(widenedEnumValues.length).toBeGreaterThan(0);
    const remaining = responseNodes(toSwiftDocument(document)).map(enumValues).filter((values) => values.length > 0);
    expect(remaining.filter((values) => widenedEnumValues.some((widened) => widened.every((value) => values.includes(value))))).toEqual([]);
  });

  it('widens Problem.code and quick-add blocker codes while keeping warning enums closed', () => {
    const document = realDocument();
    const swift = toSwiftDocument(document);
    expect(at(swift, 'components', 'schemas', 'Problem', 'properties', 'code')).toEqual({ type: 'string' });
    const quickAddNodes = (input: JsonObject, field: 'warnings' | 'blockers'): JsonObject[] =>
      objectNodes(at(input, 'components', 'schemas', 'tasksQuickResponse'))
        .flatMap((node) => objectNodes(at(node, 'properties', field, 'items', 'properties', 'code')));
    const canonicalWarnings = quickAddNodes(document, 'warnings').map(enumValues);
    expect(canonicalWarnings).not.toHaveLength(0);
    expect(canonicalWarnings.every((values) => values.length > 0)).toBe(true);
    expect(quickAddNodes(swift, 'warnings').map(enumValues)).toEqual(canonicalWarnings);
    const swiftBlockers = quickAddNodes(swift, 'blockers');
    expect(swiftBlockers).not.toHaveLength(0);
    expect(swiftBlockers.every((node) => enumValues(node).length === 0 && node['type'] === 'string')).toBe(true);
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
    const document = parseDocument(first);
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
