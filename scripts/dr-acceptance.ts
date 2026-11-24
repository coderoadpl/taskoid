import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createCliAgent } from './cli-agent.js';
import { assertDrWorkloadPresent, captureDrState, diffDrStates, diffTableCounts, drStateSchema, parseTableCounts, signIn, writeDrWorkload } from './dr-workload.js';
import { SmokeFailure } from './smoke-cli.js';

const usage = 'Usage: dr:acceptance write <snapshot.json> | verify <snapshot.json> | counts <expected.txt> <actual.txt>';
const [command, first, second] = process.argv.slice(2).filter((arg) => arg !== '--');
const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:46317';
const email = process.env['DR_EMAIL'] ?? 'demo@taskoid.test';
const password = process.env['DR_PASSWORD'] ?? 'demo-taskoid-1234';
const tenant = process.env['DR_TENANT'] ?? 'acme';

const home = mkdtempSync(join(tmpdir(), 'dr-acceptance-'));
try {
  if (command === 'counts' && first && second) {
    const diff = diffTableCounts(parseTableCounts(readFileSync(first, 'utf8')), parseTableCounts(readFileSync(second, 'utf8')));
    if (diff.length > 0) throw new SmokeFailure(`restored row counts differ:\n${diff.join('\n')}`);
    console.log('dr:acceptance: row counts per table are identical');
  } else if ((command === 'write' || command === 'verify') && first) {
    const agent = createCliAgent({ baseUrl, tenant, home });
    await signIn(agent, email, password);
    if (command === 'write') {
      await writeDrWorkload(agent);
      const state = await captureDrState(agent);
      assertDrWorkloadPresent(state);
      writeFileSync(first, `${JSON.stringify(state, null, 2)}\n`);
      console.log(`dr:acceptance: wrote the drill workload (${String(state.audit.length)} audit events) to ${first}`);
    } else {
      const expected = drStateSchema.parse(JSON.parse(readFileSync(first, 'utf8')));
      const diff = diffDrStates(expected, await captureDrState(agent));
      if (diff.length > 0) throw new SmokeFailure(`the restored stack answers differently through the CLI:\n${diff.join('\n')}`);
      console.log(`dr:acceptance: the restored stack matches the snapshot (${String(expected.audit.length)} audit events)`);
    }
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`dr:acceptance: FAIL\n${error instanceof SmokeFailure ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}
