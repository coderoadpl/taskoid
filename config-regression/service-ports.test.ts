import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const requireFromKnip = createRequire(require.resolve('knip'));
const yaml = z.object({ parse: z.custom<(source: string) => unknown>((value) => typeof value === 'function') })
  .parse(requireFromKnip('yaml'));

const shortPort = z.union([z.number(), z.string()]);
const envSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).transform(String)).default({});
const serviceSchema = z.object({ ports: z.array(shortPort).default([]) });
const stepSchema = z.object({ run: z.string().optional(), env: envSchema });
const workflowSchema = z.object({
  env: envSchema,
  jobs: z.record(z.string(), z.object({
    services: z.record(z.string(), serviceSchema).default({}),
    env: envSchema,
    steps: z.array(stepSchema).default([]),
  })),
});
type Workflow = z.infer<typeof workflowSchema>;
const composeSchema = z.object({
  services: z.record(z.string(), z.object({
    ports: z.array(z.union([shortPort, z.object({ published: shortPort.optional() })])).default([]),
  })),
});
const root = new URL('../', import.meta.url);
const dotenv = parseEnv(readFileSync(new URL('.env.example', root), 'utf8'));

const workflowsIn = (dir: string): Map<string, URL> => {
  const directory = new URL(`../.github/${dir}/`, import.meta.url);
  if (!existsSync(directory)) return new Map();
  return new Map(readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map(({ name }) => [name, new URL(name, directory)]));
};

const effectiveWorkflows = (): Map<string, URL> =>
  new Map([...workflowsIn('workflows'), ...workflowsIn('workflows-staged')]);

const parseWorkflow = (source: string): Workflow => workflowSchema.parse(yaml.parse(source));

const inEphemeralRange = (hostPort: string): boolean => {
  const [start, end = start] = hostPort.split('-');
  return Number(start) <= 60999 && Number(end) >= 32768;
};

const hasEphemeralHostPort = (mapping: string | number): boolean => {
  if (typeof mapping === 'number') return false;
  const hostRange = /(?:^|:)(\d+(?:-\d+)?):\d+(?:-\d+)?(?:\/[a-z]+)?$/i.exec(mapping)?.[1];
  return hostRange !== undefined && inEphemeralRange(hostRange);
};

const interpolate = (text: string, env: Record<string, string | undefined>): string =>
  text.replace(/\$(?:\{([A-Z_][A-Z_0-9]*)(?::-([^}]*))?\}|([A-Z_][A-Z_0-9]*))/giu, (_, braced?: string, fallback?: string, bare?: string) => {
    const value = env[braced ?? bare ?? ''];
    return value !== undefined && value !== '' ? value : fallback ?? '';
  });

const BLANKS = new Set([' ', '\t', '\r']);
const SEPARATORS = new Set(['\n', ';', '&', '|']);
const DOUBLE_QUOTE_ESCAPES = new Set(['$', '`', '"', '\\', '\n']);

const closingIndex = (script: string, from: number, open: string, close: string): number => {
  let depth = 1;
  let quote: string | undefined;
  for (let index = from; index < script.length; index += 1) {
    const char = script.charAt(index);
    if (char === '\\' && quote !== "'") index += 1;
    else if (quote !== undefined) quote = char === quote ? undefined : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    } else if (char === open) depth += 1;
  }
  return script.length;
};

type ShellToken = string[] | '(' | ')';

const shellCommands = (script: string): ShellToken[] => {
  const commands: ShellToken[] = [];
  let words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  const endWord = (): void => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let index = 0; index < script.length; index += 1) {
    const char = script.charAt(index);
    const next = script.charAt(index + 1);
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word = `${word ?? ''}${char}`;
    } else if (char === '\\') {
      index += 1;
      if (next !== '\n') word = `${word ?? ''}${quote === '"' && !DOUBLE_QUOTE_ESCAPES.has(next) ? char : ''}${next}`;
    } else if ((char === '$' && next === '(') || char === '`') {
      const start = index + (char === '`' ? 1 : 2);
      const end = char === '`' ? closingIndex(script, start, '', '`') : closingIndex(script, start, '(', ')');
      commands.push('(', ...shellCommands(script.slice(start, end)), ')');
      word = `${word ?? ''}${script.slice(index, end + 1)}`;
      index = end;
    } else if (quote === '"') {
      if (char === '"') quote = undefined;
      else word = `${word ?? ''}${char}`;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (char === '#' && word === undefined) {
      const newline = script.indexOf('\n', index);
      index = newline === -1 ? script.length : newline - 1;
    } else if (BLANKS.has(char)) endWord();
    else if (SEPARATORS.has(char)) endCommand();
    else if (char === '(' || char === ')') {
      endCommand();
      commands.push(char);
    } else word = `${word ?? ''}${char}`;
  }
  endCommand();
  return commands;
};

const DOCKER_VALUED_OPTIONS = new Set([
  '-c', '--context', '-H', '--host', '-l', '--log-level', '--config', '--tlscacert', '--tlscert', '--tlskey',
]);
const COMPOSE_VALUED_OPTIONS = new Set([
  '-f', '--file', '-p', '--project-name', '--project-directory', '--env-file', '--profile', '--ansi', '--progress',
  '--parallel',
]);

const readOptions = (words: string[], from: number, valued: Set<string>) => {
  const options: { name: string; value: string }[] = [];
  let index = from;
  for (let word = words[index]; word?.startsWith('-') === true && word !== '-' && word !== '--'; word = words[index]) {
    const equals = word.indexOf('=');
    const short = word.slice(0, 2);
    if (word.startsWith('--') && equals > 0) options.push({ name: word.slice(0, equals), value: word.slice(equals + 1) });
    else if (valued.has(word)) {
      index += 1;
      options.push({ name: word, value: words[index] ?? '' });
    } else if (!word.startsWith('--') && word.length > 2 && valued.has(short)) {
      options.push({ name: short, value: word.slice(2).replace(/^=/, '') });
    } else options.push({ name: word, value: '' });
    index += 1;
  }
  return { options, next: index };
};

const WRAPPER_VALUED_OPTIONS = new Map<string, Set<string>>([
  ['sudo', new Set([
    '-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir',
    '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-U', '--other-user',
  ])],
  ['env', new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])],
  ['command', new Set()],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['time', new Set()],
]);

const ASSIGNMENT = /^([A-Za-z_][A-Za-z_0-9]*)=(.*)$/su;

const COMPOUND_INTRODUCERS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{']);

const withoutIntroducers = (words: string[]): string[] => {
  const start = words.findIndex((word) => !COMPOUND_INTRODUCERS.has(word));
  return start === -1 ? [] : words.slice(start);
};

const programName = (word: string | undefined): string | undefined => word?.split('/').at(-1);

const commandPosition = (words: string[]): { index: number; assigned: string[] } => {
  const assigned: string[] = [];
  let index = 0;
  for (;;) {
    for (let word = words[index]; word !== undefined && ASSIGNMENT.test(word); word = words[index]) {
      assigned.push(word);
      index += 1;
    }
    const valued = WRAPPER_VALUED_OPTIONS.get(programName(words[index]) ?? '');
    if (valued === undefined) return { index, assigned };
    index = readOptions(words, index + 1, valued).next;
    if (words[index] === '--') index += 1;
  }
};

const explicitComposeFiles = (words: string[], index: number): string[] | undefined => {
  const program = programName(words[index]);
  const docker = program === 'docker' ? readOptions(words, index + 1, DOCKER_VALUED_OPTIONS).next : -1;
  if (program !== 'docker-compose' && words[docker] !== 'compose') return undefined;
  return readOptions(words, (program === 'docker' ? docker : index) + 1, COMPOSE_VALUED_OPTIONS).options
    .filter(({ name }) => name === '-f' || name === '--file')
    .map(({ value }) => value);
};

const DEFAULT_COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

const isRepoFile = (path: string): boolean => {
  const url = new URL(path, root);
  return path !== '' && existsSync(url) && statSync(url).isFile();
};

const assignments = (words: string[], env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(words.flatMap((word) => {
    const [, key, value] = ASSIGNMENT.exec(word) ?? [];
    return key === undefined ? [] : [[key, interpolate(value ?? '', env)]];
  }));

type ComposeCall = { files: string[]; env: Record<string, string | undefined> };

type ShellScope = { env: Record<string, string | undefined>; exported: Set<string> };

const composeCalls = (script: string, stepEnv: Record<string, string | undefined>): ComposeCall[] => {
  let scope: ShellScope = { env: { ...stepEnv }, exported: new Set(Object.keys(stepEnv)) };
  const outerScopes: ShellScope[] = [];
  const calls: ComposeCall[] = [];
  for (const tokens of shellCommands(script)) {
    if (tokens === '(') {
      outerScopes.push(scope);
      scope = { env: { ...scope.env }, exported: new Set(scope.exported) };
      continue;
    }
    if (tokens === ')') {
      scope = outerScopes.pop() ?? scope;
      continue;
    }
    const words = withoutIntroducers(tokens);
    const shellEnv = scope.env;
    if (words.every((word) => ASSIGNMENT.test(word))) {
      for (const [key, value] of Object.entries(assignments(words, shellEnv))) {
        if (scope.exported.has(key)) shellEnv[key] = value;
      }
      continue;
    }
    const { index, assigned } = commandPosition(words);
    if (words[0] === 'export') {
      for (const word of words.slice(1)) scope.exported.add(ASSIGNMENT.exec(word)?.[1] ?? word);
      Object.assign(shellEnv, assignments(words.slice(1), shellEnv));
    }
    const explicit = explicitComposeFiles(words, index);
    if (explicit === undefined) continue;
    const env = { ...shellEnv, ...assignments(assigned, shellEnv) };
    const configured = env['COMPOSE_FILE'] ?? '';
    const separator = env['COMPOSE_PATH_SEPARATOR'] ?? '';
    const files = explicit.length > 0 ? explicit.map((path) => interpolate(path, env))
      : configured !== '' ? configured.split(separator === '' ? ':' : separator)
      : DEFAULT_COMPOSE_FILES.filter(isRepoFile).slice(0, 1);
    calls.push({ files: files.filter((path) => path !== ''), env });
  }
  return calls;
};

const LOOPBACK_PORT =
  /(?:\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)|\[(?:::1?|(?:0{1,4}:){7}0{0,3}1)\]):(\d+)\b/giu;

const composeJobs = (workflow: Workflow): string[] =>
  Object.entries(workflow.jobs)
    .filter(([, { steps }]) => steps.some(({ run }) => run !== undefined && composeCalls(run, {}).length > 0))
    .map(([job]) => job);

const publicationViolations = (composeFile: string, env: Record<string, string | undefined>): string[] => {
  if (!isRepoFile(composeFile)) return [`loads missing ${composeFile}`];
  const compose = composeSchema.parse(yaml.parse(readFileSync(new URL(composeFile, root), 'utf8')));
  return Object.entries(compose.services).flatMap(([service, { ports }]) => ports.flatMap((port) => {
    const resolved = interpolate(typeof port === 'object' ? String(port.published ?? '') : String(port), env);
    if (resolved.includes('$')) return [`leaves ${composeFile} ${service} unresolved`];
    const ephemeral = typeof port === 'object' ? inEphemeralRange(resolved) : hasEphemeralHostPort(resolved);
    return ephemeral ? [`publishes ${composeFile} ${service} on ${resolved}`] : [];
  }));
};

const composeViolations = (file: string, workflow: Workflow, job: string): string[] => {
  const { env: jobEnv, steps } = workflow.jobs[job] ?? { env: {}, steps: [] };
  const violations: string[] = [];
  for (const step of steps) {
    if (step.run === undefined) continue;
    for (const { files, env } of composeCalls(step.run, { ...dotenv, ...workflow.env, ...jobEnv, ...step.env })) {
      if (files.length === 0) violations.push(`${file}: ${job} runs Compose without -f or COMPOSE_FILE`);
      for (const composeFile of new Set(files)) {
        violations.push(...publicationViolations(composeFile, env).map((violation) => `${file}: ${job} ${violation}`));
      }
    }
  }
  const texts = [
    ...Object.values(workflow.env),
    ...Object.values(jobEnv),
    ...steps.flatMap(({ run, env }) => [run ?? '', ...Object.values(env)]),
  ];
  for (const text of texts) {
    for (const [probe, port = ''] of text.matchAll(LOOPBACK_PORT)) {
      if (inEphemeralRange(port)) violations.push(`${file}: ${job} probes ${probe}`);
    }
  }
  return [...new Set(violations)];
};

const effectiveComposeJobs = (): [string, string][] =>
  [...effectiveWorkflows()].flatMap(([file, path]) =>
    composeJobs(parseWorkflow(readFileSync(path, 'utf8'))).map((job): [string, string] => [file, job]));

it('keeps fixed service host ports out of the Linux ephemeral range', () => {
  const violations: string[] = [];
  const files = effectiveWorkflows();
  expect(files.size).toBeGreaterThan(0);
  for (const [file, path] of files) {
    const { jobs } = parseWorkflow(readFileSync(path, 'utf8'));
    for (const [job, { services }] of Object.entries(jobs)) {
      for (const [service, { ports }] of Object.entries(services)) {
        for (const mapping of ports.filter(hasEphemeralHostPort)) {
          violations.push(`${file}: ${job}.${service} maps ${String(mapping)}`);
        }
      }
    }
  }
  expect(violations).toEqual([]);
});

it('finds every workflow job that boots a Compose stack', () => {
  expect(effectiveComposeJobs()).toEqual(expect.arrayContaining([
    ['selfhost.yml', 'docker-smoke'],
    ['dr-acceptance.yml', 'dr-acceptance'],
  ]));
});

it.each(effectiveComposeJobs())('%s keeps %s Compose publications and probes out of the Linux ephemeral range', (file, job) => {
  const workflow = effectiveWorkflows().get(file);
  if (workflow === undefined) throw new Error(`${file} disappeared`);
  expect(composeViolations(file, parseWorkflow(readFileSync(workflow, 'utf8')), job)).toEqual([]);
});

it('leaves no staged workflow identical to the live one it would replace', () => {
  const live = workflowsIn('workflows');
  const stale = [...workflowsIn('workflows-staged')]
    .filter(([name, path]) => {
      const promoted = live.get(name);
      return promoted !== undefined && readFileSync(promoted, 'utf8') === readFileSync(path, 'utf8');
    })
    .map(([name]) => name);
  expect(stale).toEqual([]);
});

describe('the Compose guard on a violating workflow', () => {
  const steps = (probe: string) => [
    { run: 'cp .env.example .env' },
    { run: 'docker compose -f docker-compose.prod.yml up -d --build' },
    { run: `curl -fsS ${probe}/api/health/ready` },
  ];

  it('flags the default app port and a fixed loopback probe', () => {
    const workflow = parseWorkflow(JSON.stringify({ jobs: { smoke: { steps: steps('http://localhost:46317') } } }));
    expect(composeJobs(workflow)).toEqual(['smoke']);
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([
      'fixture.yml: smoke publishes docker-compose.prod.yml app on 46317:46317',
      'fixture.yml: smoke probes localhost:46317',
    ]);
  });

  it('accepts APP_PORT below the range with a probe derived from it', () => {
    const workflow = parseWorkflow(JSON.stringify({
      env: { APP_PORT: 29317 },
      jobs: { smoke: { steps: steps('"http://localhost:$APP_PORT"') } },
    }));
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([]);
  });

  it('flags a Compose run that names no file', () => {
    const workflow = parseWorkflow(JSON.stringify({ jobs: { smoke: { steps: [{ run: 'docker compose up -d' }] } } }));
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([
      'fixture.yml: smoke runs Compose without -f or COMPOSE_FILE',
    ]);
  });

  it.each(['http://[::]:46317', 'http://[::1]:46317', 'https://[::1]:46317', '[::1]:46317', 'http://[0:0:0:0:0:0:0:1]:46317'])(
    'flags the IPv6 loopback probe %s',
    (probe) => {
      const workflow = parseWorkflow(JSON.stringify({
        env: { APP_PORT: 29317 },
        jobs: { smoke: { steps: steps(probe) } },
      }));
      expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([
        `fixture.yml: smoke probes ${probe.replace(/^https?:\/\//u, '')}`,
      ]);
    },
  );
});

describe('the Compose guard resolving files per invocation', () => {
  const job = (run: string, composeFile: string) => parseWorkflow(JSON.stringify({
    env: { APP_PORT: 29317, COMPOSE_FILE: composeFile },
    jobs: { smoke: { steps: [{ run }] } },
  }));
  const devPublications = [
    'fixture.yml: smoke publishes docker-compose.dev.yml db on 46354:5432',
    'fixture.yml: smoke publishes docker-compose.dev.yml mailpit on 46325:1025',
    'fixture.yml: smoke publishes docker-compose.dev.yml mailpit on 46380:8025',
  ];

  it.each([
    'docker compose -fdocker-compose.dev.yml up -d',
    'docker compose -f docker-compose.dev.yml up -d',
    'docker compose --file docker-compose.dev.yml up -d',
    'docker compose --file=docker-compose.dev.yml up -d',
    'docker compose -f "docker-compose.dev.yml" up -d',
    "docker-compose -f 'docker-compose.dev.yml' up -d",
    'docker compose -f docker-compose.prod.yml -f docker-compose.dev.yml up -d',
    'docker compose --profile backup -f docker-compose.dev.yml up -d',
    'COMPOSE_FILE=docker-compose.dev.yml docker compose up -d',
    'export COMPOSE_FILE=docker-compose.dev.yml\ndocker compose up -d',
    'COMPOSE_FILE=docker-compose.dev.yml\ndocker compose up -d',
    'env COMPOSE_FILE=docker-compose.dev.yml docker compose up -d',
  ])('checks the stack %j loads, not the COMPOSE_FILE production one', (run) => {
    expect(composeViolations('fixture.yml', job(run, 'docker-compose.prod.yml'), 'smoke')).toEqual(devPublications);
  });

  it.each([
    'docker compose -f docker-compose.prod.yml up -d',
    'docker compose -f docker-compose.prod.yml logs -f',
    'docker-compose --file=docker-compose.prod.yml up -d',
  ])('lets %j override an unsafe COMPOSE_FILE', (run) => {
    expect(composeViolations('fixture.yml', job(run, 'docker-compose.dev.yml'), 'smoke')).toEqual([]);
  });

  it('splits COMPOSE_FILE on COMPOSE_PATH_SEPARATOR', () => {
    const workflow = parseWorkflow(JSON.stringify({
      env: { APP_PORT: 29317, COMPOSE_FILE: 'docker-compose.prod.yml,docker-compose.dev.yml', COMPOSE_PATH_SEPARATOR: ',' },
      jobs: { smoke: { steps: [{ run: 'docker compose up -d' }] } },
    }));
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual(devPublications);
  });

  it('flags a Compose file that does not exist', () => {
    expect(composeViolations('fixture.yml', job('docker compose -f missing.yml up -d', ''), 'smoke')).toEqual([
      'fixture.yml: smoke loads missing missing.yml',
    ]);
  });

  it.each([
    'docker  compose up -d',
    'docker\tcompose up -d',
    'docker --context default compose up -d',
    'docker -H unix:///var/run/docker.sock compose up -d',
    'docker --debug compose up -d',
    '/usr/bin/docker compose up -d',
    'docker \\\n  compose \\\n  up -d',
    'cp .env.example .env && docker compose up -d',
    'true || docker compose up -d; true',
    'published="$(docker compose up -d)"',
    'sudo docker compose up -d | tee compose.log',
  ])('discovers the Compose job behind %j', (run) => {
    const workflow = job(run, 'docker-compose.dev.yml');
    expect(composeJobs(workflow)).toEqual(['smoke']);
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual(devPublications);
  });

  it.each([
    'echo "docker compose up -d"',
    'docker run --rm alpine compose',
    'grep docker compose.log',
    '# docker compose up -d',
    'echo docker compose up -d',
    'echo if docker compose up -d',
  ])('ignores %j, which never runs Compose', (run) => {
    const workflow = job(run, 'docker-compose.dev.yml');
    expect(composeJobs(workflow)).toEqual([]);
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual([]);
  });

  it.each([
    'sudo -u root docker compose up -d',
    'sudo -E -- docker compose up -d',
    'env -i COMPOSE_PROFILES=backup docker compose up -d',
    'command docker compose up -d',
    'exec docker compose up -d',
    'nohup docker compose up -d',
    'time -p docker compose up -d',
  ])('discovers the Compose run behind the wrapper in %j', (run) => {
    expect(composeViolations('fixture.yml', job(run, 'docker-compose.dev.yml'), 'smoke')).toEqual(devPublications);
  });

  it.each([
    'if docker compose -f docker-compose.dev.yml up -d; then\n  echo ready\nfi',
    'if true; then docker compose -f docker-compose.dev.yml up -d; fi',
    'if ! docker compose -f docker-compose.dev.yml up -d; then exit 1; fi',
    '{ docker compose -f docker-compose.dev.yml up -d; }',
    'if false; then true; elif docker compose -f docker-compose.dev.yml up -d; then true; fi',
    'if false; then true; else docker compose -f docker-compose.dev.yml up -d; fi',
    'while ! docker compose -f docker-compose.dev.yml up -d; do sleep 1; done',
    'until false; do docker compose -f docker-compose.dev.yml up -d; done',
    'if ! COMPOSE_FILE=docker-compose.dev.yml docker compose up -d; then exit 1; fi',
  ])('discovers the Compose run inside the shell compound command %j', (run) => {
    const workflow = job(run, 'docker-compose.prod.yml');
    expect(composeJobs(workflow)).toEqual(['smoke']);
    expect(composeViolations('fixture.yml', workflow, 'smoke')).toEqual(devPublications);
  });
});

describe('the Compose guard keeping subshell scope', () => {
  const job = (run: string) => parseWorkflow(JSON.stringify({
    env: { APP_PORT: 46317 },
    jobs: { smoke: { steps: [{ run }] } },
  }));

  it.each([
    '(export APP_PORT=29317)\ndocker compose -f docker-compose.prod.yml up -d',
    '(APP_PORT=29317)\ndocker compose -f docker-compose.prod.yml up -d',
    ': "$(export APP_PORT=29317)"\ndocker compose -f docker-compose.prod.yml up -d',
    'env APP_PORT=29317\ndocker compose -f docker-compose.prod.yml up -d',
  ])('does not let %j leak into the outer shell', (run) => {
    expect(composeViolations('fixture.yml', job(run), 'smoke')).toEqual([
      'fixture.yml: smoke publishes docker-compose.prod.yml app on 46317:46317',
    ]);
  });

  it.each([
    '(export APP_PORT=29317; docker compose -f docker-compose.prod.yml up -d)',
    'APP_PORT=29317\ndocker compose -f docker-compose.prod.yml up -d',
    'if false; then true; else export APP_PORT=29317; fi\ndocker compose -f docker-compose.prod.yml up -d',
    '{ APP_PORT=29317; }\ndocker compose -f docker-compose.prod.yml up -d',
  ])('applies %j to the Compose run in the same shell', (run) => {
    expect(composeViolations('fixture.yml', job(run), 'smoke')).toEqual([]);
  });
});
