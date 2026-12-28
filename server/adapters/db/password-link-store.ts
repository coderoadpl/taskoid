import { and, eq, like } from 'drizzle-orm';

import type { Db } from './client.js';
import { user, verification } from './schema.js';

/** The identifier Better Auth's own `/reset-password` looks a token up by. */
const RESET_IDENTIFIER_PREFIX = 'reset-password:';

export interface PasswordLinkRequest {
  email: string;
  token: string;
  id: string;
  expiresAt: Date;
}

export const createPasswordLinkStore = (db: Db) => ({
  /** Replaces every outstanding reset token of the account; false when the address has none. */
  replace: (request: PasswordLinkRequest): Promise<boolean> =>
    db.transaction(async (tx) => {
      const [account] = await tx.select({ id: user.id }).from(user).where(eq(user.email, request.email)).for('update');
      if (account === undefined) return false;
      await tx
        .delete(verification)
        .where(and(like(verification.identifier, `${RESET_IDENTIFIER_PREFIX}%`), eq(verification.value, account.id)));
      await tx.insert(verification).values({
        id: request.id,
        identifier: `${RESET_IDENTIFIER_PREFIX}${request.token}`,
        value: account.id,
        expiresAt: request.expiresAt,
      });
      return true;
    }),
});
