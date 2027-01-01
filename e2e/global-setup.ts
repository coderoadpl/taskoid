import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCliBundle } from '../scripts/cli-binary.js';

export default async () => {
  const dir = await mkdtemp(join(tmpdir(), 'taskoid-e2e-cli-'));
  process.env['TASKOID_E2E_CLI'] = await buildCliBundle(join(dir, 'taskoid.cjs'));
  return () => rm(dir, { recursive: true, force: true });
};
