import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { HOOK_EVENTS } from '@taskoid/domain';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { TASKOID_SKILL } from '../packages/cli/src/taskoid-skill.js';

const rootDir = resolve(import.meta.dirname, '..');
const pluginDir = join(rootDir, 'plugins/taskoid');

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

const marketplaceSchema = z.strictObject({
  name: z.string().min(1),
  owner: z.strictObject({ name: z.string().min(1) }),
  plugins: z.array(z.strictObject({ name: z.string().min(1), source: z.string().startsWith('./'), description: z.string().min(1) })).length(1),
});
const pluginSchema = z.strictObject({ name: z.literal('taskoid'), description: z.string().min(1), version: z.string().regex(/^\d+\.\d+\.\d+$/u) });
const mcpSchema = z.strictObject({ mcpServers: z.strictObject({ taskoid: z.strictObject({ command: z.literal('taskoid'), args: z.tuple([z.literal('mcp')]) }) }) });
const hookCommandSchema = z.strictObject({ type: z.literal('command'), command: z.string(), timeout: z.number().positive().max(5) });
const hooksSchema = z.strictObject({
  description: z.string().min(1),
  hooks: z.partialRecord(z.enum(HOOK_EVENTS), z.array(z.strictObject({ matcher: z.string().optional(), hooks: z.array(hookCommandSchema).length(1) })).length(1)),
});

const filesUnder = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? filesUnder(path) : [path];
});

describe('the Claude Code plugin', () => {
  const marketplace = marketplaceSchema.parse(readJson(join(rootDir, '.claude-plugin/marketplace.json')));
  const plugin = pluginSchema.parse(readJson(join(pluginDir, '.claude-plugin/plugin.json')));
  const hooks = hooksSchema.parse(readJson(join(pluginDir, 'hooks/hooks.json')));

  it('is listed in the marketplace at its own directory with the CLI version', () => {
    expect(marketplace.plugins[0]).toMatchObject({ name: plugin.name, source: './plugins/taskoid', description: plugin.description });
    expect(plugin.version).toBe(z.object({ version: z.string() }).parse(readJson(join(rootDir, 'packages/cli/package.json'))).version);
  });

  it('starts the taskoid MCP server without any environment or secret', () => {
    expect(mcpSchema.safeParse(readJson(join(pluginDir, '.mcp.json'))).success).toBe(true);
  });

  it('hooks every recorded Claude Code event through the CLI within its timeout', () => {
    const events = Object.keys(hooks.hooks);
    expect(events).toEqual(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'SessionEnd']);
    for (const [event, groups] of Object.entries(hooks.hooks)) {
      for (const group of groups) expect(group.hooks[0]?.command, event).toBe(`taskoid hook claude-code ${event}`);
    }
    expect(hooks.hooks.SessionEnd?.[0]?.hooks[0]?.timeout).toBe(1.5);
  });

  it('matches only the tools of the taskoid MCP server, bundled or user-configured', () => {
    for (const event of ['PostToolUse', 'PostToolUseFailure'] as const) {
      const matcher = hooks.hooks[event]?.[0]?.matcher;
      expect(matcher, event).toBe('^mcp__(?:plugin_taskoid_)?taskoid__');
      const pattern = new RegExp(matcher ?? '$^', 'u');
      for (const tool of ['mcp__taskoid__task_get', 'mcp__plugin_taskoid_taskoid__worklog_update']) expect(pattern.test(tool), tool).toBe(true);
      for (const tool of [
        'mcp__my_taskoid_clone__task_get', 'mcp__taskoidx__task_get', 'mcp__plugin_other_taskoid__task_get', 'mcp__plugin_taskoid_cloud__task_get',
        'mcp__github__search_taskoid', 'Bash', 'x_mcp__taskoid__task_get',
      ]) expect(pattern.test(tool), tool).toBe(false);
    }
  });

  it('ships the same skill as the Codex setup', () => {
    expect(readFileSync(join(pluginDir, 'skills/taskoid/SKILL.md'), 'utf8')).toBe(TASKOID_SKILL);
    expect(TASKOID_SKILL).toMatch(/^---\nname: taskoid\ndescription: \S[^\n]+\n---\n/u);
  });

  it('holds no secret, token or local path', () => {
    const files = [join(rootDir, '.claude-plugin/marketplace.json'), ...filesUnder(pluginDir)];
    expect(files.length).toBe(5);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/bearer\s+\w|api[_-]?key|password\s*[:=]|secret\s*[:=]|token\s*[:=]|sk-[A-Za-z0-9]|gh[pousr]_[A-Za-z0-9]|\/Users\/|\/home\/|"env"\s*:/iu);
    }
  });
});
