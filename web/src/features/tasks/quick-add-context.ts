import { createContext, useContext, useEffect, useMemo } from 'react';

import type { Message } from '../../lib/copy.js';
import type { QuickAddDefaults } from './quick-add-model.js';

export type QuickAddSurfaceKind = 'nearest' | 'sheet';

export interface QuickAddPage {
  defaults: QuickAddDefaults;
  defaultDue: string | undefined;
  notice: Message | undefined;
}

export interface QuickAddHostValue {
  request: (kind?: QuickAddSurfaceKind) => void;
  registerPage: (page: QuickAddPage) => () => void;
  registerInline: (open: () => void) => () => void;
}

export const QuickAddContext = createContext<QuickAddHostValue | null>(null);

export const useQuickAddRequest = () => {
  const host = useContext(QuickAddContext);
  return (kind: QuickAddSurfaceKind = 'nearest') => host?.request(kind);
};

export const useQuickAddPage = ({ projectId, sectionId, epicId }: QuickAddDefaults, defaultDue: string | undefined, notice?: Message) => {
  const host = useContext(QuickAddContext);
  const page = useMemo(() => ({ defaults: { projectId, sectionId, epicId }, defaultDue, notice }), [projectId, sectionId, epicId, defaultDue, notice]);
  useEffect(() => host?.registerPage(page), [host, page]);
};

export const useQuickAddInline = (open: () => void) => {
  const host = useContext(QuickAddContext);
  useEffect(() => host?.registerInline(open), [host, open]);
};
