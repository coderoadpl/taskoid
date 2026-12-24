import { type Check, fail, type Fetch, ok } from './prod1-checks.js';
import { type ExpectedRelease, healthChecks, signInCheck, spoofChecks, unauthenticatedChecks, verifyOrigin } from './prod1-verify.js';

export type SmokeMode =
  | { readonly kind: 'full' }
  | { readonly kind: 'attest'; readonly expected: ExpectedRelease }
  | { readonly kind: 'error'; readonly message: string };

export const smokeMode = (env: NodeJS.ProcessEnv): SmokeMode => {
  const mode = env['SMOKE_MODE'] || 'full';
  const expectVersion = env['EXPECTED_VERSION'] || undefined;
  if (mode === 'attest') return { kind: 'attest', expected: { expectSha: env['EXPECTED_SHA'] || undefined, expectVersion } };
  if (mode !== 'full') return { kind: 'error', message: `SMOKE_MODE must be full or attest, not "${mode}"` };
  return expectVersion === undefined ? { kind: 'full' } : { kind: 'error', message: 'EXPECTED_VERSION is checked only with SMOKE_MODE=attest' };
};

export const runAttest = async (baseUrl: string, expected: ExpectedRelease, fetchImpl: Fetch): Promise<Check[]> => {
  const target = verifyOrigin(baseUrl);
  if (target.kind === 'error') return [fail('target', target.message)];
  const { origin } = target.url;
  return [
    ok('target', origin),
    ...(await healthChecks(origin, expected, fetchImpl)),
    await signInCheck(origin, fetchImpl),
    ...(await unauthenticatedChecks(origin, fetchImpl, 'optional')),
    ...(await spoofChecks(target.url, fetchImpl)),
  ];
};
