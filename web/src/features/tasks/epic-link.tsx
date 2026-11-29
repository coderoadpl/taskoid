import { createLink } from '@tanstack/react-router';

import { EpicChipLink } from '../../components/ui/EpicChip.js';
import type { EpicSummary } from './task-rows.js';

const EpicLink = createLink(EpicChipLink);

export const renderEpicLink = (epic: EpicSummary) => (
  <EpicLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }} epic={epic} />
);
