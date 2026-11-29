import { appError, err, isClosedEpicState, ok, validation, type AppError, type Result } from '@taskoid/domain';
import type { CatalogSnapshot } from '../project-catalog.js';

export const subtaskEpicError = () => validation('epicId is writable on root tasks only; a subtask carries the epic of its root', {
  formErrors: [], fieldErrors: { epicId: ['epicId is writable on root tasks only'] }, unknownFields: [],
});
export const checkEpicLink = (snapshot: Pick<CatalogSnapshot, 'epicStates'>, epicId: string): Result<true, AppError> => {
  const epic = snapshot.epicStates.find((e) => e.id === epicId && e.deletedAt === null);
  if (!epic) return err(appError('not_found', 'Epic not found'));
  return isClosedEpicState(epic.state) ? err(appError('conflict', 'The epic is closed; reopen it before linking tasks', { reason: 'epic_closed' })) : ok(true);
};
