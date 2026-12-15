import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, IconButton, MenuItem, Snackbar } from '@mui/material';
import { useNavigate } from '@tanstack/react-router';
import { Command, Keyboard, Search, X } from 'lucide-react';

import { shortcutById, type ShortcutId } from '@taskoid/domain';

import { Kbd } from '../../components/ui/Kbd.js';
import { useShortcutHandlers, useShortcutLayer, type ShortcutHandler } from '../../components/ui/shortcut-context.js';
import { useTaskInspector } from '../../components/ui/task-inspector-context.js';
import { useI18n } from '../../i18n/locale.js';
import { CheatSheet } from './CheatSheet.js';
import { CommandPalette } from './CommandPalette.js';
import { send, shortcutsSelectors, subscribe, type Layer, type PickerField } from './index.web.js';
import { usePaletteItems, type Destination } from './palette-items.js';
import { useTaskCommands, type FollowedTask } from './use-task-commands.js';

const BUILT_IN_PRIORITY = 0;
const UNDO_WINDOW_MS = 10_000;
const INSPECTOR = '.task-inspector';
const ROW = '[data-shortcut-row]';
const FOCUS_REGIONS = ['[data-focus-region="sidebar"]', '[data-focus-region="main"]', INSPECTOR] as const;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const rowElement = (id: string) => document.querySelector<HTMLElement>(`[data-shortcut-row="${CSS.escape(id)}"]`);

const focusRow = (id: string | null) => {
  const row = id === null ? null : rowElement(id);
  const target = row?.querySelector<HTMLElement>('[data-row-open]') ?? row;
  if (target == null) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest' });
};

const layerKey = (layer: Layer) => (layer.kind === 'picker' ? `picker:${layer.field}:${layer.targets.join(',')}` : layer.kind);

const isShown = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';

const cycleFocus = (cursor: string | null) => {
  const regions = FOCUS_REGIONS.flatMap((selector) => [...document.querySelectorAll<HTMLElement>(selector)].filter(isShown).slice(0, 1));
  const at = regions.findIndex((region) => region.contains(document.activeElement));
  const region = regions[(at + 1) % regions.length];
  if (region === undefined) return false;
  const row = cursor === null ? null : rowElement(cursor);
  if (row !== null && region.contains(row)) focusRow(cursor);
  else (region.querySelector<HTMLElement>('[aria-current="page"]') ?? region.querySelector<HTMLElement>(FOCUSABLE) ?? region).focus();
  return true;
};

const usePaletteTargets = () => {
  const layer = useShortcutLayer();
  const openRef = useTaskInspector()?.openRef ?? null;
  return (given?: readonly string[]): readonly string[] => {
    if (given !== undefined) return given;
    const marked = shortcutsSelectors.targets().flatMap((id) => layer?.rows().find((row) => row.id === id)?.ref ?? []);
    const inInspector = document.activeElement?.closest(INSPECTOR) != null;
    if (openRef !== null && (inInspector || marked.length === 0)) return [openRef];
    return marked;
  };
};

interface ShortcutActionsProps {
  readonly canSeeMembers: boolean;
  readonly onSignOut: () => void;
}

export const ShortcutActions = ({ canSeeMembers, onSignOut }: ShortcutActionsProps) => {
  const { t } = useI18n();
  const layer = useShortcutLayer();
  const inspector = useTaskInspector();
  const navigateTo = useNavigate();
  const commands = useTaskCommands();
  const state = useSyncExternalStore(subscribe, shortcutsSelectors.snapshot);
  const [shown, setShown] = useState(state.layer);
  if (state.layer.kind !== 'none' && state.layer !== shown) setShown(state.layer);

  const targets = usePaletteTargets();
  const openRef = inspector?.openRef ?? null;
  const latestOpenRef = useRef(openRef);
  useEffect(() => {
    latestOpenRef.current = openRef;
    if (openRef === null || layer === null) return;
    const row = layer.rows().find((candidate) => candidate.ref === openRef);
    if (row === undefined) return;
    send({ type: 'cursorSelected', id: row.id });
    if (document.activeElement?.closest(ROW) != null) focusRow(row.id);
  }, [openRef, layer]);

  const navigate = (destination: Destination) => {
    if (destination.to === '/app/tasks') void navigateTo({ to: '/app/tasks', search: destination.search });
    else void navigateTo({ to: destination.to });
  };
  const refOf = (id: string) => layer?.rows().find((row) => row.id === id)?.ref;
  const removeTasks = (refs: readonly string[]) => {
    if (openRef !== null && refs.includes(openRef)) void navigateTo({ to: '.', search: (previous) => ({ ...previous, task: undefined, tab: undefined }) });
    send({ type: 'marksCancelled' });
    void commands.remove(refs);
  };
  const followed: FollowedTask = {
    current: () => latestOpenRef.current,
    moved: (next) => void navigateTo({ to: '.', search: (previous) => ({ ...previous, task: next }), replace: true }),
  };
  const onTargets = (act: (refs: readonly string[]) => void): ShortcutHandler => (given) => {
    const refs = targets(given);
    if (refs.length === 0) return false;
    act(refs);
    return true;
  };
  const picker = (field: PickerField): ShortcutHandler => onTargets((refs) => send({ type: 'pickerOpened', field, targets: refs }));
  const step = (direction: 1 | -1): ShortcutHandler => () => {
    if (layer === null || layer.rows().length === 0) return false;
    send({ type: 'cursorMoved', step: direction });
    focusRow(shortcutsSelectors.snapshot().cursor);
    return true;
  };
  const go = (destination: Destination): ShortcutHandler => () => {
    navigate(destination);
    return true;
  };

  useShortcutHandlers({
    palette: () => {
      send({ type: 'paletteOpened', mode: 'everything', targets: targets() });
      return true;
    },
    search: () => {
      send({ type: 'paletteOpened', mode: 'tasks', targets: targets() });
      return true;
    },
    cycleFocus: () => cycleFocus(shortcutsSelectors.snapshot().cursor),
    cheatSheet: () => {
      send({ type: 'cheatSheetOpened' });
      return true;
    },
    goInbox: go({ to: '/app/inbox' }),
    goToday: go({ to: '/app/today' }),
    goUpcoming: go({ to: '/app/upcoming' }),
    goBoard: go({ to: '/app/tasks', search: { view: 'board' } }),
    next: step(1),
    previous: step(-1),
    select: () => {
      if (shortcutsSelectors.snapshot().cursor === null) return false;
      send({ type: 'rowMarkRequested' });
      return true;
    },
    open: () => {
      const { cursor } = shortcutsSelectors.snapshot();
      const ref = cursor === null ? undefined : refOf(cursor);
      if (ref === undefined || cursor === null || inspector === null) return false;
      inspector.open(ref, rowElement(cursor)?.querySelector<HTMLElement>('[data-row-open]') ?? rowElement(cursor));
      return true;
    },
    complete: onTargets((refs) => void commands.toggleComplete(refs)),
    delete: onTargets(removeTasks),
    status: picker('status'),
    priority: picker('priority'),
    due: picker('due'),
    labels: picker('labels'),
    assignee: picker('assignee'),
    move: picker('move'),
  }, { priority: BUILT_IN_PRIORITY });

  const palette = usePaletteItems({
    layer: shown,
    active: state.layer.kind === 'palette' || state.layer.kind === 'picker',
    canSeeMembers,
    commands,
    navigate,
    openTask: (ref) => inspector?.open(ref, null),
    openPicker: (field, refs) => send({ type: 'pickerOpened', field, targets: refs }),
    remove: removeTasks,
    followed,
    run: (id: ShortcutId) => {
      layer?.dispatch(id);
    },
    onSignOut,
  });

  const close = () => send({ type: 'layerClosed' });
  const toast = commands.toast;

  return (
    <>
      <CommandPalette
        key={layerKey(shown)}
        open={state.layer.kind === 'palette' || state.layer.kind === 'picker'}
        label={palette.label}
        placeholder={palette.placeholder}
        items={palette.items}
        status={palette.status}
        scope={palette.scope}
        {...(shown.kind === 'palette' ? { onCycleScope: (direction: 1 | -1) => send({ type: 'paletteScopeChanged', step: direction }) } : {})}
        onClose={close}
      />
      <CheatSheet open={state.layer.kind === 'cheatSheet'} onClose={close} />
      <Snackbar
        key={toast?.id}
        open={toast !== null}
        autoHideDuration={UNDO_WINDOW_MS}
        onClose={(_event, reason) => {
          if (reason !== 'clickaway') commands.dismiss();
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
        message={toast?.message}
        slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
        action={
          <>
            {toast?.undo == null ? null : (
              <Button size="small" onClick={() => commands.undo(toast)}>{t('undoAction')}</Button>
            )}
            <IconButton size="small" aria-label={t('dismiss')} onClick={commands.dismiss}>
              <X size={16} strokeWidth={1.8} aria-hidden />
            </IconButton>
          </>
        }
      />
    </>
  );
};

const kbdOf = (id: ShortcutId) => shortcutById(id)?.keys[0] ?? [];

export const SearchAction = () => {
  const { t } = useI18n();
  const targets = usePaletteTargets();
  return (
    <Button
      aria-label={t('search')}
      startIcon={<Search size={16} aria-hidden />}
      onClick={() => send({ type: 'paletteOpened', mode: 'everything', targets: targets() })}
    >
      {t('search')}<Kbd keys={kbdOf('palette')} />
    </Button>
  );
};

export const ShortcutMenuItems = ({ onPick }: { onPick: () => void }) => {
  const { t } = useI18n();
  const targets = usePaletteTargets();
  const open = (layer: 'palette' | 'cheatSheet') => {
    onPick();
    send(layer === 'palette' ? { type: 'paletteOpened', mode: 'everything', targets: targets() } : { type: 'cheatSheetOpened' });
  };
  return (
    <>
      <MenuItem onClick={() => open('palette')}>
        <Command size={16} strokeWidth={1.6} aria-hidden />
        {t('commandPalette')}
        <Kbd keys={kbdOf('palette')} />
      </MenuItem>
      <MenuItem onClick={() => open('cheatSheet')}>
        <Keyboard size={16} strokeWidth={1.6} aria-hidden />
        {t('shortcutCheatSheet')}
        <Kbd keys={kbdOf('cheatSheet')} />
      </MenuItem>
    </>
  );
};
