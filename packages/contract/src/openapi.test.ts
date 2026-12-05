import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildOpenApiDocument, serializeOpenApiDocument } from './openapi.js';
import { openApiDocumentSchema } from './openapi-schema.js';
import { API_ROUTES, PUBLIC_API_ROUTES, STREAM_API_ROUTES, TENANT_HEADER } from './routes.js';

const children = (value: unknown): [string, unknown][] =>
  typeof value === 'object' && value !== null ? Object.entries(value) : [];

const references = (value: unknown): string[] =>
  children(value).flatMap(([key, child]) => key === '$ref' ? [z.string().parse(child)] : references(child));

const resolveReference = (document: unknown, ref: string): unknown => {
  expect(ref).toMatch(/^#\//);
  return ref.slice(2).split('/').reduce<unknown>((value, key) => {
    const name = key.replaceAll('~1', '/').replaceAll('~0', '~');
    return children(value).find(([child]) => child === name)?.[1];
  }, document);
};

describe('OpenAPI 3.1 builder', () => {
  it('agrees with runtime about empty and one-field workspace patches', () => {
    const schema = buildOpenApiDocument('1.2.3').components.schemas['workspaceUpdateRequest'];
    if (!schema) throw new Error('Missing workspace update schema');
    const validator = new Ajv2020({ strict: true });
    for (const input of [{}, { locale: 'pl' }, { name: '' }, { name: '😀'.repeat(120) }, { name: '😀'.repeat(121) }]) {
      expect(validator.validate(schema, input)).toBe(API_ROUTES.workspaceUpdate.contract.input.safeParse(input).success);
    }
  });
  it('declares v1 write headers dry-run replay metadata and retry problems', () => {
    const operation = buildOpenApiDocument('1.2.3').paths['/api/v1/tasks']?.['post'];
    expect(operation?.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'dryRun', in: 'query' }),
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', schema: expect.objectContaining({ maxLength: 255 }) }),
      expect.objectContaining({ name: 'Taskoid-Source', in: 'header' }),
      expect.objectContaining({ name: 'Taskoid-Host', in: 'header' }),
      expect.objectContaining({ name: 'Taskoid-Actor', in: 'header', required: false, schema: expect.objectContaining({
        enum: ['human', 'claude-code', 'codex', 't3-code', 'antigravity'],
        description: expect.stringContaining('required in Tailscale single-owner mode'),
      }) }),
      expect.objectContaining({ name: 'Taskoid-Session', in: 'header', required: false, schema: expect.objectContaining({
        pattern: expect.any(String),
        description: expect.stringContaining('required in Tailscale single-owner mode'),
      }) }),
    ]));
    expect(operation?.responses['200']?.headers).toHaveProperty('Idempotent-Replayed');
    expect(operation?.responses).toHaveProperty('409');
    expect(operation?.responses).toHaveProperty('422');
    expect(buildOpenApiDocument('1.2.3').paths['/api/v1/audit']?.['get']?.operationId).toBe('audit');
  });
  it('describes the live event stream as text/event-stream with a resumable Last-Event-ID and a named event schema', () => {
    const document = buildOpenApiDocument('1.2.3');
    const operation = document.paths['/api/v1/events/stream']?.['get'];
    expect(operation?.operationId).toBe('eventsStream');
    expect(Object.keys(operation?.responses['200']?.content ?? {})).toEqual(['text/event-stream']);
    expect(operation?.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'since', in: 'query', required: false }),
      expect.objectContaining({ name: 'Last-Event-ID', in: 'header', required: false }),
    ]));
    expect(document.components.schemas).toHaveProperty('eventsStreamEvent');
    expect(document.components.schemas).not.toHaveProperty('eventsStreamResponse');
    expect(document.paths['/api/v1/changes']?.['get']?.responses).toHaveProperty('410');
  });
  const structuralDocument = buildOpenApiDocument('1.2.3', {
    ...API_ROUTES,
    ...STREAM_API_ROUTES,
    item: { method: 'PATCH', path: '/api/v1/tasks/:id', contract: {
      input: z.object({ title: z.string() }), output: z.object({ id: z.string() }), response: 'envelope', errors: ['not_found'],
    } },
    itemDelete: { method: 'DELETE', path: '/api/v1/tasks/{id}', contract: {
      output: z.object({ deleted: z.boolean() }), response: 'envelope', errors: ['not_found'],
    } },
  });
  const structuralValidator = new Ajv2020({ strict: true });
  addFormats(structuralValidator);
  structuralValidator.addKeyword('components');

  it('satisfies offline structural rules, resolves every ref and declares every path parameter', () => {
    const document = structuralDocument;
    expect(openApiDocumentSchema.parse(document)).toEqual(document);
    expect(document.info).toEqual({ title: 'Taskoid API', version: '1.2.3' });
    expect(document.servers).toEqual([{ url: '/' }]);
    const ids: string[] = [];
    for (const [path, methods] of Object.entries(document.paths)) {
      expect(path).toMatch(/^\/api\/v1\//);
      expect(path).not.toContain(':');
      for (const [method, operation] of Object.entries(methods)) {
        expect(['get', 'post', 'patch', 'put', 'delete']).toContain(method);
        expect(operation.operationId).not.toBe('');
        ids.push(operation.operationId);
        expect(Object.keys(operation.responses)).toContain('200');
        expect(operation.parameters.filter((p) => p.in === 'path').map((p) => ({ name: p.name, required: p.required })))
          .toEqual(Array.from(path.matchAll(/\{([^}]+)\}/g), (match) => ({ name: match[1], required: true })));
        for (const [status, response] of Object.entries(operation.responses)) {
          expect(status).toMatch(/^[1-5][0-9]{2}$/);
          expect(response.description).not.toBe('');
          if (Number(status) >= 400) expect(response.content['application/problem+json']?.schema)
            .toEqual({ $ref: '#/components/schemas/Problem' });
        }
      }
    }
    expect(new Set(ids).size).toBe(ids.length);
    for (const ref of references(document)) expect(resolveReference(document, ref), ref).toBeDefined();
  });

  it.each(Object.entries(structuralDocument.components.schemas))('validates and compiles the %s component schema under strict Ajv', (name, schema) => {
    expect(structuralValidator.validateSchema(schema), name).toBe(true);
    expect(() => structuralValidator.compile({ ...schema, components: structuralDocument.components })).not.toThrow();
  });

  it('publishes every v1 registry operation and no frozen legacy route', () => {
    const document = buildOpenApiDocument('1.2.3');
    const names = [];
    for (const [name, route] of Object.entries({ ...API_ROUTES, ...PUBLIC_API_ROUTES, ...STREAM_API_ROUTES })) {
      const operation = document.paths[route.path.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}')]?.[route.method.toLowerCase()];
      if (route.path.startsWith('/api/v1/')) {
        names.push(name);
        expect(operation?.operationId).toBe(name);
      } else expect(operation).toBeUndefined();
    }
    expect(Object.values(document.paths).flatMap(Object.values)).toHaveLength(names.length);
  });

  it('derives query constraints, request bodies, success envelopes and shared problems from zod', () => {
    const document = buildOpenApiDocument('1.2.3');
    expect(document.paths['/api/v1/tasks']?.['get']?.parameters).toMatchObject([
      { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200 } },
      ...['projectId', 'statusId', 'labelId', 'epicId'].map((name) => ({ name, in: 'query', required: false, schema: { type: 'string' } })),
      ...['dueFrom', 'dueTo', 'deadlineFrom', 'deadlineTo'].map((name) => ({ name, in: 'query', required: false, schema: { type: 'string', format: 'date' } })),
      ...['hasDue', 'open'].map((name) => ({ name, in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] } })),
    ]);
    expect(document.paths['/api/v1/tasks']?.['post']?.requestBody).toMatchObject({
      required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/tasksCreateRequest' } } },
    });
    expect(document.components.schemas['tasksResponse']).toMatchObject({
      required: ['ok', 'data'], properties: { ok: { const: true }, data: { required: ['items', 'nextCursor'] } },
    });
    expect(document.components.schemas['tasksCreateRequest']).toMatchObject({ required: ['title'] });
    expect(document.components.schemas['Problem']).toMatchObject({ properties: { ok: { const: false }, status: { minimum: 400, maximum: 599 } } });
  });

  it('documents title normalization and rejects blank input before dispatch', () => {
    const document = buildOpenApiDocument('1.2.3');
    const schema = document.components.schemas['tasksCreateRequest'];
    expect(schema).toMatchObject({ properties: { title: {
      pattern: '\\S', description: expect.stringContaining('normalized value, not the raw input'),
    } } });
    const ajv = new Ajv2020({ strict: true });
    addFormats(ajv);
    const validate = ajv.compile(schema ?? {});
    expect(validate({ title: ' ' })).toBe(false);
    expect(validate({ title: 'Task' })).toBe(true);
  });

  it('defers security schemes and tenant header parameters to the token milestone', () => {
    const document = buildOpenApiDocument('1.2.3');
    expect(document.components).not.toHaveProperty('securitySchemes');
    for (const operation of Object.values(document.paths).flatMap(Object.values)) {
      expect(operation).not.toHaveProperty('security');
      expect(operation.parameters).not.toContainEqual(expect.objectContaining({ in: 'header', name: TENANT_HEADER }));
    }
  });

  it('keeps response objects open for additive v1 fields without changing output defaults', () => {
    const document = buildOpenApiDocument('1.2.3', {
      ...API_ROUTES,
      defaults: { method: 'GET', path: '/api/v1/defaults', contract: {
        output: z.object({ enabled: z.boolean().default(true) }), response: 'envelope', errors: [],
      } },
    });
    for (const [name, schema] of Object.entries(document.components.schemas)) {
      if (name.endsWith('Response') || name === 'Problem') {
        expect(JSON.stringify(schema)).not.toMatch(/"additionalProperties":false/);
      }
    }
    expect(document.components.schemas['defaultsResponse']).toMatchObject({
      properties: { data: { required: ['enabled'], properties: { enabled: { default: true } } } },
    });
  });

  it('preserves additive OpenAPI fields through the typed client schema', () => {
    const document = buildOpenApiDocument('1.2.3');
    const extended = {
      ...document, tags: [{ name: 'tasks' }], security: [],
      info: { ...document.info, description: 'API description' },
      servers: [{ url: '/', description: 'Current origin' }],
      components: { ...document.components, securitySchemes: {} },
    };
    expect(openApiDocumentSchema.parse(extended)).toEqual(extended);
  });

  it('generates byte-identical JSON twice with no timestamps', () => {
    expect(serializeOpenApiDocument('1.2.3')).toBe(serializeOpenApiDocument('1.2.3'));
    expect(serializeOpenApiDocument('1.2.3')).toBe(`${JSON.stringify(buildOpenApiDocument('1.2.3'), null, 2)}\n`);
    expect(buildOpenApiDocument('1.2.3', Object.fromEntries(Object.entries({ ...API_ROUTES, ...STREAM_API_ROUTES }).reverse())))
      .toEqual(buildOpenApiDocument('1.2.3'));
  });

  it('rejects v1 registry entries without schema metadata rather than silently omitting them', () => {
    expect(() => buildOpenApiDocument('1.2.3', { missing: { method: 'GET', path: '/api/v1/notes' } }))
      .toThrow('Missing OpenAPI contract for missing');
  });
});
