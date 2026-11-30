import { useParams } from '@tanstack/react-router';
import { CommentsPage } from '../features/comments/CommentsPage.js';

export const CommentsRoute = () => {
  const { taskRef } = useParams({ from: '/app/tasks/$taskRef/comments' });
  return <CommentsPage key={taskRef} taskId={taskRef} />;
};
