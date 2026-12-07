import { HOOK_INNER_ENV, parseHookInvocation, trySuperviseHook } from './hook-supervisor.js';

const run = async (): Promise<void> => {
  if (trySuperviseHook(process.argv)) return;
  const innerHook = process.env[HOOK_INNER_ENV] === '1' ? parseHookInvocation(process.argv) : null;
  if (innerHook !== null) {
    const { runHookInvocation } = await import('./hook-entry.js');
    await runHookInvocation(innerHook);
    return;
  }
  const [{ CommanderError }, { err, internal, validation }, { emit }, { CliBail, enableHookSupervisor, program }] = await Promise.all([
    import('commander'), import('@taskoid/domain'), import('./output.js'), import('./program.js'),
  ]);
  enableHookSupervisor();
  const wantsJson = process.argv.includes('--json');
  try {
    await program.parseAsync(process.argv);
  } catch (error: unknown) {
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
  }
};

export const done = run();
