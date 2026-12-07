import { z } from 'zod';

export type Json = string | number | boolean | null | Json[] | JsonObject;
export interface JsonObject {
  [key: string]: Json;
}

export const SWIFT_OPERATION_IDS: readonly string[] = [
  'currentMe',
  'workspace',
  'syncSnapshot',
  'changes',
  'portfolio',
  'overview',
  'tasks',
  'taskGet',
  'epicGet',
  'epics',
  'workLogs',
  'workLogGet',
  'agentFeed',
  'taskComments',
  'tasksQuick',
  'tasksCreate',
  'taskUpdate',
  'taskComplete',
  'taskReopen',
  'commentCreate',
  'workLogRoute',
];

interface OpenEnum {
  readonly property: string;
  readonly siblingProperty?: string;
}

export const OPEN_ENUMS: readonly OpenEnum[] = [
  { property: 'state', siblingProperty: 'agentKind' },
  { property: 'agentKind' },
  { property: 'category' },
  { property: 'entityType' },
  { property: 'startSource' },
  { property: 'endSource' },
];

interface OpenUnion {
  readonly property: string;
  readonly tag: string;
}

export const OPEN_UNIONS: readonly OpenUnion[] = [{ property: 'open', tag: 'kind' }];

const HTTP_METHODS: ReadonlySet<string> = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const DATE_FORMATS: ReadonlySet<string> = new Set(['date', 'date-time']);
const SCHEMA_REF_PREFIX = '#/components/schemas/';

const SCHEMA_MAP_KEYWORDS: readonly string[] = ['properties', 'patternProperties', '$defs', 'dependentSchemas'];
const SCHEMA_LIST_KEYWORDS: readonly string[] = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];
const SCHEMA_KEYWORDS: readonly string[] = [
  'items',
  'additionalProperties',
  'propertyNames',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'unevaluatedItems',
  'unevaluatedProperties',
];

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const objectAt = (value: Json | undefined): JsonObject => (isObject(value) ? value : {});

const mapValues = (object: JsonObject, map: (value: Json, key: string) => Json): JsonObject =>
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, map(value, key)]));

type SchemaVisitor = (schema: JsonObject) => JsonObject;

const mapSchema = (schema: Json, visit: SchemaVisitor): Json => {
  if (!isObject(schema)) return schema;
  const mapped = mapValues(schema, (value, key) => {
    if (SCHEMA_MAP_KEYWORDS.includes(key) && isObject(value)) return mapValues(value, (child) => mapSchema(child, visit));
    if (SCHEMA_LIST_KEYWORDS.includes(key) && Array.isArray(value)) return value.map((child) => mapSchema(child, visit));
    if (SCHEMA_KEYWORDS.includes(key)) return mapSchema(value, visit);
    return value;
  });
  return visit(mapped);
};

const composeVisitors =
  (...visitors: readonly SchemaVisitor[]): SchemaVisitor =>
  (schema) =>
    visitors.reduce((current, visit) => visit(current), schema);

const mapContentSchemas = (content: Json | undefined, visit: SchemaVisitor): Json | undefined =>
  isObject(content)
    ? mapValues(content, (media) => (isObject(media) ? mapValues(media, (v, k) => (k === 'schema' ? mapSchema(v, visit) : v)) : media))
    : content;

interface OperationVisitors {
  readonly request: SchemaVisitor;
  readonly response: SchemaVisitor;
}

const mapOperation = (operation: JsonObject, visitors: OperationVisitors): JsonObject =>
  mapValues(operation, (value, key) => {
    if (key === 'parameters' && Array.isArray(value)) {
      return value.map((parameter) =>
        isObject(parameter) ? mapValues(parameter, (v, k) => (k === 'schema' ? mapSchema(v, visitors.request) : v)) : parameter,
      );
    }
    if (key === 'requestBody' && isObject(value)) {
      return mapValues(value, (v, k) => (k === 'content' ? (mapContentSchemas(v, visitors.request) ?? v) : v));
    }
    if (key === 'responses' && isObject(value)) {
      return mapValues(value, (response) =>
        isObject(response)
          ? mapValues(response, (v, k) => {
              if (k === 'content') return mapContentSchemas(v, visitors.response) ?? v;
              if (k === 'headers' && isObject(v)) {
                return mapValues(v, (header) =>
                  isObject(header) ? mapValues(header, (hv, hk) => (hk === 'schema' ? mapSchema(hv, visitors.response) : hv)) : header,
                );
              }
              return v;
            })
          : response,
      );
    }
    return value;
  });

const operationsOf = (paths: JsonObject): { readonly path: string; readonly method: string; readonly operation: JsonObject }[] =>
  Object.entries(paths).flatMap(([path, item]) =>
    Object.entries(objectAt(item)).flatMap(([method, operation]) =>
      HTTP_METHODS.has(method) && isObject(operation) ? [{ path, method, operation }] : [],
    ),
  );

const collectRefs = (node: Json, into: Set<string>): Set<string> => {
  if (Array.isArray(node)) {
    for (const child of node) collectRefs(child, into);
  } else if (isObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        if (!value.startsWith(SCHEMA_REF_PREFIX)) throw new Error(`toSwiftDocument: unsupported $ref ${value}`);
        const name = value.slice(SCHEMA_REF_PREFIX.length).split('/')[0] ?? '';
        into.add(decodeURIComponent(name));
      } else {
        collectRefs(value, into);
      }
    }
  }
  return into;
};

const referencedClosure = (roots: Json, schemas: JsonObject): Set<string> => {
  const reached = new Set<string>();
  const pending = [...collectRefs(roots, new Set())];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (reached.has(name)) continue;
    if (!(name in schemas)) throw new Error(`toSwiftDocument: $ref to missing schema ${name}`);
    reached.add(name);
    pending.push(...collectRefs(schemas[name] ?? null, new Set()));
  }
  return reached;
};

const keepAllowedOperations = (document: JsonObject, operationIds: readonly string[]): JsonObject => {
  const paths = objectAt(document['paths']);
  const allowed = new Set(operationIds);
  const present = new Set(operationsOf(paths).flatMap(({ operation }) => {
    const id = operation['operationId'];
    return typeof id === 'string' ? [id] : [];
  }));
  const missing = operationIds.filter((id) => !present.has(id));
  if (missing.length > 0) {
    throw new Error(`toSwiftDocument: allow-listed operationId(s) missing from the document: ${missing.join(', ')}`);
  }
  const keptPaths: JsonObject = {};
  for (const [path, item] of Object.entries(paths)) {
    const kept = Object.entries(objectAt(item)).filter(([method, operation]) => {
      if (!HTTP_METHODS.has(method)) return true;
      const id = objectAt(operation)['operationId'];
      return typeof id === 'string' && allowed.has(id);
    });
    if (kept.some(([method]) => HTTP_METHODS.has(method))) keptPaths[path] = Object.fromEntries(kept);
  }
  const components = objectAt(document['components']);
  const schemas = objectAt(components['schemas']);
  const reached = referencedClosure(keptPaths, schemas);
  const keptSchemas = Object.fromEntries(Object.entries(schemas).filter(([name]) => reached.has(name)));
  return { ...document, paths: keptPaths, components: { ...components, schemas: keptSchemas } };
};

const withoutKey = (object: JsonObject, key: string): JsonObject =>
  Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));

const dropSchemaDialect: SchemaVisitor = (schema) => withoutKey(schema, '$schema');

const dropClosedAdditionalProperties: SchemaVisitor = (schema) =>
  schema['additionalProperties'] === false ? withoutKey(schema, 'additionalProperties') : schema;

const dropDatePattern: SchemaVisitor = (schema) => {
  const format = schema['format'];
  return schema['type'] === 'string' && typeof format === 'string' && DATE_FORMATS.has(format) && 'pattern' in schema
    ? withoutKey(schema, 'pattern')
    : schema;
};

const widenEnum = (schema: Json): Json => {
  if (!isObject(schema)) return schema;
  const branches = schema['anyOf'];
  if (Array.isArray(branches)) return { ...schema, anyOf: branches.map(widenEnum) };
  return schema['type'] === 'string' && 'enum' in schema ? withoutKey(schema, 'enum') : schema;
};

const withProperties = (schema: JsonObject, map: (value: Json, key: string, properties: JsonObject) => Json): JsonObject => {
  const properties = schema['properties'];
  return isObject(properties) ? { ...schema, properties: mapValues(properties, (value, key) => map(value, key, properties)) } : schema;
};

const widenOpenEnums: SchemaVisitor = (schema) =>
  withProperties(schema, (value, key, properties) =>
    OPEN_ENUMS.some(
      (rule) => rule.property === key && (rule.siblingProperty === undefined || rule.siblingProperty in properties),
    )
      ? widenEnum(value)
      : value,
  );

const fallbackBranch = (tag: string): JsonObject => ({
  type: 'object',
  properties: { [tag]: { type: 'string' } },
  required: [tag],
});

const openUnion = (schema: Json, tag: string): Json => {
  if (!isObject(schema)) return schema;
  const nullable = schema['anyOf'];
  if (Array.isArray(nullable)) return { ...schema, anyOf: nullable.map((branch) => openUnion(branch, tag)) };
  const branches = schema['oneOf'];
  return Array.isArray(branches) ? { ...schema, oneOf: [...branches, fallbackBranch(tag)] } : schema;
};

const openTaggedUnions: SchemaVisitor = (schema) =>
  withProperties(schema, (value, key) => {
    const rule = OPEN_UNIONS.find((candidate) => candidate.property === key);
    return rule === undefined ? value : openUnion(value, rule.tag);
  });

const isNullSchema = (schema: Json): boolean =>
  isObject(schema) && schema['type'] === 'null' && Object.keys(schema).length === 1;

const COMBINATOR_KEYWORDS: readonly string[] = ['anyOf', 'oneOf', 'allOf', '$ref'];

const nullableBranch = (schema: Json): JsonObject | undefined => {
  if (!isObject(schema)) return undefined;
  const branches = schema['anyOf'];
  if (!Array.isArray(branches) || branches.length !== 2 || !branches.some(isNullSchema)) return undefined;
  const other = branches.find((branch) => !isNullSchema(branch));
  return isObject(other) ? other : undefined;
};

const withNullType = (schema: JsonObject): JsonObject | undefined => {
  const type = schema['type'];
  if (typeof type !== 'string' || COMBINATOR_KEYWORDS.some((key) => key in schema)) return undefined;
  return { ...schema, type: [type, 'null'] };
};

const rewriteNullableAnyOf: SchemaVisitor = (schema) => {
  const properties = schema['properties'];
  if (!isObject(properties)) return schema;
  const optional = new Set<string>();
  const rewritten = mapValues(properties, (value, key) => {
    const branch = nullableBranch(value);
    if (branch === undefined || !isObject(value)) return value;
    const merged = { ...withoutKey(value, 'anyOf'), ...branch };
    const typed = withNullType(merged);
    if (typed !== undefined) return typed;
    optional.add(key);
    return merged;
  });
  const required = schema['required'];
  return {
    ...schema,
    properties: rewritten,
    ...(Array.isArray(required) ? { required: required.filter((name) => typeof name !== 'string' || !optional.has(name)) } : {}),
  };
};

const JSON_VALUE_TYPES: readonly string[] = ['string', 'number', 'boolean', 'null', 'array', 'object'];

const isJsonValueDefinition = (definition: Json): boolean => {
  if (!isObject(definition)) return false;
  const branches = definition['anyOf'];
  if (!Array.isArray(branches) || branches.length !== JSON_VALUE_TYPES.length) return false;
  const types = branches.map((branch) => (isObject(branch) ? branch['type'] : undefined));
  return JSON_VALUE_TYPES.every((type) => types.includes(type));
};

const inlineJsonValueDefinitions = (schemas: JsonObject): JsonObject => {
  const anyValue = new Set<string>();
  for (const [name, schema] of Object.entries(schemas)) {
    for (const [definition, body] of Object.entries(objectAt(objectAt(schema)['$defs']))) {
      if (!isJsonValueDefinition(body)) {
        throw new Error(`toSwiftDocument: unsupported $defs entry ${name}/${definition}; only JSON-value definitions are inlined`);
      }
      anyValue.add(`${SCHEMA_REF_PREFIX}${name}/$defs/${definition}`);
    }
  }
  const replace = (node: Json): Json => {
    if (Array.isArray(node)) return node.map(replace);
    if (!isObject(node)) return node;
    const ref = node['$ref'];
    if (typeof ref === 'string' && anyValue.has(ref)) return withoutKey(node, '$ref');
    return mapValues(withoutKey(node, '$defs'), replace);
  };
  return mapValues(schemas, replace);
};

const requestVisitor = composeVisitors(dropSchemaDialect, dropDatePattern, rewriteNullableAnyOf);
const responseVisitor = composeVisitors(
  dropSchemaDialect,
  dropClosedAdditionalProperties,
  dropDatePattern,
  widenOpenEnums,
  openTaggedUnions,
  rewriteNullableAnyOf,
);

const responseRoots = (paths: JsonObject): Json[] => operationsOf(paths).map(({ operation }) => operation['responses'] ?? null);
const requestRoots = (paths: JsonObject): Json[] =>
  operationsOf(paths).flatMap(({ operation }) => [operation['parameters'] ?? null, operation['requestBody'] ?? null]);

export const toSwiftDocument = (input: JsonObject, operationIds: readonly string[] = SWIFT_OPERATION_IDS): JsonObject => {
  const document = keepAllowedOperations(input, operationIds);
  const paths = objectAt(document['paths']);
  const components = objectAt(document['components']);
  const schemas = inlineJsonValueDefinitions(objectAt(components['schemas']));
  const responseSchemas = referencedClosure(responseRoots(paths), schemas);
  const requestSchemas = referencedClosure(requestRoots(paths), schemas);
  const shared = [...responseSchemas].filter((name) => requestSchemas.has(name));
  if (shared.length > 0) {
    throw new Error(`toSwiftDocument: schema(s) used by both a request and a response: ${shared.join(', ')}`);
  }
  const visitors: OperationVisitors = { request: requestVisitor, response: responseVisitor };
  return {
    ...document,
    paths: mapValues(paths, (item) =>
      isObject(item) ? mapValues(item, (operation, method) => (HTTP_METHODS.has(method) && isObject(operation) ? mapOperation(operation, visitors) : operation)) : item,
    ),
    components: {
      ...components,
      schemas: mapValues(schemas, (schema, name) => mapSchema(schema, responseSchemas.has(name) ? responseVisitor : requestVisitor)),
    },
  };
};

const documentSchema = z.record(z.string(), z.json());

export const serializeSwiftDocument = (openApiDocument: string): string =>
  `${JSON.stringify(toSwiftDocument(documentSchema.parse(JSON.parse(openApiDocument))), null, 2)}\n`;
