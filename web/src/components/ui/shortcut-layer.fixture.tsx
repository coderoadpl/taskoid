import { useEffect, useMemo, useRef, type ReactNode } from 'react';

import { ShortcutLayerContext, type ShortcutLayerValue, type ShortcutRegistration } from './shortcut-context.js';

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const DEFAULT_KEYS: Readonly<Record<string, string>> = { q: 'quickAdd', j: 'next', k: 'previous' };

/** A stand-in for the keyboard layer in component tests: plain keys map straight to handler ids, with no sequences or scopes. */
export const ShortcutLayerFixture = ({ keys = DEFAULT_KEYS, children }: { keys?: Readonly<Record<string, string>>; children: ReactNode }) => {
  const registrations = useRef<ShortcutRegistration[]>([]);
  const value = useMemo<ShortcutLayerValue>(() => {
    const dispatch = (id: string, targets?: readonly string[]) => [...registrations.current]
      .reverse()
      .sort((left, right) => right.priority - left.priority)
      .some((entry) => entry.ids.includes(id) && entry.run(id, targets));
    return {
      register: (registration) => {
        registrations.current = [...registrations.current, registration];
        return () => {
          registrations.current = registrations.current.filter((entry) => entry !== registration);
        };
      },
      dispatch,
      publishRows: () => () => undefined,
      rows: () => [],
      subscribeRows: () => () => undefined,
      rowMarks: () => '',
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const id = keys[event.key];
      if (id === undefined || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.repeat || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"]:not(.task-inspector), [role="menu"]') !== null) return;
      if (value.dispatch(id)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [keys, value]);

  return <ShortcutLayerContext value={value}>{children}</ShortcutLayerContext>;
};
