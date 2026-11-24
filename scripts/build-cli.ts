import { relative } from 'node:path';

import { buildCliBinary, buildCliBundle } from './cli-binary.js';

const target = process.argv[2];
if (target !== 'bundle' && target !== 'binary') {
  console.error('usage: tsx scripts/build-cli.ts bundle|binary');
  process.exit(2);
}
const bundle = await buildCliBundle();
console.log(`build:cli: ${relative(process.cwd(), bundle)}`);
if (target === 'binary') console.log(`build:cli-binary: ${relative(process.cwd(), await buildCliBinary(undefined, bundle))}`);
