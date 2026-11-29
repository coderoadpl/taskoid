import { createContext, useContext, useEffect } from 'react';

import type { QuickAddDefaults } from './quick-add-model.js';

export type QuickAddSurfaceKind = 'nearest' | 'sheet';

export interface QuickAddTarget {
  open: () => void;
  defaults: QuickAddDefaults;
  defaultDue: string | undefined;
}

export interface QuickAddHostValue {
  request: (kind?: QuickAddSurfaceKind) => void;
  register: (target: QuickAddTarget) => () => void;
}

export const QuickAddContext = createContext<QuickAddHostValue | null>(null);

export const useQuickAddRequest = () => {
  const host = useContext(QuickAddContext);
  return (kind: QuickAddSurfaceKind = 'nearest') => host?.request(kind);
};

export const useQuickAddInline = (target: QuickAddTarget) => {
  const host = useContext(QuickAddContext);
  useEffect(() => host?.register(target), [host, target]);
};
