import { useLocation } from '@tanstack/react-router';

import { TasksPage } from '../features/tasks/TasksPage.js';

const NEW_TASK_HASH = 'new-task';

export const TasksRoute = () => {
  const hash = useLocation({ select: (location) => location.hash });
  return <TasksPage key={hash} addOpen={hash === NEW_TASK_HASH} />;
};
