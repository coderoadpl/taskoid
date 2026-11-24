import { z } from 'zod';

export const catalogTextSchema = z.string().refine((value) => !value.includes('\u0000') && !/[\uD800-\uDFFF]/u.test(value), 'Text must contain valid Unicode without U+0000');
export const catalogLengthSchema = (maxLength: number) => catalogTextSchema
  .refine((value) => Array.from(value).length <= maxLength, `Text must be at most ${maxLength} characters`).meta({ maxLength });
export const catalogNameSchema = (maxLength: number) => catalogTextSchema.trim().min(1).refine((value) => catalogLengthSchema(maxLength).safeParse(value).success, `Name must be at most ${maxLength} characters`).meta({ maxLength });
const unknownKeys = (issues: readonly z.core.$ZodIssue[]): string[] => issues.flatMap((issue) => issue.code === 'unrecognized_keys' ? issue.keys
  : issue.code === 'invalid_union' ? issue.errors.flatMap(unknownKeys) : []);
export const validationDetails = (error: z.ZodError) => ({
  ...error.flatten(), unknownFields: [...new Set(unknownKeys(error.issues))],
});
