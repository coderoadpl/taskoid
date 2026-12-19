import type { FieldChange } from '@taskoid/domain';

export const REDACTED = '[sensitive]';

const masked = <V>(field: string, value: V): V | typeof REDACTED | never[] => {
  if (value === null || value === undefined) return value;
  if (field === 'externalRefs') return [];
  return field === 'description' || field === 'blockedReason' ? REDACTED : value;
};

export const redactTaskChange = (change: FieldChange): FieldChange =>
  ({ ...change, before: masked(change.field, change.before), after: masked(change.field, change.after) });

export const redactTaskFields = (task: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(task).map(([field, value]) => [field, masked(field, value)]));

const commentPayload = (field: string) => field === 'body' || field === 'text' || field === 'metadata';
const maskedComment = <V>(field: string, value: V): V | typeof REDACTED => value === null || value === undefined || !commentPayload(field) ? value : REDACTED;

export const redactCommentChange = (change: FieldChange): FieldChange =>
  ({ ...change, before: maskedComment(change.field, change.before), after: maskedComment(change.field, change.after) });
