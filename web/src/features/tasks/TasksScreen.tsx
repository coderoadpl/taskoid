import { useLocation, useNavigate } from '@tanstack/react-router';

import { TasksPage } from './TasksPage.js';

const NEW_TASK_HASH = 'new-task';

// The hash is cleared when the editor closes, so the next "Add task" link is a
// real navigation that opens the editor again.
export const TasksScreen = () => {
  const navigate = useNavigate();
  const addRequested = useLocation({ select: (location) => location.hash === NEW_TASK_HASH });
  return (
    <TasksPage
      addRequested={addRequested}
      onAddClose={() => {
        if (addRequested) void navigate({ to: '.', hash: '', replace: true });
      }}
    />
  );
};
