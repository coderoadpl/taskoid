import { z } from 'zod';

export const auditEventIdSchema = z.string().regex(/^aud_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
