import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';

import { API_ROUTES, taskCreateInputSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';

import { commandSchema, listCommandSchemas } from './schema-command.js';

const VERSION = '9.9.9';
const PROJECT_ID = encodePublicId('prj', '00000000-0000-4000-8000-000000000001');
const LABEL_ID = encodePublicId('lbl', '00000000-0000-4000-8000-000000000002');

const schemaOf = (...words: string[]) => {
  const result = commandSchema(VERSION, words);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const compile = (schema: Record<string, unknown>) => ajv.compile(schema);

describe('commandSchema', () => {
  const taskAdd = schemaOf('task.add');

  it('describes task.add as the tasks create operation', () => {
    expect(taskAdd).toMatchObject({ command: 'task.add', operationId: 'tasksCreate', method: API_ROUTES.tasksCreate.method, path: API_ROUTES.tasksCreate.path, pathParameters: [] });
    expect(taskAdd.input).toMatchObject({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' });
    expect(taskAdd.output).toMatchObject({ $schema: 'https://json-schema.org/draft/2020-12/schema' });
  });

  it('emits a strict-valid JSON Schema that accepts golden inputs and rejects invalid ones in step with the contract', () => {
    expect(taskAdd.input).not.toBeNull();
    const validate = compile(taskAdd.input ?? {});
    const valid = [
      { title: 'Preview only', projectId: PROJECT_ID },
      { title: 'Write homepage copy', projectId: PROJECT_ID, priority: 2, labelIds: [LABEL_ID] },
      { title: 'Kupić uszczelkę', projectId: PROJECT_ID, due: { kind: 'date', date: '2026-12-08' } },
    ];
    const invalid = [
      {},
      { title: ' ', projectId: PROJECT_ID },
      { title: 'x'.repeat(501), projectId: PROJECT_ID },
      { title: 'Bad priority', projectId: PROJECT_ID, priority: 5 },
      { title: 'Bad project', projectId: 'WEB' },
      { title: 'Bad date', projectId: PROJECT_ID, due: { kind: 'date', date: '2026-02-30' } },
    ];
    for (const input of valid) {
      expect(validate(input), JSON.stringify(validate.errors)).toBe(true);
      expect(taskCreateInputSchema.safeParse(input).success).toBe(true);
    }
    for (const input of invalid) {
      expect(validate(input)).toBe(false);
      expect(taskCreateInputSchema.safeParse(input).success).toBe(false);
    }
  });

  it('compiles the output schema of every listed command', () => {
    const compiled = new Set<string>();
    const verify = (schema: Record<string, unknown>, label: string) => {
      const key = JSON.stringify(schema);
      if (compiled.has(key)) return;
      compiled.add(key);
      expect(() => compile(schema), label).not.toThrow();
    };
    for (const entry of listCommandSchemas(VERSION)) {
      const schema = schemaOf(entry.command);
      verify(schema.output, entry.command);
      if (schema.input !== null) verify(schema.input, entry.command);
      if (schema.query !== null) verify(schema.query, entry.command);
    }
  }, 15_000);

  it('accepts space-separated words, CLI aliases and operation ids', () => {
    expect(schemaOf('task', 'add').operationId).toBe('tasksCreate');
    expect(schemaOf('task add').command).toBe('task.add');
    expect(schemaOf('task.show').operationId).toBe('taskGet');
    expect(schemaOf('task', 'edit').operationId).toBe('taskUpdate');
    expect(schemaOf('epic', 'close').operationId).toBe('epicComplete');
    expect(schemaOf('status', 'list')).toMatchObject({ command: 'status.list', operationId: 'statuses' });
    expect(schemaOf('label', 'add').operationId).toBe('labelCreate');
    expect(schemaOf('task', 'add', '--quick')).toMatchObject({ command: 'task.add.quick', operationId: 'tasksQuick', path: API_ROUTES.tasksQuick.path });
  });

  it('rejects aliases the CLI does not define', () => {
    for (const words of [['project', 'edit'], ['task', 'close'], ['section', 'close']]) {
      const result = commandSchema(VERSION, words);
      expect(result.ok ? null : result.error.code, words.join(' ')).toBe('not_found');
    }
    expect(schemaOf('taskGet')).toMatchObject({ command: 'taskGet', operationId: 'taskGet' });
  });

  it('lists path parameters and the query schema with its required names', () => {
    expect(schemaOf('task.get').pathParameters).toEqual(['id']);
    const list = schemaOf('task.list');
    expect(list.input).toBeNull();
    expect(list.query).toMatchObject({ type: 'object', additionalProperties: false, required: [] });
    expect(Object.keys(list.query?.['properties'] ?? {})).toContain('limit');
    expect(schemaOf('me').query).toBeNull();
  });

  it('rejects an empty name as validation and an unknown one as not_found', () => {
    expect(commandSchema(VERSION, [])).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(commandSchema(VERSION, [' ', '.'])).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(commandSchema(VERSION, ['task.fly'])).toMatchObject({ ok: false, error: { code: 'not_found', message: expect.stringContaining('taskoid schema --list') } });
    expect(commandSchema(VERSION, ['nothing'])).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('listCommandSchemas', () => {
  it('lists every mapped command once, sorted, each resolving to a documented operation', () => {
    const entries = listCommandSchemas(VERSION);
    const commands = entries.map((entry) => entry.command);
    expect(commands).toEqual([...commands].sort((a, b) => a.localeCompare(b, 'en')));
    expect(new Set(commands).size).toBe(commands.length);
    expect(commands).toEqual(expect.arrayContaining(['task.add', 'task.list', 'worklog.upsert', 'status-set.list', 'me']));
    expect(entries.find((entry) => entry.command === 'worklog.list')).toEqual({ command: 'worklog.list', operationId: 'workLogs', method: 'GET', path: API_ROUTES.workLogs.path });
  });
});
