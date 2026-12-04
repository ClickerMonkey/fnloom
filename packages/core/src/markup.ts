/**
 * Marks on a picture (`hub/Markup`): what a person or a model draws on an image to show what they mean, and what an
 * image edit reads as its input ("change only here, like this"). One format for the app's markup component, the images
 * system's records and fns, and the `<markup>` block a chat message carries under an attached picture.
 *
 * Every point is a fraction (0–1) of the picture's width and height, so marks stay right when the picture is drawn at
 * any size, upscaled or shown as a thumbnail. A stroke's width is a fraction of the picture's longer side, so a
 * painted area makes the same mask at any resolution.
 *
 * Kinds:
 * - `pen`: a freehand stroke (its points in order).
 * - `arrow`: from the first point to the second ("move this there").
 * - `box`, `ellipse`: the rectangle or the ellipse inside two opposite corners.
 * - `text`: a label on the picture at its point.
 * - `pin`: a numbered spot; its `note` is what a model reads.
 * - `area`, `erase`: the "change only here" area, freehand strokes with a width; erase takes back marking drawn before
 *   it. This is what becomes an edit's mask.
 * - `crop`: the box to cut the picture to (two opposite corners); it is never drawn into the picture.
 *
 * The helpers here are pure: `markupSvg` draws marks as SVG (the app draws it over the picture, the images system
 * rasterizes it into a marked copy), `maskSvg` the edit mask, `markupNotes` the numbered notes a model reads.
 */
import { z } from 'zod';

/** The kinds of mark, in the order the markup component offers them. */
export const MARK_KINDS = ['pen', 'arrow', 'box', 'ellipse', 'text', 'pin', 'area', 'erase', 'crop'] as const;
export const MarkKind = z.enum(MARK_KINDS);
export type MarkKind = z.infer<typeof MarkKind>;

/** A point as fractions of the picture's width and height, from its top left. */
export const MarkPoint = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
export type MarkPoint = z.infer<typeof MarkPoint>;

/** How many points a mark has at least and at most, by kind. */
export const MARK_POINTS: Readonly<Record<MarkKind, { readonly min: number; readonly max?: number }>> = {
  pen: { min: 1 }, area: { min: 1 }, erase: { min: 1 },
  arrow: { min: 2, max: 2 }, box: { min: 2, max: 2 }, ellipse: { min: 2, max: 2 }, crop: { min: 2, max: 2 },
  text: { min: 1, max: 1 }, pin: { min: 1, max: 1 },
};

/** The longest note or label a mark keeps. */
export const MARK_TEXT_MAX = 2000;
/** The most marks one markup holds. */
export const MARKUP_MAX_SHAPES = 500;
/** The most points one mark holds (a long freehand stroke is thinned by the component before it gets here). */
export const MARK_MAX_POINTS = 4000;

/** One mark. */
export const MarkupShape = z.object({
  /** Stable within its markup (the component makes them; a model may use any short word). */
  id: z.string().min(1).max(64),
  kind: MarkKind,
  /** Its points as fractions of the picture (see `MARK_POINTS` for how many each kind takes). */
  points: z.array(MarkPoint).min(1).max(MARK_MAX_POINTS),
  /** A CSS colour (`#e11d48`); the kind's default when absent. */
  color: z.string().max(40).optional(),
  /** A stroke's width as a fraction of the picture's longer side; the kind's default when absent. */
  width: z.number().gt(0).max(0.5).optional(),
  /** A `text` mark's words. */
  text: z.string().max(MARK_TEXT_MAX).optional(),
  /** What the mark means, for a person or a model ("make this a window"). */
  note: z.string().max(MARK_TEXT_MAX).optional(),
  /** Its number in the notes (pins and noted marks are numbered in order when absent). */
  n: z.number().int().min(1).max(999).optional(),
}).superRefine((shape, ctx) => {
  const { min, max } = MARK_POINTS[shape.kind];
  if (shape.points.length < min || (max !== undefined && shape.points.length > max)) {
    ctx.addIssue({ code: 'custom', path: ['points'], message: `A ${shape.kind} mark takes ${max === min ? `${min}` : max === undefined ? `at least ${min}` : `${min} to ${max}`} point${min === 1 && max === 1 ? '' : 's'}.` });
  }
});
export type MarkupShape = z.infer<typeof MarkupShape>;

/**
 * Marks on one picture: the picture's size in pixels when they were drawn (for reference: points are fractions, so the
 * marks fit any size), and the marks in the order they were drawn. `id` and `name` are set when it is saved as a
 * layer on an image (the images system), so a chat message or an edit can name it.
 */
export const Markup = z.object({
  id: z.string().min(1).max(64).optional(),
  name: z.string().min(1).max(120).optional(),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  shapes: z.array(MarkupShape).max(MARKUP_MAX_SHAPES),
});
export type Markup = z.infer<typeof Markup>;

// ─── Defaults ─────────────────────────────────────────────────────────────────

/** Each kind's colour when a mark has none. */
export const MARK_COLORS: Readonly<Record<MarkKind, string>> = {
  pen: '#e11d48', arrow: '#e11d48', box: '#e11d48', ellipse: '#e11d48', text: '#e11d48', pin: '#e11d48', area: '#2563eb', erase: '#ffffff', crop: '#f59e0b',
};
/** Each kind's stroke width (a fraction of the longer side) when a mark has none. */
export const MARK_WIDTHS: Readonly<Record<MarkKind, number>> = {
  pen: 0.006, arrow: 0.006, box: 0.006, ellipse: 0.006, text: 0.03, pin: 0.018, area: 0.06, erase: 0.06, crop: 0.004,
};

/** A mark's colour. */
export function markColor(shape: Pick<MarkupShape, 'kind' | 'color'>): string {
  return shape.color ?? MARK_COLORS[shape.kind];
}
/** A mark's width as a fraction of the longer side. */
export function markWidth(shape: Pick<MarkupShape, 'kind' | 'width'>): number {
  return shape.width ?? MARK_WIDTHS[shape.kind];
}

// ─── Numbering and notes ──────────────────────────────────────────────────────

/** Whether a mark is numbered in the notes: every pin, and every other drawn mark with a note. */
export function isNumbered(shape: MarkupShape): boolean {
  if (shape.kind === 'crop' || shape.kind === 'erase') return false;
  return shape.kind === 'pin' || (shape.note !== undefined && shape.note.trim() !== '');
}

/** The marks with their numbers filled in: a mark's own `n`, else the next free number, in drawing order. */
export function numberShapes(shapes: readonly MarkupShape[]): MarkupShape[] {
  const used = new Set(shapes.filter((s) => isNumbered(s) && s.n !== undefined).map((s) => s.n));
  let next = 1;
  return shapes.map((shape) => {
    if (!isNumbered(shape) || shape.n !== undefined) return shape;
    while (used.has(next)) next += 1;
    used.add(next);
    return { ...shape, n: next };
  });
}

/** The box around a mark's points, as fractions: `[left, top, right, bottom]`. */
export function markBounds(shape: Pick<MarkupShape, 'points'>): [number, number, number, number] {
  const xs = shape.points.map((p) => p[0]);
  const ys = shape.points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Where on the picture a fraction point is, in words ("top left", "middle", "bottom"). */
export function placeWords(x: number, y: number): string {
  const col = x < 1 / 3 ? 'left' : x > 2 / 3 ? 'right' : '';
  const row = y < 1 / 3 ? 'top' : y > 2 / 3 ? 'bottom' : '';
  if (row === '' && col === '') return 'middle';
  return [row, col].filter((w) => w !== '').join(' ');
}

/** The `index`th point of a mark; the schema guarantees at least one, and each kind its own count, so a miss is a bug. */
export function markPoint(shape: Pick<MarkupShape, 'points'>, index: number): MarkPoint {
  const point = shape.points[index];
  if (point === undefined) throw new Error(`mark has no point ${index}`);
  return point;
}

/** What a mark is, in words, for the notes ("the box", "the arrow from top left to middle"). */
export function markWords(shape: MarkupShape): string {
  const [l, t, r, b] = markBounds(shape);
  const centre = placeWords((l + r) / 2, (t + b) / 2);
  switch (shape.kind) {
    case 'arrow': {
      const from = markPoint(shape, 0);
      const to = markPoint(shape, 1);
      return `the arrow from ${placeWords(from[0], from[1])} to ${placeWords(to[0], to[1])}`;
    }
    case 'box': return `the box, ${centre}`;
    case 'ellipse': return `the circled area, ${centre}`;
    case 'text': return `the label "${(shape.text ?? '').slice(0, 60)}", ${centre}`;
    case 'pin': return `the pin, ${centre}`;
    case 'area': return `the painted area, ${centre}`;
    case 'pen': return `the drawn line, ${centre}`;
    case 'erase': return `an erased area, ${centre}`;
    case 'crop': return `the crop box, ${centre}`;
  }
}

/**
 * The numbered notes a model reads beside a marked copy: one line per numbered mark, `1 (the circled area, top left):
 * make this a window.`, plus a line for the painted area when there is one and labels written on the picture. Empty
 * when the markup says nothing.
 */
export function markupNotes(markup: Pick<Markup, 'shapes'>): string[] {
  const shapes = numberShapes(markup.shapes);
  const lines = shapes.filter(isNumbered).sort((a, b) => (a.n ?? 0) - (b.n ?? 0)).map((shape) => {
    const note = (shape.note ?? '').trim();
    const text = shape.kind === 'text' && note === '' ? (shape.text ?? '').trim() : note;
    return `${shape.n} (${markWords(shape)}): ${text === '' ? '(no note)' : text}`;
  });
  for (const shape of shapes) {
    if (shape.kind === 'text' && !isNumbered(shape) && (shape.text ?? '').trim() !== '') lines.push(`Label (${markWords(shape)}): ${(shape.text ?? '').trim()}`);
  }
  return lines;
}

/** Whether the markup paints a "change only here" area (what becomes a mask). */
export function hasPaint(markup: Pick<Markup, 'shapes'>): boolean {
  return markup.shapes.some((shape) => shape.kind === 'area');
}

/** The crop box the markup asks for, as fractions `[left, top, right, bottom]` (the last crop mark), if any. */
export function cropBox(markup: Pick<Markup, 'shapes'>): [number, number, number, number] | undefined {
  const crop = markup.shapes.findLast((shape) => shape.kind === 'crop');
  return crop === undefined ? undefined : markBounds(crop);
}

// ─── Drawing ──────────────────────────────────────────────────────────────────

/** Text safe inside SVG markup. */
function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
/** A number rounded for SVG. */
const r = (n: number): string => String(Math.round(n * 100) / 100);

/** A freehand stroke's path in pixels. */
function strokePath(points: readonly MarkPoint[], width: number, height: number): string {
  const [first, ...rest] = points;
  if (first === undefined) return '';
  // a single point draws as a dot (a zero-length line with round caps)
  const tail = rest.length === 0 ? [first] : rest;
  return `M${r(first[0] * width)} ${r(first[1] * height)}${tail.map((p) => ` L${r(p[0] * width)} ${r(p[1] * height)}`).join('')}`;
}

/** What `markupSvg` draws. */
export interface MarkupSvgOptions {
  /** Only these kinds (default: every kind but `crop`, `area` and `erase`, which `tint: true` adds as a tint). */
  readonly kinds?: readonly MarkKind[];
  /** Draw painted areas as a see-through tint (the component's look). Default false. */
  readonly tint?: boolean;
  /** Draw the numbers beside numbered marks. Default true. */
  readonly numbers?: boolean;
}

/**
 * The marks as one SVG document at `width`×`height` pixels with a transparent background, to lay over the picture
 * (the app) or composite onto it (the images system's marked copy and flatten). Numbered marks get their number in a
 * filled circle; a pin is its numbered circle.
 */
export function markupSvg(markup: Pick<Markup, 'shapes'>, width: number, height: number, options: MarkupSvgOptions = {}): string {
  const long = Math.max(width, height);
  const shapes = numberShapes(markup.shapes);
  const kinds = new Set<MarkKind>(options.kinds ?? MARK_KINDS.filter((k) => k !== 'crop' && k !== 'area' && k !== 'erase'));
  const parts: string[] = [];
  if (options.tint === true && hasPaint(markup)) {
    // a tinted rect showing through where the area is painted (erase strokes, in order, take it back)
    parts.push(`<defs><mask id="painted" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#000"/>${paintStrokes(shapes, width, height, '#fff', '#000')}</mask></defs>`);
    parts.push(`<rect width="${width}" height="${height}" fill="${MARK_COLORS.area}" opacity="0.35" mask="url(#painted)"/>`);
  }
  const numbers = options.numbers !== false;
  for (const shape of shapes) {
    if (!kinds.has(shape.kind)) continue;
    const color = esc(markColor(shape));
    const w = Math.max(1, markWidth(shape) * long);
    const px = (p: MarkPoint): [number, number] => [p[0] * width, p[1] * height];
    const [x0, y0] = px(markPoint(shape, 0));
    switch (shape.kind) {
      case 'pen': case 'area': case 'erase':
        parts.push(`<path d="${strokePath(shape.points, width, height)}" fill="none" stroke="${color}" stroke-width="${r(w)}" stroke-linecap="round" stroke-linejoin="round"/>`);
        break;
      case 'arrow': {
        const [x1, y1] = px(markPoint(shape, 1));
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const head = Math.max(w * 4, long * 0.02);
        const a = (d: number): string => `${r(x1 - head * Math.cos(angle + d))} ${r(y1 - head * Math.sin(angle + d))}`;
        parts.push(`<line x1="${r(x0)}" y1="${r(y0)}" x2="${r(x1)}" y2="${r(y1)}" stroke="${color}" stroke-width="${r(w)}" stroke-linecap="round"/>`);
        parts.push(`<path d="M${a(0.45)} L${r(x1)} ${r(y1)} L${a(-0.45)}" fill="none" stroke="${color}" stroke-width="${r(w)}" stroke-linecap="round" stroke-linejoin="round"/>`);
        break;
      }
      case 'box': case 'crop': {
        const [x1, y1] = px(markPoint(shape, 1));
        const dash = shape.kind === 'crop' ? ` stroke-dasharray="${r(w * 4)} ${r(w * 3)}"` : '';
        parts.push(`<rect x="${r(Math.min(x0, x1))}" y="${r(Math.min(y0, y1))}" width="${r(Math.abs(x1 - x0))}" height="${r(Math.abs(y1 - y0))}" fill="none" stroke="${color}" stroke-width="${r(w)}"${dash}/>`);
        break;
      }
      case 'ellipse': {
        const [x1, y1] = px(markPoint(shape, 1));
        parts.push(`<ellipse cx="${r((x0 + x1) / 2)}" cy="${r((y0 + y1) / 2)}" rx="${r(Math.abs(x1 - x0) / 2)}" ry="${r(Math.abs(y1 - y0) / 2)}" fill="none" stroke="${color}" stroke-width="${r(w)}"/>`);
        break;
      }
      case 'text':
        parts.push(`<text x="${r(x0)}" y="${r(y0)}" fill="${color}" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="${r(w)}" stroke="#fff" stroke-width="${r(w / 10)}" paint-order="stroke">${esc(shape.text ?? '')}</text>`);
        break;
      case 'pin':
        break;
    }
    if (numbers && shape.n !== undefined && isNumbered(shape)) {
      const radius = Math.max(8, MARK_WIDTHS.pin * long);
      const [l, t] = markBounds(shape);
      const [cx, cy] = shape.kind === 'pin' ? [x0, y0] : [Math.max(radius, l * width - radius * 0.4), Math.max(radius, t * height - radius * 0.4)];
      parts.push(`<circle cx="${r(cx)}" cy="${r(cy)}" r="${r(radius)}" fill="${color}" stroke="#fff" stroke-width="${r(radius / 6)}"/>`);
      parts.push(`<text x="${r(cx)}" y="${r(cy)}" fill="#fff" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="${r(radius * 1.1)}" text-anchor="middle" dominant-baseline="central">${shape.n}</text>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
}

/** Paint strokes in `paint`, erase strokes in `erase`, in drawing order (so erase takes back the area drawn before it). */
function paintStrokes(shapes: readonly MarkupShape[], width: number, height: number, paint: string, erase: string): string {
  const long = Math.max(width, height);
  return shapes.filter((s) => s.kind === 'area' || s.kind === 'erase').map((s) => (
    `<path d="${strokePath(s.points, width, height)}" fill="none" stroke="${s.kind === 'area' ? paint : erase}" stroke-width="${r(Math.max(1, markWidth(s) * long))}" stroke-linecap="round" stroke-linejoin="round"/>`
  )).join('');
}

/**
 * The edit mask as an SVG at `width`×`height`, in the form image models that take a real mask read (OpenAI's, Flux
 * fill's): opaque black everywhere the picture must stay, fully transparent where the painted area lets it change
 * (erase strokes take it back). Undefined when nothing is painted. Rasterize it to a PNG of the picture's size.
 */
export function maskSvg(markup: Pick<Markup, 'shapes'>, width: number, height: number): string | undefined {
  if (!hasPaint(markup)) return undefined;
  // the mask element keeps the black rect where it is white (kept) and drops it where the area is (black)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<defs><mask id="keep" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#fff"/>${paintStrokes(markup.shapes, width, height, '#000', '#fff')}</mask></defs>`
    + `<rect width="${width}" height="${height}" fill="#000" mask="url(#keep)"/></svg>`;
}

/**
 * The same mask the other way round, for models that read white as "change here" (Replicate's fill models): white
 * where painted, black elsewhere, fully opaque. Undefined when nothing is painted.
 */
export function maskSvgWhite(markup: Pick<Markup, 'shapes'>, width: number, height: number): string | undefined {
  if (!hasPaint(markup)) return undefined;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#000"/>${paintStrokes(markup.shapes, width, height, '#fff', '#000')}</svg>`;
}

/**
 * Marks moved onto a crop of the picture: each point re-expressed as a fraction of the box `[left, top, right,
 * bottom]` (fractions of the old picture), marks wholly outside it dropped, points clamped to its edges, crop marks
 * dropped. `width`/`height` are the cropped picture's pixels.
 */
export function cropMarkup(markup: Markup, box: readonly [number, number, number, number], width: number, height: number): Markup {
  const [l, t, rr, b] = box;
  const w = Math.max(1e-9, rr - l);
  const h = Math.max(1e-9, b - t);
  const clamp = (n: number): number => Math.min(1, Math.max(0, n));
  const shapes = markup.shapes.filter((shape) => {
    if (shape.kind === 'crop') return false;
    const [sl, st, sr, sb] = markBounds(shape);
    return sr >= l && sl <= rr && sb >= t && st <= b;
  }).map((shape) => ({
    ...shape,
    points: shape.points.map((p): MarkPoint => [clamp((p[0] - l) / w), clamp((p[1] - t) / h)]),
    // a width is a fraction of the longer side: keep it the same in pixels
    ...(shape.width === undefined ? {} : { width: Math.min(0.5, shape.width * Math.max(markup.width, markup.height) / Math.max(width, height)) }),
  }));
  return { ...markup, width, height, shapes };
}
