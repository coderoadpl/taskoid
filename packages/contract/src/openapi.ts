import { z } from 'zod';

import type { ErrorCode } from '@taskoid/domain';

import { ifMatchSchema } from './task.js';
import { writeHeadersSchema } from './write.js';
import { problemSchema } from './envelope.js';
import { HTTP_STATUS_BY_ERROR_CODE } from './http-status.js';
import { API_ROUTES, PUBLIC_API_ROUTES, STREAM_API_ROUTES } from './routes.js';

type Schema = Record<string, unknown>;

interface Route {
  method: string;
  path: string;
  contract?: {
    output: z.ZodType;
    input?: z.ZodType;
    query?: z.ZodObject;
    response: 'raw' | 'envelope' | 'event-stream';
    errors: readonly ErrorCode[];
  };
}

interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required: boolean;
  schema: Schema;
}

interface Operation {
  operationId: string;
  parameters: Parameter[];
  requestBody?: { required: true; content: { 'application/json': { schema: Schema } } };
  responses: Record<string, { description: string; headers?: Record<string, { schema: Schema }>; content: Record<string, { schema: Schema }> }>;
}

const schemaRef = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

const responseSchema = (schema: z.ZodType, name: string): Schema => {
  const converted = z.toJSONSchema(schema, {
    override: ({ jsonSchema }) => {
      if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
    },
  });
  return z.record(z.string(), z.unknown()).parse(JSON.parse(JSON.stringify(converted).replaceAll('"$ref":"#/$defs/', '"$ref":"#/components/schemas/' + name + '/$defs/')));
};

export const buildOpenApiDocument = (
  version: string,
  registry: Readonly<Record<string, Route>> = { ...API_ROUTES, ...PUBLIC_API_ROUTES, ...STREAM_API_ROUTES },
) => {
  const schemas: Record<string, Schema> = { Problem: responseSchema(problemSchema, 'Problem') };
  const paths: Record<string, Record<string, Operation>> = {};
  for (const [name, route] of Object.entries(registry).sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    if (!route.path.startsWith('/api/v1/')) continue;
    const contract = route.contract;
    if (!contract) throw new Error(`Missing OpenAPI contract for ${name}`);
    const path = route.path.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}');
    const parameters: Parameter[] = Array.from(path.matchAll(/\{([^}]+)\}/g), (match) => ({
      name: z.string().parse(match[1]), in: 'path', required: true, schema: { type: 'string' },
    }));
    if (contract.query) {
      for (const [key, value] of Object.entries(contract.query.shape)) {
        parameters.push({ name: key, in: 'query', required: !value.safeParse(undefined).success, schema: z.toJSONSchema(value) });
      }
    }
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(route.method)) {
      for (const [key, value] of Object.entries(writeHeadersSchema.shape)) {
        parameters.push({ name: key, in: 'header', required: false, schema: z.toJSONSchema(value) });
      }
    }
    const singleResource = ['taskGet', 'tasksCreate', 'taskUpdate', 'taskComplete', 'taskCancel', 'taskReopen', 'taskDelete', 'taskRestore'].includes(name)
      || /^(label|project|status|section|epic|comment)(Get|Create|Update|Delete|Archive|Unarchive|Restore|Start|Complete|Cancel|Reopen)$/.test(name)
      || /^workLog(Get|Upsert|Update|LinkTask|LinkThread|Event|Route)$/.test(name)
      || name === 't3HostMappingPut';
    if ((singleResource || name === 't3HostMappingDelete') && contract.errors.includes('precondition_failed')) parameters.push({ name: 'If-Match', in: 'header', required: false, schema: z.toJSONSchema(ifMatchSchema) });
    const stream = contract.response === 'event-stream';
    if (stream) parameters.push({ name: 'Last-Event-ID', in: 'header', required: false, schema: { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' } });
    schemas[stream ? `${name}Event` : `${name}Response`] = responseSchema(contract.response === 'envelope'
      ? z.object({ ok: z.literal(true), data: contract.output })
      : contract.output, stream ? `${name}Event` : `${name}Response`);
    const operation: Operation = {
      operationId: name,
      parameters,
      responses: {
        '200': stream
          ? { description: `A text/event-stream of ${name}Event frames`, content: { 'text/event-stream': { schema: { type: 'string', description: `Each frame's event name and JSON data follow #/components/schemas/${name}Event.` } } } }
          : { description: 'Success', ...(route.method === 'GET' ? {} : { headers: { 'Idempotent-Replayed': { schema: { type: 'string', enum: ['true'] } } } }), content: { 'application/json': { schema: schemaRef(`${name}Response`) } } },
      },
    };
    if (singleResource) {
      const success = operation.responses['200'];
      if (success) success.headers = { ...success.headers, ETag: { schema: z.toJSONSchema(ifMatchSchema) }, 'Cache-Control': { schema: { type: 'string', const: 'no-store' } } };
    }
    if (contract.input) {
      schemas[`${name}Request`] = z.toJSONSchema(contract.input, { io: 'input' });
      operation.requestBody = { required: true, content: { 'application/json': { schema: schemaRef(`${name}Request`) } } };
    }
    for (const code of contract.errors) {
      operation.responses[String(HTTP_STATUS_BY_ERROR_CODE[code])] = {
        description: 'RFC 9457 problem details',
        content: { 'application/problem+json': { schema: schemaRef('Problem') } },
      };
    }
    paths[path] ??= {};
    paths[path][route.method.toLowerCase()] = operation;
  }
  return { openapi: '3.1.0' as const, info: { title: 'Taskoid API', version }, servers: [{ url: '/' }], paths, components: { schemas } };
};

export const serializeOpenApiDocument = (version: string): string => `${JSON.stringify(buildOpenApiDocument(version), null, 2)}\n`;
