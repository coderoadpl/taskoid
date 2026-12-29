import { randomBytes } from 'node:crypto';

import { z } from 'zod';

import { passwordLinkEnvSchema } from '#core/config.js';

import { createDbHandle, redactConnectionSecrets } from './client.js';
import { createPasswordLinkStore } from './password-link-store.js';
import { createUuidV7Generator } from './uuid-v7.js';

const PASSWORD_LINK_TTL_MINUTES = 15;

const email = z.string().trim().toLowerCase().pipe(z.email().max(320)).safeParse(process.argv.slice(2).find((arg) => arg !== '--'));
if (!email.success) {
  console.error('Usage: password-link <email of an existing account>');
  process.exit(2);
}
const parsed = passwordLinkEnvSchema.safeParse(process.env);
if (!parsed.success) {
  const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
  console.error(`Password link refused: ${problems.join('; ')}`);
  process.exit(1);
}
const env = parsed.data;

const run = async (): Promise<number> => {
  const { db, close } = createDbHandle(env.DB_DRIVER, env.DATABASE_URL);
  try {
    const token = randomBytes(32).toString('base64url');
    const issued = await createPasswordLinkStore(db).replace({
      email: email.data,
      token,
      id: createUuidV7Generator().nextId(),
      expiresAt: new Date(Date.now() + PASSWORD_LINK_TTL_MINUTES * 60_000),
    });
    if (!issued) {
      console.error('Password link refused: no account has this address');
      return 1;
    }
    console.error(`Open this link within ${String(PASSWORD_LINK_TTL_MINUTES)} minutes. It works once, replaces every earlier link and signs the account out everywhere:`);
    console.log(new URL(`/reset-password#token=${token}`, env.APP_BASE_URL).toString());
    return 0;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const message = cause instanceof Error ? cause.message || cause.name : 'unknown error';
    console.error(`Password link failed: ${redactConnectionSecrets(message, env.DATABASE_URL)}`);
    return 1;
  } finally {
    await close();
  }
};

process.exitCode = await run();
