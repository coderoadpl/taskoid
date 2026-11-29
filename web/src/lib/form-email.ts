import { z } from 'zod';

export const formEmailSchema = z.string().trim().pipe(z.email());
