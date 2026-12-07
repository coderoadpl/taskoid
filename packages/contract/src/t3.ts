import { z } from 'zod';
import { t3EnvironmentIdSchema, t3HostMappingSchema } from '@taskoid/domain';
import { dryRunSchema } from './write.js';

export const t3HostMappingsSchema = z.object({ items: z.array(t3HostMappingSchema) });
export const t3HostMappingPutInputSchema = z.strictObject({ environmentId: t3EnvironmentIdSchema });
export const emptyT3HostMappingInputSchema = z.strictObject({});
export const t3HostMappingWriteResultSchema = z.object({ mapping: t3HostMappingSchema });
export const t3HostMappingWriteOutputSchema = z.union([t3HostMappingWriteResultSchema, dryRunSchema(t3HostMappingWriteResultSchema)]);
