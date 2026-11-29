import { useParams } from '@tanstack/react-router';

import { EpicPage, type EpicTaskAdd } from '../features/epics/EpicPage.js';
import { QuickAdd } from '../features/tasks/QuickAdd.js';

const renderAdd = ({ projectId, epicId, label }: EpicTaskAdd) => <QuickAdd defaults={{ projectId, epicId }} label={label} />;

export const EpicRoute = () => {
  const epicRef = useParams({ strict: false, select: (params) => params.epicRef ?? '' });
  return <EpicPage key={epicRef} epicRef={epicRef} renderAdd={renderAdd} />;
};
