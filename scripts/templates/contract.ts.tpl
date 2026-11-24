import { z } from 'zod';
import { encodePublicId, __SINGULAR_CAMEL__Schema, type __SINGULAR_PASCAL__ } from '@taskoid/domain';

export const __SINGULAR_CAMEL__WireSchema = __SINGULAR_CAMEL__Schema.extend({
  id: z.string().regex(/^__PUBLIC_ID_PREFIX___[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
});
export const __SINGULAR_CAMEL__ToWire = (__SINGULAR_CAMEL__: __SINGULAR_PASCAL__) =>
  __SINGULAR_CAMEL__WireSchema.parse({ ...__SINGULAR_CAMEL__, id: encodePublicId('__PUBLIC_ID_PREFIX__', __SINGULAR_CAMEL__.id) });
