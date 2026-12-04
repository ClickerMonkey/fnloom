/**
 * The markup component's logic, kept apart from its drawing so it is tested without a browser: making a mark from a
 * press and a drag, finding the mark under a point, moving and resizing marks, the undo and redo history, and the
 * colors and widths offered. Points are fractions (0–1) of the picture, as core's `Markup` keeps them; anything measured
 * on screen (how near a press must be to pick a mark) is turned into fractions by the caller's picture size.
 */
import type { IconName } from '../icons.ts';
import { MARK_COLORS, MARK_MAX_POINTS, MARK_WIDTHS, markBounds, markWidth, type Markup, type MarkKind, type MarkPoint, type MarkupShape } from '@fnloom/core';

/** The tools the component offers: picking marks (`select`), and one per kind of mark. */
export type MarkTool = 'select' | MarkKind;

/** Each tool's words and icon, in the order the toolbar shows them. */
export const MARK_TOOLS: Readonly<Record<MarkTool, { readonly label: string; readonly icon: IconName; readonly hint: string }>> = {
  select: { label: 'Pick', icon: 'pointer', hint: 'Pick a mark to move, resize, note or delete it. Drag the picture to move around.' },
  pen: { label: 'Pen', icon: 'pen', hint: 'Draw freehand.' },
  arrow: { label: 'Arrow', icon: 'arrow-up-right', hint: 'Drag from where it starts to where it points.' },
  box: { label: 'Box', icon: 'square', hint: 'Drag a box around something.' },
  ellipse: { label: 'Circle', icon: 'circle', hint: 'Drag a circle around something.' },
  text: { label: 'Text', icon: 'type', hint: 'Tap where the words go, then type them.' },
  pin: { label: 'Pin', icon: 'pin', hint: 'Tap a spot, then say what it is about.' },
  area: { label: 'Paint area', icon: 'brush', hint: 'Paint over the part that may change.' },
  erase: { label: 'Erase area', icon: 'eraser', hint: 'Take back part of the painted area.' },
  crop: { label: 'Crop', icon: 'crop', hint: 'Drag the box to keep.' },
};

/** The colors offered for marks (the first is every drawn mark's own). */
export const MARK_PALETTE: readonly string[] = [MARK_COLORS.pen, '#f59e0b', '#16a34a', '#2563eb', '#9333ea', '#111827', '#ffffff'];

/** The widths offered, as multiples of a kind's own width. */
export const MARK_SIZES: readonly { readonly label: string; readonly scale: number }[] = [{ label: 'Thin', scale: 0.5 }, { label: 'Medium', scale: 1 }, { label: 'Thick', scale: 2.2 }];

/** Kinds drawn freehand, point by point. */
export const FREEHAND: ReadonlySet<MarkKind> = new Set(['pen', 'area', 'erase']);
/** Kinds drawn from one corner (or end) to the other. */
export const TWO_POINT: ReadonlySet<MarkKind> = new Set(['arrow', 'box', 'ellipse', 'crop']);
/** Kinds placed with one tap. */
export const ONE_POINT: ReadonlySet<MarkKind> = new Set(['text', 'pin']);
/** Kinds whose color the person picks (paint, erase and crop keep their own look). */
export const COLORED: ReadonlySet<MarkKind> = new Set(['pen', 'arrow', 'box', 'ellipse', 'text', 'pin']);

/** Points closer than this (as a fraction of the picture) are not added to a freehand mark. */
export const MIN_STEP = 0.002;
/** A two-point mark smaller than this on both sides was a tap, not a drag, and is not kept. */
export const MIN_DRAG = 0.006;

const clamp = (n: number): number => Math.min(1, Math.max(0, n));
const round = (n: number): number => Math.round(n * 10_000) / 10_000;

/** A point clamped to the picture and rounded to four places, as marks keep them. */
export function pointOf(x: number, y: number): MarkPoint {
  return [round(clamp(x)), round(clamp(y))];
}

/** A point on the picture from a pointer's place on screen and the picture's box on screen. */
export function pointIn(box: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): MarkPoint {
  return pointOf(box.width === 0 ? 0 : (clientX - box.left) / box.width, box.height === 0 ? 0 : (clientY - box.top) / box.height);
}

let counter = 0;
/** A short id for a new mark, unique within the markup. */
export function markId(shapes: readonly MarkupShape[]): string {
  const taken = new Set(shapes.map((s) => s.id));
  let id: string;
  do {
    counter += 1;
    id = `m${counter.toString(36)}`;
  } while (taken.has(id));
  return id;
}

/** The look a new mark gets from the toolbar: its color (only for kinds that take one) and its width scale. */
export interface MarkStyle {
  readonly color: string;
  readonly scale: number;
}

/** A new mark of `kind` at its first point, styled as the toolbar says. */
export function startMark(kind: MarkKind, at: MarkPoint, style: MarkStyle, shapes: readonly MarkupShape[]): MarkupShape {
  const points: MarkPoint[] = TWO_POINT.has(kind) ? [at, at] : [at];
  return {
    id: markId(shapes), kind, points,
    ...(COLORED.has(kind) && style.color !== MARK_COLORS[kind] ? { color: style.color } : {}),
    ...(style.scale === 1 || kind === 'crop' ? {} : { width: round(Math.min(0.5, MARK_WIDTHS[kind] * style.scale)) }),
    ...(kind === 'text' ? { text: '' } : {}),
  };
}

/** A mark grown by the pointer moving to `at`: a freehand mark gains a point (not too close to the last), a two-point mark moves its second. */
export function growMark(mark: MarkupShape, at: MarkPoint): MarkupShape {
  if (FREEHAND.has(mark.kind)) {
    const last = mark.points[mark.points.length - 1];
    if (last !== undefined && Math.hypot(at[0] - last[0], at[1] - last[1]) < MIN_STEP) { return mark; }
    if (mark.points.length >= MARK_MAX_POINTS) { return mark; }
    return { ...mark, points: [...mark.points, at] };
  }
  if (TWO_POINT.has(mark.kind)) { return { ...mark, points: [mark.points[0] ?? at, at] }; }
  return mark;
}

/** Whether a finished mark is worth keeping: a two-point mark must have been dragged, not tapped. */
export function keepsMark(mark: MarkupShape): boolean {
  if (!TWO_POINT.has(mark.kind)) { return true; }
  const [a, b] = mark.points;
  if (a === undefined || b === undefined) { return false; }
  return Math.abs(b[0] - a[0]) >= MIN_DRAG || Math.abs(b[1] - a[1]) >= MIN_DRAG;
}

/** The marks with a finished one added: a crop replaces any crop before it (a picture has one crop). */
export function addMark(shapes: readonly MarkupShape[], mark: MarkupShape): MarkupShape[] {
  return [...(mark.kind === 'crop' ? shapes.filter((s) => s.kind !== 'crop') : shapes), mark];
}

// ─── Picking ──────────────────────────────────────────────────────────────────

/** The item at `index`, which the caller knows is there (a mark's point counts follow its kind); a miss is a bug. */
function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) { throw new Error(`no item at ${String(index)}`); }
  return item;
}

/** Distance from point `p` to the segment `a`–`b`, in the units given. */
function toSegment(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * How far a point is from a mark, in the picture's pixels (`width`×`height`): from its line for strokes, arrows, boxes
 * and ellipses; 0 inside a pin's circle, a text label's box, and a crop box's edge band.
 */
export function distanceTo(mark: MarkupShape, at: MarkPoint, width: number, height: number): number {
  const px = (p: MarkPoint): [number, number] => [p[0] * width, p[1] * height];
  const p = px(at);
  const long = Math.max(width, height);
  const stroke = markWidth(mark) * long;
  const points = mark.points.map(px);
  switch (mark.kind) {
    case 'pen': case 'area': case 'erase': {
      if (points.length === 1) { return Math.max(0, Math.hypot(p[0] - nth(points, 0)[0], p[1] - nth(points, 0)[1]) - stroke / 2); }
      let best = Infinity;
      for (let i = 1; i < points.length; i += 1) { best = Math.min(best, toSegment(p, nth(points, i - 1), nth(points, i))); }
      return Math.max(0, best - stroke / 2);
    }
    case 'arrow': return Math.max(0, toSegment(p, nth(points, 0), nth(points, 1)) - stroke / 2);
    case 'box': case 'crop': {
      const [x0, y0] = nth(points, 0);
      const [x1, y1] = nth(points, 1);
      const corners: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      let best = Infinity;
      for (let i = 0; i < 4; i += 1) { best = Math.min(best, toSegment(p, nth(corners, i), nth(corners, (i + 1) % 4))); }
      return Math.max(0, best - stroke / 2);
    }
    case 'ellipse': {
      const [x0, y0] = nth(points, 0);
      const [x1, y1] = nth(points, 1);
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const rx = Math.max(1, Math.abs(x1 - x0) / 2);
      const ry = Math.max(1, Math.abs(y1 - y0) / 2);
      const k = Math.hypot((p[0] - cx) / rx, (p[1] - cy) / ry);
      return Math.max(0, Math.abs(k - 1) * Math.min(rx, ry) - stroke / 2);
    }
    case 'pin': {
      const radius = Math.max(8, MARK_WIDTHS.pin * long);
      return Math.max(0, Math.hypot(p[0] - nth(points, 0)[0], p[1] - nth(points, 0)[1]) - radius);
    }
    case 'text': {
      // the label's box: its point is the left of its baseline; letters are about 0.6 of the size wide
      const size = stroke;
      const [x, y] = nth(points, 0);
      const w = Math.max(size, (mark.text ?? '').length * size * 0.6);
      const dx = Math.max(x - p[0], 0, p[0] - (x + w));
      const dy = Math.max(y - size - p[1], 0, p[1] - (y + size * 0.25));
      return Math.hypot(dx, dy);
    }
  }
}

/** The topmost mark within `reach` pixels of a point (the last drawn wins), if any. */
export function markAt(shapes: readonly MarkupShape[], at: MarkPoint, width: number, height: number, reach: number): MarkupShape | undefined {
  for (let i = shapes.length - 1; i >= 0; i -= 1) {
    const shape = nth(shapes, i);
    if (distanceTo(shape, at, width, height) <= reach) { return shape; }
  }
  return undefined;
}

/** A mark moved by `dx`, `dy` (fractions), kept whole inside the picture. */
export function moveMark(mark: MarkupShape, dx: number, dy: number): MarkupShape {
  const [l, t, r, b] = markBounds(mark);
  const mx = Math.min(1 - r, Math.max(-l, dx));
  const my = Math.min(1 - b, Math.max(-t, dy));
  return { ...mark, points: mark.points.map((p) => pointOf(p[0] + mx, p[1] + my)) };
}

/** The handles a mark can be resized by: a two-point mark's two points. Other marks move only. */
export function handlesOf(mark: MarkupShape): MarkPoint[] {
  return TWO_POINT.has(mark.kind) ? [...mark.points] : [];
}

/** A two-point mark with one of its points (`handle`: 0 or 1) moved to `at`. */
export function resizeMark(mark: MarkupShape, handle: number, at: MarkPoint): MarkupShape {
  if (!TWO_POINT.has(mark.kind)) { return mark; }
  return { ...mark, points: mark.points.map((p, i) => (i === handle ? at : p)) };
}

/** The marks with one replaced (by id). */
export function replaceMark(shapes: readonly MarkupShape[], mark: MarkupShape): MarkupShape[] {
  return shapes.map((s) => (s.id === mark.id ? mark : s));
}

/** A mark with its note (or a text mark's words) set; an empty note is dropped. */
export function withText(mark: MarkupShape, field: 'note' | 'text', value: string): MarkupShape {
  const next: MarkupShape = { ...mark };
  if (field === 'text') { next.text = value; return next; }
  if (value.trim() === '') { delete next.note; } else { next.note = value; }
  return next;
}

/** A mark recolored, or set to a new width scale (only kinds that take a color are recolored). */
export function restyle(mark: MarkupShape, change: Partial<MarkStyle>): MarkupShape {
  const next: MarkupShape = { ...mark };
  if (change.color !== undefined && COLORED.has(mark.kind)) {
    if (change.color === MARK_COLORS[mark.kind]) { delete next.color; } else { next.color = change.color; }
  }
  if (change.scale !== undefined && mark.kind !== 'crop') {
    if (change.scale === 1) { delete next.width; } else { next.width = round(Math.min(0.5, MARK_WIDTHS[mark.kind] * change.scale)); }
  }
  return next;
}

/** The width scale a mark was drawn at, as the nearest offered size. */
export function scaleOf(mark: MarkupShape): number {
  const scale = mark.width === undefined ? 1 : mark.width / MARK_WIDTHS[mark.kind];
  return MARK_SIZES.reduce((best, size) => (Math.abs(size.scale - scale) < Math.abs(best - scale) ? size.scale : best), 1);
}

// ─── History ──────────────────────────────────────────────────────────────────

/** Undo and redo over the marks: each change pushes the marks before it; a new change after an undo drops the redo. */
export class MarkHistory {
  #past: (readonly MarkupShape[])[] = [];
  #future: (readonly MarkupShape[])[] = [];
  #now: readonly MarkupShape[];
  /** The most changes kept to undo. */
  readonly limit: number;

  constructor(start: readonly MarkupShape[], limit = 200) {
    this.#now = start;
    this.limit = limit;
  }

  get now(): readonly MarkupShape[] { return this.#now; }
  get canUndo(): boolean { return this.#past.length > 0; }
  get canRedo(): boolean { return this.#future.length > 0; }

  /** Record the marks after a change (nothing when they are the same marks). */
  push(next: readonly MarkupShape[]): void {
    if (next === this.#now) { return; }
    this.#past = [...this.#past, this.#now].slice(-this.limit);
    this.#future = [];
    this.#now = next;
  }

  /** Change the marks in place, as part of the last change (each letter typed into a note is not its own undo). */
  amend(next: readonly MarkupShape[]): void {
    this.#future = [];
    this.#now = next;
  }

  undo(): readonly MarkupShape[] {
    const last = this.#past[this.#past.length - 1];
    if (last === undefined) { return this.#now; }
    this.#future = [this.#now, ...this.#future];
    this.#past = this.#past.slice(0, -1);
    this.#now = last;
    return last;
  }

  redo(): readonly MarkupShape[] {
    const next = this.#future[0];
    if (next === undefined) { return this.#now; }
    this.#past = [...this.#past, this.#now];
    this.#future = this.#future.slice(1);
    this.#now = next;
    return next;
  }

  /** Start over from these marks (a new markup came in from outside). */
  reset(start: readonly MarkupShape[]): void {
    this.#past = [];
    this.#future = [];
    this.#now = start;
  }
}

/** The markup the component gives out: the incoming markup's id and name kept, the picture's size, the marks. */
export function markupOf(base: Pick<Markup, 'id' | 'name'> | undefined, width: number, height: number, shapes: readonly MarkupShape[]): Markup {
  return {
    ...(base?.id === undefined ? {} : { id: base.id }), ...(base?.name === undefined ? {} : { name: base.name }),
    width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)),
    // an empty text label says nothing: it is not kept
    shapes: shapes.filter((s) => s.kind !== 'text' || (s.text ?? '').trim() !== ''),
  };
}
