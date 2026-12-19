import { resolve } from 'node:path';

import { liveCliDeps, runCli } from './prod1-cutover-cli.js';

const result = await runCli(process.argv.slice(2), liveCliDeps({
  repoRoot: resolve(import.meta.dirname, '..'),
  cwd: process.env['INIT_CWD'] ?? process.cwd(),
  env: process.env,
}));
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
