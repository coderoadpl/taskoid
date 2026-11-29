import { z } from 'zod';
import { decodePublicId } from '@taskoid/domain';

export const epicIdSchema = z.string().regex(/^epc_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).refine((id) => z.uuid().safeParse(decodePublicId('epc', id)).success, 'Invalid epic UUID');
export const epicRefSchema = z.string().regex(/^[eE]-[1-9][0-9]*$/);
export const actorIdSchema = z.string().regex(/^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
