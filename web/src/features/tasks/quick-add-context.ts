import { createContext, useContext, useEffect } from 'react';

export type QuickAddSurfaceKind = 'nearest' | 'sheet';

export interface QuickAddHostValue {
  request: (kind?: QuickAddSurfaceKind) => void;
  register: (open: () => void) => () => void;
}

export const QuickAddContext = createContext<QuickAddHostValue | null>(null);

export const useQuickAddRequest = () => {
  const host = useContext(QuickAddContext);
  return (kind: QuickAddSurfaceKind = 'nearest') => host?.request(kind);
};

/** The most recently mounted inline editor answers `q` and the sidebar entry; without one the host opens its own surface. */
export const useQuickAddInline = (open: () => void) => {
  const host = useContext(QuickAddContext);
  useEffect(() => host?.register(open), [host, open]);
};
