import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';

import { TaskInspectorContext } from './task-inspector-context.js';

/** `targets` are task refs a caller picked itself (a task's own menu); without them the handler acts on the cursor, the marks or the open task. */
export type ShortcutHandler = (targets?: readonly string[]) => boolean;

export interface ShortcutRegistration {
  readonly ids: readonly string[];
  readonly run: (id: string, targets?: readonly string[]) => boolean;
  readonly scope?: string;
  readonly priority: number;
}

export interface ShortcutRow {
  readonly id: string;
  readonly ref: string;
}

export interface ShortcutLayerValue {
  register(registration: ShortcutRegistration): () => void;
  dispatch(id: string, targets?: readonly string[]): boolean;
  publishRows(scope: string, rows: readonly ShortcutRow[]): () => void;
  rows(): readonly ShortcutRow[];
  subscribeRows(listener: () => void): () => void;
  rowMarks(id: string): string;
}

export const ShortcutLayerContext = createContext<ShortcutLayerValue | null>(null);

export const useShortcutLayer = () => useContext(ShortcutLayerContext);

const HOST_PRIORITY = 1;

/** Handlers run latest-registered first within a priority; one that returns false lets the next one try. */
export const useShortcutHandlers = (handlers: Readonly<Record<string, ShortcutHandler>>, options: { scope?: string; priority?: number; enabled?: boolean } = {}) => {
  const layer = useContext(ShortcutLayerContext);
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  const ids = Object.keys(handlers).join(' ');
  const { scope, priority = HOST_PRIORITY, enabled = true } = options;
  useEffect(() => {
    if (layer === null || !enabled) return undefined;
    return layer.register({
      ids: ids.split(' '),
      run: (id, targets) => latest.current[id]?.(targets) ?? false,
      priority,
      ...(scope === undefined ? {} : { scope }),
    });
  }, [layer, ids, scope, priority, enabled]);
};

const NONE = () => '';
const NEVER = () => () => undefined;

export const useShortcutRow = (id: string | undefined) => {
  const layer = useContext(ShortcutLayerContext);
  const marks = useSyncExternalStore(layer?.subscribeRows ?? NEVER, () => (id === undefined || layer === null ? NONE() : layer.rowMarks(id)));
  return { cursor: marks.includes('cursor'), marked: marks.includes('marked') };
};

export const useTaskListRows = (scope: 'list' | 'board', rows: readonly ShortcutRow[]) => {
  const layer = useContext(ShortcutLayerContext);
  const inspector = useContext(TaskInspectorContext);
  const joined = rows.map((row) => `${row.id}=${row.ref}`).join(' ');
  useEffect(() => {
    const published = joined === '' ? [] : joined.split(' ').map((pair) => {
      const [id = '', ref = ''] = pair.split('=');
      return { id, ref };
    });
    const unpublishRows = layer?.publishRows(scope, published);
    const unpublishList = inspector?.publishList(published.map((row) => row.ref));
    return () => {
      unpublishRows?.();
      unpublishList?.();
    };
  }, [layer, inspector, scope, joined]);
};
