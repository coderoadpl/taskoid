import { describe, expect, it } from 'vitest';
import { parseWriteRequest } from './write-request.js';

const identity = { userId: 'u1', sessionId: 's1' };
const parse = (headers: Record<string, string> = {}, body: unknown = { title: 'Task' }, query = '') =>
  parseWriteRequest(new Request('https://example.test/api/v1/tasks' + query, { method: 'POST', headers }), body, identity, 'req');

describe('v1 write boundary', () => {
  it('defaults to api and binds the session user principal and request id', () => {
    expect(parse()).toMatchObject({ ok: true, value: { requestId: 'req', actorUserId: 'u1', principal: 'user:u1', sessionId: 's1', source: 'api', host: null, idempotencyKey: null, dryRun: false } });
  });
  it.each(['web', 'macos', 'ios', 'cli', 'mcp', 'api', 'hook', 'import', 'system'])('accepts declared source %s', (source) => {
    expect(parse({ 'Taskoid-Source': source, 'Taskoid-Host': 'host.example', 'Idempotency-Key': 'x'.repeat(255) })).toMatchObject({ ok: true, value: { source, host: 'host.example' } });
  });
  it.each([
    { 'Idempotency-Key': '' }, { 'Idempotency-Key': 'x'.repeat(256) }, { 'Idempotency-Key': 'has space' },
    { 'Idempotency-Key': 'é' }, { 'Taskoid-Source': 'browser' }, { 'Taskoid-Host': '' },
    { 'Taskoid-Host': 'x'.repeat(256) }, { 'Taskoid-Host': 'bad host' },
  ])('rejects malformed metadata %j', (headers) => {
    expect(parse(headers)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('validates dryRun rather than coercing arbitrary strings', () => {
    expect(parse({}, {}, '?dryRun=true')).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(parse({}, {}, '?dryRun=false')).toMatchObject({ ok: true, value: { dryRun: false } });
    expect(parse({}, {}, '?dryRun=1')).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(parse({}, undefined)).toMatchObject({ ok: true });
    expect(parse({}, () => {})).toMatchObject({ ok: false });
  });
  it.each(['dryrun', '__proto__', 'constructor', 'toString'])('rejects unknown query field %s with actionable details', (field) => {
    expect(parse({}, {}, `?${field}=true`)).toMatchObject({ ok: false, error: { code: 'validation', details: { unknownFields: [field] } } });
  });
  it('reports encoded and multiple unknown fields before parsing known values', () => {
    expect(parse({}, {}, '?%5F%5Fproto%5F%5F=true&dryrun=true&dryRun=invalid')).toMatchObject({ ok: false, error: { code: 'validation', details: { unknownFields: ['__proto__', 'dryrun'] } } });
  });
  it.each(['?dryRun=true&dryRun=false', '?dryRun=true&dryRun=true', '?other=x&other=y'])('rejects repeated query fields %s', (query) => {
    expect(parse({}, {}, query)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('canonicalizes nested object keys but preserves array order and raw input semantics', () => {
    const hash = (body: unknown) => { const result = parse({}, body); return result.ok ? result.value.requestHash : ''; };
    expect(hash({ b: [1, { d: true, c: null }], a: 'x' })).toBe(hash({ a: 'x', b: [1, { c: null, d: true }] }));
    expect(hash([1, 2])).not.toBe(hash([2, 1]));
    expect(hash({ title: 'x ' })).not.toBe(hash({ title: 'x' }));
    const first = parse();
    const patch = parseWriteRequest(new Request('https://example.test/api/v1/tasks', { method: 'PATCH' }), { title: 'Task' }, identity, 'req');
    const path = parseWriteRequest(new Request('https://example.test/api/v1/other', { method: 'POST' }), { title: 'Task' }, identity, 'req');
    expect(first.ok && patch.ok && first.value.requestHash !== patch.value.requestHash).toBe(true);
    expect(first.ok && path.ok && first.value.requestHash !== path.value.requestHash).toBe(true);
  });
});
