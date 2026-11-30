import { z } from 'zod';

export const pageKeySchema = z.object({
  createdAt: z.string().datetime().refine((value) => !value.startsWith('0000-'), 'A cursor timestamp must be in year 0001 or later'),
  id: z.uuid(),
});

export type PageKey = z.infer<typeof pageKeySchema>;

export interface PageRequest {
  readonly after: PageKey | null;
  readonly limit: number;
}

export interface Page<T> {
  readonly items: T[];
  readonly next: PageKey | null;
}
