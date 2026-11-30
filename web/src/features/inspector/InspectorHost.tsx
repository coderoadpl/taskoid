import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Dialog, Drawer, useMediaQuery } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useNavigate, useSearch } from '@tanstack/react-router';

import { useShortcutHandlers } from '../../components/ui/shortcut-context.js';
import { TaskInspectorContext, type TaskInspectorValue } from '../../components/ui/task-inspector-context.js';
import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { DOCKED_MIN_WIDTH, inspectorSelectors, neighbours, OVERLAY_MIN_WIDTH, send, subscribe, type InspectorMode } from './index.web.js';
import { inspectorSearchSchema } from './search.js';
import { TaskInspector, type InspectorNavigation } from './TaskInspector.js';

const PANEL_WIDTH = 560;
const INSPECTOR_CLASS = 'task-inspector';

const DockedDrawer = styled(Drawer)(({ theme }) => ({
  flexShrink: 0,
  transition: 'width 180ms ease',
  '& .MuiDrawer-paper': { width: PANEL_WIDTH, boxSizing: 'border-box', border: 'none', borderRadius: 0, boxShadow: tk(theme).shadow.panel },
}));

const OverlayDrawer = styled(Drawer)({
  '& .MuiDrawer-paper': { width: PANEL_WIDTH, maxWidth: '100vw', boxSizing: 'border-box', border: 'none', borderRadius: 0 },
});

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const IME_PROCESSING = 229;
const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === IME_PROCESSING;

const otherLayerOpen = () => document.querySelector(`[role="dialog"]:not(.${INSPECTOR_CLASS}), [role="menu"]`) !== null;

const useInspectorMode = (): InspectorMode => {
  const docked = useMediaQuery(`(min-width:${DOCKED_MIN_WIDTH}px)`, { noSsr: true });
  const overlay = useMediaQuery(`(min-width:${OVERLAY_MIN_WIDTH}px)`, { noSsr: true });
  return docked ? 'docked' : overlay ? 'overlay' : 'fullscreen';
};

interface InspectorHostProps {
  isOwner: boolean;
  canReadAudit: boolean;
  session: string;
  children: (aside: ReactNode) => ReactNode;
}

/**
 * Each layout mode is a different MUI container, so rendering the inspector inside it would remount the inspector
 * (and drop field drafts and saves in flight) whenever the width crosses a breakpoint. The inspector renders once
 * into a detached node instead, and whichever container is current adopts that node.
 */
const useAdoptedNode = () => {
  const [node] = useState(() => {
    const element = document.createElement('div');
    element.style.height = '100%';
    return element;
  });
  const focused = useRef<HTMLElement | null>(null);
  const adopt = useCallback((slot: HTMLDivElement | null) => {
    if (slot === null) return undefined;
    slot.appendChild(node);
    const previous = focused.current;
    focused.current = null;
    if (previous !== null && previous.isConnected && node.contains(previous)) previous.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && node.contains(active)) focused.current = active;
    };
  }, [node]);
  return { node, adopt };
};

const useBoundSession = (session: string) => {
  const bound = useSyncExternalStore(subscribe, inspectorSelectors.session);
  useLayoutEffect(() => {
    send({ type: 'sessionChanged', session });
  }, [session]);
  return bound === session;
};

export const InspectorHost = ({ isOwner, canReadAudit, session, children }: InspectorHostProps) => {
  const { f } = useI18n();
  const openRef = useSearch({ strict: false, select: (raw) => inspectorSearchSchema.parse(raw).task ?? null });
  const requestedTab = useSearch({ strict: false, select: (raw) => inspectorSearchSchema.parse(raw).tab ?? null });
  const navigate = useNavigate();
  const mode = useInspectorMode();
  const bound = useBoundSession(session);
  const { node, adopt } = useAdoptedNode();
  const invoker = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const lists = useRef(0);
  const [stack, setStack] = useState<readonly { id: number; refs: readonly string[] }[]>([]);
  const list = stack.at(-1)?.refs ?? [];

  const go = useCallback((task: string | undefined, replace: boolean) => {
    void navigate({ to: '.', search: (previous) => ({ ...previous, task, tab: undefined }), replace });
  }, [navigate]);
  const onTabApplied = useCallback(() => {
    void navigate({ to: '.', search: (previous) => ({ ...previous, tab: undefined }), replace: true });
  }, [navigate]);
  const open = useCallback((ref: string, from?: HTMLElement | null) => {
    invoker.current = from ?? null;
    go(ref, false);
  }, [go]);
  const publishList = useCallback((refs: readonly string[]) => {
    lists.current += 1;
    const entry = { id: lists.current, refs };
    setStack((current) => [...current, entry]);
    return () => setStack((current) => current.filter((candidate) => candidate.id !== entry.id));
  }, []);
  const value = useMemo<TaskInspectorValue>(() => ({ openRef, open, publishList }), [openRef, open, publishList]);

  const close = useCallback(() => go(undefined, false), [go]);
  const navigation: InspectorNavigation = {
    list,
    isOwner,
    canReadAudit,
    requestedTab,
    onTabApplied,
    onNavigate: (ref, how) => go(ref, how === 'replace'),
    onClose: close,
  };

  const step = openRef === null ? { previous: null, next: null } : neighbours(list, openRef);
  const isOpen = openRef !== null;
  const stepTo = (target: string | null) => {
    if (target === null) return false;
    go(target, true);
    return true;
  };
  useShortcutHandlers({ next: () => stepTo(step.next), previous: () => stepTo(step.previous) }, { scope: 'inspector', enabled: isOpen });
  const keys = useRef({ close, mode });
  useEffect(() => {
    keys.current = { close, mode };
  });
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isComposing(event) || otherLayerOpen()) return;
      if (keys.current.mode !== 'docked' || isTyping(event.target)) return;
      event.preventDefault();
      keys.current.close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && mode === 'docked' && invoker.current !== null && !panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, [isOpen, mode]);
  useEffect(() => {
    if (isOpen) return;
    const target = invoker.current;
    invoker.current = null;
    if (target !== null) requestAnimationFrame(() => {
      if (target.isConnected) target.focus();
    });
  }, [isOpen]);

  const content = openRef === null || !bound ? null : (
    <div
      ref={panel}
      role="presentation"
      tabIndex={-1}
      style={{ height: '100%', outline: 'none' }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || mode === 'docked') return;
        if (isComposing(event.nativeEvent)) {
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        close();
      }}
    >
      <TaskInspector taskRef={openRef} navigation={navigation} />
    </div>
  );
  const slot = isOpen ? <div ref={adopt} style={{ height: '100%' }} /> : null;
  const label = openRef === null ? undefined : f.inspectorTitle(openRef);

  const aside = mode === 'docked' ? (
    <DockedDrawer
      variant="persistent"
      anchor="right"
      open={isOpen}
      transitionDuration={180}
      slotProps={{ paper: { component: 'aside', 'aria-label': label, className: INSPECTOR_CLASS } }}
      sx={{ width: isOpen ? PANEL_WIDTH : 0 }}
    >
      {slot}
    </DockedDrawer>
  ) : mode === 'overlay' ? (
    <OverlayDrawer
      variant="temporary"
      anchor="right"
      open={isOpen}
      onClose={close}
      transitionDuration={180}
      ModalProps={{ disableRestoreFocus: true }}
      slotProps={{ paper: { role: 'dialog', 'aria-modal': true, 'aria-label': label, className: INSPECTOR_CLASS } }}
    >
      {slot}
    </OverlayDrawer>
  ) : (
    <Dialog
      fullScreen
      open={isOpen}
      onClose={close}
      disableRestoreFocus
      slotProps={{ paper: { 'aria-label': label, className: INSPECTOR_CLASS } }}
    >
      {slot}
    </Dialog>
  );

  return (
    <TaskInspectorContext value={value}>
      {children(aside)}
      {createPortal(content, node)}
    </TaskInspectorContext>
  );
};
