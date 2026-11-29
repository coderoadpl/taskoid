import { useParams } from '@tanstack/react-router';

import { EpicPage } from '../features/epics/EpicPage.js';

export const EpicRoute = () => {
  const epicRef = useParams({ strict: false, select: (params) => params.epicRef ?? '' });
  return <EpicPage key={epicRef} epicRef={epicRef} />;
};
