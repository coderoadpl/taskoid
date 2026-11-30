import { useEffect, useMemo, useRef, type ReactNode } from 'react';

import { SHORTCUT_SCOPES, type ShortcutScope } from '@taskoid/domain';

import { ShortcutLayerContext, type ShortcutLayerValue, type ShortcutRegistration, type ShortcutRow } from '../../components/ui/shortcut-context.js';
import { send, shortcutsSelectors, subscribe, type KeyPress, type RowScope } from './index.web.js';

const IME_PROCESSING = 229;
const INSPECTOR_CLASS = 'task-inspector';
const ACTIVATES_ON_ENTER = 'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="switch"]';

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

// Modal layers trap focus, so focus tells which one is open; a closing dialog still in the DOM for its exit transition no longer holds it.
const otherLayerOpen = () => document.activeElement?.closest(`[role="dialog"]:not(.${INSPECTOR_CLASS}), [role="menu"]`) != null;

const pressOf = (event: KeyboardEvent): KeyPress => ({
  key: event.key,
  meta: event.metaKey,
  ctrl: event.ctrlKey,
  alt: event.altKey,
  shift: event.shiftKey,
  repeat: event.repeat,
  composing: event.isComposing || event.keyCode === IME_PROCESSING,
  typing: isTyping(event.target),
  at: Date.now(),
});

const scopeOf = (name: string | undefined) => SHORTCUT_SCOPES.find((scope) => scope === name);

interface PublishedRows {
  readonly key: number;
  readonly scope: RowScope;
  readonly rows: readonly ShortcutRow[];
}

/** The one window key listener of the app: it resolves keys against the shortcut table and runs the handler registered for the match. */
export const ShortcutLayer = ({ children }: { children: ReactNode }) => {
  const registrations = useRef<ShortcutRegistration[]>([]);
  const published = useRef<PublishedRows[]>([]);
  const keys = useRef(0);
  const announced = useRef('');

  const value = useMemo<ShortcutLayerValue>(() => {
    const announceRows = () => {
      const top = published.current.at(-1);
      const scope = top?.scope ?? 'list';
      const ids = top?.rows.map((row) => row.id) ?? [];
      const signature = `${scope}:${ids.join(' ')}`;
      if (signature === announced.current) return;
      announced.current = signature;
      send({ type: 'rowsChanged', scope, ids });
    };
    return {
      register: (registration) => {
        registrations.current = [...registrations.current, registration];
        return () => {
          registrations.current = registrations.current.filter((entry) => entry !== registration);
        };
      },
      dispatch: (id, targets) => [...registrations.current]
        .reverse()
        .sort((left, right) => right.priority - left.priority)
        .some((entry) => entry.ids.includes(id) && entry.run(id, targets)),
      publishRows: (scope, rows) => {
        keys.current += 1;
        const entry = { key: keys.current, scope: scope === 'board' ? 'board' : 'list', rows } satisfies PublishedRows;
        published.current = [...published.current, entry];
        announceRows();
        return () => {
          published.current = published.current.filter((candidate) => candidate !== entry);
          // A list re-publishing its rows unpublishes first; announcing that gap at once would drop the cursor it means to keep.
          queueMicrotask(announceRows);
        };
      },
      rows: () => published.current.at(-1)?.rows ?? [],
      subscribeRows: subscribe,
      rowMarks: (id) => {
        const { cursor, marked } = shortcutsSelectors.snapshot();
        return [cursor === id ? 'cursor' : '', marked.includes(id) ? 'marked' : ''].join(' ').trim();
      },
    };
  }, []);

  useEffect(() => {
    const scopes = (): ShortcutScope[] => {
      const active = new Set<ShortcutScope>(['global']);
      const top = published.current.at(-1);
      if (top !== undefined && top.rows.length > 0) active.add(top.scope);
      for (const registration of registrations.current) {
        const scope = scopeOf(registration.scope);
        if (scope !== undefined) active.add(scope);
      }
      return [...active];
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const press = pressOf(event);
      const covered = otherLayerOpen();
      if (event.key === 'Escape') {
        if (!covered && !press.typing && shortcutsSelectors.snapshot().marked.length > 0) {
          event.preventDefault();
          send({ type: 'marksCancelled' });
        }
        return;
      }
      if (covered && !(press.meta || press.ctrl)) return;
      if (event.key === 'Enter' && event.target instanceof Element && event.target.closest(ACTIVATES_ON_ENTER) !== null) return;
      send({ type: 'keyRequested', press, scopes: scopes() });
      const { matched, pending } = shortcutsSelectors.snapshot();
      if (matched !== null && (!covered || matched === 'palette')) {
        if (value.dispatch(matched)) event.preventDefault();
      } else if (pending !== null) {
        event.preventDefault();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const row = event.target instanceof Element ? event.target.closest('[data-shortcut-row]') : null;
      const id = row?.getAttribute('data-shortcut-row');
      if (id != null) send({ type: 'cursorSelected', id });
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      send({ type: 'layerClosed' });
    };
  }, [value]);

  return <ShortcutLayerContext value={value}>{children}</ShortcutLayerContext>;
};
