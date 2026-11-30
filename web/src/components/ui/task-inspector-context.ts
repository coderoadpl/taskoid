import { createContext, useContext, useEffect } from 'react';

export interface TaskInspectorValue {
  readonly openRef: string | null;
  open(ref: string, invoker?: HTMLElement | null): void;
  publishList(refs: readonly string[]): () => void;
}

export const TaskInspectorContext = createContext<TaskInspectorValue | null>(null);

export const useTaskInspector = () => useContext(TaskInspectorContext);

export const useInspectorList = (refs: readonly string[]) => {
  const host = useContext(TaskInspectorContext);
  const joined = refs.join(' ');
  useEffect(() => host?.publishList(joined === '' ? [] : joined.split(' ')), [host, joined]);
};
