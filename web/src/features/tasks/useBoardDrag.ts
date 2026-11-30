import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';

import { keyboardStep, type KeyboardTarget } from './index.web.js';

export interface DragColumn {
  readonly key: string;
  readonly size: number;
  readonly legal: boolean;
}

export interface DragState {
  readonly taskId: string;
  readonly mode: 'pointer' | 'keyboard';
  readonly origin: KeyboardTarget;
  readonly target: KeyboardTarget;
  readonly height: number;
  readonly pointer: { readonly x: number; readonly y: number; readonly dx: number; readonly dy: number } | null;
}

interface DragOptions {
  readonly boardRef: RefObject<HTMLElement | null>;
  readonly columnsFor: (taskId: string) => readonly DragColumn[];
  readonly originOf: (taskId: string) => KeyboardTarget | null;
  readonly onDrop: (taskId: string, target: KeyboardTarget) => void;
  readonly onAnnounce: (event: { kind: 'lifted' | 'moved' | 'dropped' | 'cancelled'; mode: DragState['mode']; taskId: string; target: KeyboardTarget; restoreFocus: boolean }) => void;
}

const DRAG_THRESHOLD = 5;
const TOUCH_HOLD_MS = 250;
const EDGE = 56;
const INTERACTIVE = 'button, a, input, textarea, select, [role="checkbox"], [role="menuitem"]';
const KEYS: Partial<Record<string, 'up' | 'down' | 'left' | 'right'>> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

const scrollerOf = (board: HTMLElement) => board.querySelector<HTMLElement>('[data-board-scroller]') ?? board;

const insideScrollport = (scroller: HTMLElement, x: number, y: number) => {
  const box = scroller.getBoundingClientRect();
  const left = box.left + scroller.clientLeft;
  const top = box.top + scroller.clientTop;
  return x >= left && x <= left + scroller.clientWidth && y >= top && y <= top + scroller.clientHeight;
};

export const hitTest = (board: HTMLElement, x: number, y: number, taskId: string, legal: (key: string) => boolean): KeyboardTarget | null => {
  if (!insideScrollport(scrollerOf(board), x, y)) return null;
  for (const column of board.querySelectorAll<HTMLElement>('[data-board-column]')) {
    const rect = column.getBoundingClientRect();
    const key = column.dataset['boardColumn'];
    if (key === undefined || x < rect.left || x > rect.right || !legal(key)) continue;
    const cards = [...column.querySelectorAll<HTMLElement>('[data-task-card]')].filter((card) => card.dataset['taskCard'] !== taskId);
    const slot = cards.filter((card) => {
      const box = card.getBoundingClientRect();
      return box.top + box.height / 2 < y;
    }).length;
    return { key, slot };
  }
  return null;
};

const sameTarget = (a: KeyboardTarget, b: KeyboardTarget) => a.key === b.key && a.slot === b.slot;

export const useBoardDrag = ({ boardRef, columnsFor, originOf, onDrop, onAnnounce }: DragOptions) => {
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const options = useRef({ columnsFor, originOf, onDrop, onAnnounce });
  options.current = { columnsFor, originOf, onDrop, onAnnounce };
  const cleanup = useRef<(() => void) | null>(null);

  const update = (next: DragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  useEffect(() => () => cleanup.current?.(), []);

  const finish = (commit: boolean, restoreFocus = true) => {
    const current = dragRef.current;
    cleanup.current?.();
    cleanup.current = null;
    update(null);
    if (current === null) return;
    if (commit && !sameTarget(current.origin, current.target)) {
      options.current.onDrop(current.taskId, current.target);
      options.current.onAnnounce({ kind: 'dropped', mode: current.mode, taskId: current.taskId, target: current.target, restoreFocus });
    } else {
      options.current.onAnnounce({ kind: 'cancelled', mode: current.mode, taskId: current.taskId, target: current.origin, restoreFocus });
    }
  };

  const onPointerDown = (taskId: string) => (event: PointerEvent<HTMLElement>) => {
    if (dragRef.current !== null || event.button !== 0 || !(event.target instanceof Element) || event.target.closest(INTERACTIVE) !== null) return;
    const origin = options.current.originOf(taskId);
    const board = boardRef.current;
    if (origin === null || board === null) return;
    const card = event.currentTarget.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    const touch = event.pointerType === 'touch';
    let lifted = false;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    const legal = (key: string) => options.current.columnsFor(taskId).some((column) => column.key === key && column.legal);
    const lift = (x: number, y: number) => {
      lifted = true;
      update({ taskId, mode: 'pointer', origin, target: origin, height: card.height, pointer: { x, y, dx: start.x - card.left, dy: start.y - card.top } });
    };
    const move = (moveEvent: globalThis.PointerEvent) => {
      if (!lifted) {
        const distance = Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y);
        if (touch && distance > DRAG_THRESHOLD) finish(false);
        else if (!touch && distance > DRAG_THRESHOLD) lift(moveEvent.clientX, moveEvent.clientY);
        if (!lifted) return;
      }
      const current = dragRef.current;
      if (current === null || current.pointer === null) return;
      const scroller = scrollerOf(board);
      const bounds = scroller.getBoundingClientRect();
      if (moveEvent.clientX > bounds.right - EDGE) scroller.scrollLeft += 16;
      else if (moveEvent.clientX < bounds.left + EDGE) scroller.scrollLeft -= 16;
      const target = hitTest(board, moveEvent.clientX, moveEvent.clientY, taskId, legal) ?? current.origin;
      update({ ...current, target, pointer: { ...current.pointer, x: moveEvent.clientX, y: moveEvent.clientY } });
    };
    const up = (upEvent: globalThis.PointerEvent) => {
      const current = dragRef.current;
      if (lifted && current !== null) update({ ...current, target: hitTest(board, upEvent.clientX, upEvent.clientY, taskId, legal) ?? current.origin });
      finish(lifted);
    };
    const cancel = () => finish(false);
    const key = (keyEvent: globalThis.KeyboardEvent) => {
      if (keyEvent.key === 'Escape') finish(false);
    };
    const blockScroll = (touchEvent: TouchEvent) => {
      if (lifted) touchEvent.preventDefault();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    window.addEventListener('touchmove', blockScroll, { passive: false });
    if (touch) holdTimer = setTimeout(() => lift(start.x, start.y), TOUCH_HOLD_MS);
    cleanup.current = () => {
      clearTimeout(holdTimer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      window.removeEventListener('touchmove', blockScroll);
    };
  };

  const onKeyDown = (taskId: string) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    const current = dragRef.current;
    if (current === null) {
      if (event.key !== ' ') return;
      const origin = options.current.originOf(taskId);
      if (origin === null) return;
      event.preventDefault();
      const away = (outside: Event) => {
        if (!(outside.target instanceof Element) || outside.target.closest('[data-task-card]')?.getAttribute('data-task-card') !== taskId) finish(false, false);
      };
      window.addEventListener('pointerdown', away, true);
      window.addEventListener('focusin', away);
      cleanup.current = () => {
        window.removeEventListener('pointerdown', away, true);
        window.removeEventListener('focusin', away);
      };
      update({ taskId, mode: 'keyboard', origin, target: origin, height: event.currentTarget.getBoundingClientRect().height, pointer: null });
      options.current.onAnnounce({ kind: 'lifted', mode: 'keyboard', taskId, target: origin, restoreFocus: true });
      return;
    }
    if (current.mode !== 'keyboard' || current.taskId !== taskId) return;
    const direction = KEYS[event.key];
    if (direction !== undefined) {
      event.preventDefault();
      const target = keyboardStep(options.current.columnsFor(taskId), current.target, direction);
      if (sameTarget(target, current.target)) return;
      update({ ...current, target });
      options.current.onAnnounce({ kind: 'moved', mode: 'keyboard', taskId, target, restoreFocus: true });
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      finish(false, event.key === 'Escape');
    }
  };

  return { drag, onPointerDown, onKeyDown };
};
