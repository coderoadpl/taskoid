import { describe, expect, it } from 'vitest';

import { hitTest } from './useBoardDrag.js';

const boxed = (element: HTMLElement, box: { left: number; top: number; width: number; height: number }) => {
  element.getBoundingClientRect = () => DOMRect.fromRect({ x: box.left, y: box.top, width: box.width, height: box.height });
  return element;
};

const sized = (element: HTMLElement, client: { width: number; height: number }) => {
  Object.defineProperty(element, 'clientWidth', { value: client.width });
  Object.defineProperty(element, 'clientHeight', { value: client.height });
  return element;
};

const board = () => {
  const root = document.createElement('div');
  const scroller = sized(boxed(document.createElement('div'), { left: 0, top: 0, width: 600, height: 400 }), { width: 600, height: 385 });
  scroller.dataset['boardScroller'] = '';
  for (const [index, key] of ['todo', 'doing'].entries()) {
    const column = boxed(document.createElement('section'), { left: index * 300, top: 0, width: 300, height: 400 });
    column.dataset['boardColumn'] = key;
    scroller.append(column);
  }
  root.append(scroller);
  return root;
};

describe('board drag hit test', () => {
  it('lands a release inside the scrollport on the column under the pointer', () => {
    expect(hitTest(board(), 450, 200, 'tsk_a', () => true)).toEqual({ key: 'doing', slot: 0 });
  });

  it('cancels a release over the native horizontal scrollbar strip under a legal column', () => {
    expect(hitTest(board(), 450, 392, 'tsk_a', () => true)).toBeNull();
  });

  it('treats the far edges of the scrollport as outside, so the first scrollbar pixel row and column cancel', () => {
    expect(hitTest(board(), 450, 384, 'tsk_a', () => true)).toEqual({ key: 'doing', slot: 0 });
    expect(hitTest(board(), 450, 385, 'tsk_a', () => true)).toBeNull();
    expect(hitTest(board(), 599, 200, 'tsk_a', () => true)).toEqual({ key: 'doing', slot: 0 });
    expect(hitTest(board(), 600, 200, 'tsk_a', () => true)).toBeNull();
  });
});
