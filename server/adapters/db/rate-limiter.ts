import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RateLimiter } from '#core/oauth-port.js';
import type { Db } from './client.js';

const hitSchema = z.object({ rows: z.array(z.object({ count: z.coerce.number(), last_request: z.coerce.number() })).length(1) });

export const createRateLimiter = (db: Db): RateLimiter => ({
  hit: async (key, rule, now) => {
    const nowMs = now.getTime();
    const windowMs = rule.windowSeconds * 1000;
    const result = await db.execute(sql`
      INSERT INTO rate_limit (id, key, count, last_request) VALUES (${randomUUID()}, ${key}, 1, ${nowMs}::bigint)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rate_limit.last_request <= ${nowMs - windowMs}::bigint THEN 1 ELSE rate_limit.count + 1 END,
        last_request = CASE WHEN rate_limit.last_request <= ${nowMs - windowMs}::bigint THEN ${nowMs}::bigint ELSE rate_limit.last_request END
      RETURNING count, last_request`);
    const [row] = hitSchema.parse(result).rows;
    const count = row?.count ?? 1;
    const windowStart = row?.last_request ?? nowMs;
    return { allowed: count <= rule.max, retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000)) };
  },
});
