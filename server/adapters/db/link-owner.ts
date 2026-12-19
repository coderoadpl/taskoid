import { decodePublicId } from '@taskoid/domain';

import { TOGETHER_PROVIDER_ID } from '#adapters/auth/together-plugin.js';
import { linkOwnerEnvSchema, parseTogetherOidcBlock } from '#core/config.js';
import { linkUpstreamOwner } from '#core/index.js';

import { createDb } from './client.js';
import { createUpstreamOwnerLinkStore } from './upstream-owner-link-store.js';
import { createUuidV7Generator } from './uuid-v7.js';

const env = linkOwnerEnvSchema.parse(process.env);
const block = parseTogetherOidcBlock(env);
if (!block.success) throw new Error('link-owner requires the complete TOGETHER_OIDC_* block');
const workspaceId = decodePublicId('wsp', block.data.TOGETHER_OIDC_OWNER_WORKSPACE_ID);
if (workspaceId === null) throw new Error('Invalid TOGETHER_OIDC_OWNER_WORKSPACE_ID');

const result = await linkUpstreamOwner(
  {
    subject: block.data.TOGETHER_OIDC_OWNER_SUBJECT,
    userId: block.data.TOGETHER_OIDC_OWNER_USER_ID,
    workspaceId,
    host: new URL(env.APP_BASE_URL).hostname.toLowerCase(),
  },
  {
    store: createUpstreamOwnerLinkStore(createDb(env.DB_DRIVER, env.DATABASE_URL), {
      providerId: TOGETHER_PROVIDER_ID,
      ids: createUuidV7Generator(),
    }),
  },
);

if (result.ok) {
  console.log(`Owner link applied: link ${result.value.link}, host ${result.value.host}`);
  process.exit(0);
}
console.error(`Owner link refused: ${result.error.code} (${JSON.stringify(result.error.details)})`);
process.exit(1);
