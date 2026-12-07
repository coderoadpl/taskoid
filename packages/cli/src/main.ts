import { CommanderError } from 'commander';

import { err, internal, validation } from '@taskoid/domain';

import { emit } from './output.js';
import { CliBail, enableHookSupervisor, program } from './program.js';

const wantsJson = process.argv.includes('--json');

// No top-level await: the single-file binary is a CommonJS bundle (Node SEA).
enableHookSupervisor();
export const done = program.parseAsync(process.argv).catch((error: unknown) => {
  if (error instanceof CliBail) return;
  if (error instanceof CommanderError) {
    // exitCode 0 = help/version, whose text is already on stdout; anything else
    // is a parse failure that becomes one validation envelope with exit 2.
    if (error.exitCode !== 0) emit(err(validation(error.message.replace(/^error:\s*/i, ''))), wantsJson, () => '');
    return;
  }
  if (error instanceof Error && error.message.startsWith('taskoid:')) {
    emit(err(internal(error.message)), wantsJson, () => '');
    return;
  }
  throw error;
});
