import { epicIdSchema, taskIdSchema } from '@taskoid/contract';

export const taskLink = (id: string) => `taskoid://task/${taskIdSchema.parse(id)}`;
export const epicLink = (id: string) => `taskoid://epic/${epicIdSchema.parse(id)}`;
