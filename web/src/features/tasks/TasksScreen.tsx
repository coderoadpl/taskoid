import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';

import { tasksSearchSchema } from './tasks-search.js';
import { TasksPage } from './TasksPage.js';

const NEW_TASK_HASH = 'new-task';

// The hash is cleared when the editor closes, so the next "Add task" link is a
// real navigation that opens the editor again.
export const TasksScreen = () => {
  const navigate = useNavigate();
  const addRequested = useLocation({ select: (location) => location.hash === NEW_TASK_HASH });
  const projectId = useSearch({ strict: false, select: (search) => tasksSearchSchema.parse(search).project });
  return (
    <TasksPage
      key={projectId ?? 'all'}
      projectId={projectId}
      addRequested={addRequested}
      onAddClose={() => {
        if (addRequested) void navigate({ to: '.', search: { project: projectId }, hash: '', replace: true });
      }}
    />
  );
};
