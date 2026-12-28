import { encodePublicId } from '@taskoid/domain';

import { firstAccountEnvSchema } from '#core/config.js';
import { createFirstAccount } from '#core/index.js';

import { createDbHandle, redactConnectionSecrets } from './client.js';
import { createFirstAccountStore, createWorkspaceHostStore } from './first-account-store.js';
import { createUuidV7Generator } from './uuid-v7.js';

const parsed = firstAccountEnvSchema.safeParse(process.env);
if (!parsed.success) {
  const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
  console.error(`First account refused: invalid or missing ${fields.join(', ')}`);
  process.exit(1);
}
const env = parsed.data;

const run = async (): Promise<number> => {
  const { db, close } = createDbHandle(env.DB_DRIVER, env.DATABASE_URL);
  try {
    const result = await createFirstAccount(
      { email: env.FIRST_ACCOUNT_EMAIL, name: env.FIRST_ACCOUNT_NAME },
      {
        store: createFirstAccountStore(db),
        ids: createUuidV7Generator(),
        clock: { nowIso: () => new Date().toISOString() },
      },
    );
    if (!result.ok) {
      console.error(`First account refused: ${result.error.code} (${JSON.stringify(result.error.details)})`);
      return 1;
    }
    const { change, account } = result.value;
    const host = env.FIRST_ACCOUNT_HOST;
    if (host !== undefined) {
      const attached = await createWorkspaceHostStore(db).attach({ id: createUuidV7Generator().nextId(), tenantId: account.tenantId, host });
      if (!attached) {
        console.error(`First account refused: another workspace already serves ${host}`);
        return 1;
      }
    }
    console.log(`First account ${change}`);
    console.log(`TASKOID_TAILSCALE_OWNER_USER_ID=${account.userId}`);
    console.log(`TASKOID_TAILSCALE_WORKSPACE_ID=${encodePublicId('wsp', account.workspaceId)}`);
    console.log(`tenant_id=${account.tenantId}`);
    console.log(`workspace_slug=${account.workspaceSlug}`);
    if (host !== undefined) console.log(`host=${host}`);
    return 0;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const message = cause instanceof Error ? cause.message || cause.name : 'unknown error';
    console.error(`First account failed: ${redactConnectionSecrets(message, env.DATABASE_URL)}`);
    return 1;
  } finally {
    await close();
  }
};

process.exitCode = await run();
