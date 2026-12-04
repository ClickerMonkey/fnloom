/**
 * Toasts never cover a control that waits for the person: an element marked `data-keep-clear` (an approval card, its
 * Approve and Deny buttons) is kept clear of the toaster. The toaster sits at the bottom of the screen; when anything
 * marked would be under it there, it moves to the top, and when both places would cover something it takes the one
 * covering less. Pure: `toasterPlace` takes the rectangles, `keepClearRects` reads them from the page.
 */

/** Where the toaster sits. */
export type ToasterPlace = 'bottom' | 'top';

/** The marker on an element toasts must not cover. */
export const KEEP_CLEAR = 'data-keep-clear';

/** A rectangle on the screen, in CSS pixels. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The area two boxes share (0 when they don't meet). */
export function overlap(a: Box, b: Box): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Where the toaster goes: the stack's box as it would sit at the bottom (`bottom`) and at the top (`top`) of the
 * screen, against the boxes to keep clear. The bottom unless something there would be covered; then the top, unless
 * that covers more.
 */
export function toasterPlace(bottom: Box, top: Box, keepClear: readonly Box[]): ToasterPlace {
  const covered = (box: Box): number => keepClear.reduce((sum, clear) => sum + overlap(box, clear), 0);
  const low = covered(bottom);
  if (low === 0) return 'bottom';
  return covered(top) < low ? 'top' : 'bottom';
}

/** The boxes of the visible elements marked to keep clear, inside `root`. */
export function keepClearRects(root: ParentNode = document): Box[] {
  return [...root.querySelectorAll<HTMLElement>(`[${KEEP_CLEAR}]`)]
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0);
}

/**
 * The stack's box moved to the bottom or the top edge of a viewport `height` high, `gap` pixels from it, keeping its
 * left and right (the toaster only moves up and down).
 */
export function boxAt(stack: Box, place: ToasterPlace, height: number, gap: number): Box {
  const tall = stack.bottom - stack.top;
  return place === 'bottom'
    ? { left: stack.left, right: stack.right, top: height - gap - tall, bottom: height - gap }
    : { left: stack.left, right: stack.right, top: gap, bottom: gap + tall };
}
