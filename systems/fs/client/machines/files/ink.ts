/**
 * Marking up a picture (hitl's `client/src/ink.js`): hand-drawn strokes kept as fractions (0–1) of the picture's size,
 * the area they cover in the picture's own pixels, a copy of the picture with them drawn on, and earlier marks as SVG
 * points. Photos picked for a comment are shrunk on the device (hitl's `photos.js`) before they are sent.
 *
 * The marks are drawn with the app's markup component (`components.ImageMarkup`: pen, arrow, box, circle) and kept
 * here as strokes (`markupStrokes`), the form fs comments have always had.
 */
import type { Markup } from '@fnloom/core';
import { STROKE_NUMBERS_MAX, STROKES_MAX, PHOTO_SIDE_MAX, type Area, type Strokes } from '../../../shared/files-page.ts';
import type { PhotoData } from './api.ts';

/** The ink's colour, and the halo drawn under it so it shows on any picture. */
export const INK = '#ff2d55';
const HALO = 'rgba(255,255,255,.85)';

/** Points closer than this (as a fraction of the picture) are not added to a stroke. */
export const MIN_STEP = 0.002;

/** A point on a picture, as fractions of its size, clamped to it. */
export function pointIn(rect: { left: number; top: number; width: number; height: number }, x: number, y: number): [number, number] {
  const fx = rect.width === 0 ? 0 : (x - rect.left) / rect.width;
  const fy = rect.height === 0 ? 0 : (y - rect.top) / rect.height;
  return [Math.min(1, Math.max(0, fx)), Math.min(1, Math.max(0, fy))];
}

/** The area strokes cover, with a little room, in the picture's own pixels. */
export function areaOf(strokes: Strokes, width: number, height: number, pad = 0.01): Area {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const stroke of strokes) {
    for (let i = 0; i + 1 < stroke.length; i += 2) {
      const x = stroke[i] ?? 0;
      const y = stroke[i + 1] ?? 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(1, x1 + pad); y1 = Math.min(1, y1 + pad);
  return { x: Math.round(x0 * width), y: Math.round(y0 * height), w: Math.max(1, Math.round((x1 - x0) * width)), h: Math.max(1, Math.round((y1 - y0) * height)) };
}

/** The marks fs comments take from the markup component. */
export const COMMENT_MARKS = ['pen', 'arrow', 'box', 'ellipse'] as const;

/** Points around an ellipse in two opposite corners, closed. */
const ELLIPSE_STEPS = 36;

/**
 * Marks from the markup component as fs's strokes (x, y pairs as fractions of the picture): a pen line as it is, a box
 * and a circle as closed outlines, an arrow as its shaft and its head. Other marks are left out; at most `STROKES_MAX`
 * strokes, each at most `STROKE_NUMBERS_MAX` numbers.
 */
export function markupStrokes(markup: Pick<Markup, 'shapes' | 'width' | 'height'>): Strokes {
  const out: number[][] = [];
  const aspect = markup.width / Math.max(1, markup.height);
  for (const shape of markup.shapes) {
    const [a, b] = shape.points;
    if (a === undefined) { continue; }
    switch (shape.kind) {
      case 'pen': out.push(shape.points.flatMap((p) => [p[0], p[1]])); break;
      case 'box': if (b !== undefined) { out.push([a[0], a[1], b[0], a[1], b[0], b[1], a[0], b[1], a[0], a[1]]); } break;
      case 'ellipse': {
        if (b === undefined) { break; }
        const [cx, cy, rx, ry] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2];
        out.push(Array.from({ length: ELLIPSE_STEPS + 1 }, (_, i) => {
          const t = (i / ELLIPSE_STEPS) * Math.PI * 2;
          return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
        }).flat());
        break;
      }
      case 'arrow': {
        if (b === undefined) { break; }
        out.push([a[0], a[1], b[0], b[1]]);
        // the head, drawn in the picture's own proportions so it isn't squashed
        const angle = Math.atan2((b[1] - a[1]) / aspect, b[0] - a[0]);
        const head = 0.03;
        const wing = (d: number): [number, number] => [b[0] - head * Math.cos(angle + d), b[1] - head * aspect * Math.sin(angle + d)];
        out.push([...wing(0.45), b[0], b[1], ...wing(-0.45)]);
        break;
      }
      case 'area': case 'crop': case 'erase': case 'pin': case 'text': break;
    }
  }
  const clamp = (n: number): number => Math.min(1, Math.max(0, n));
  return rounded(out.slice(0, STROKES_MAX).map((stroke) => stroke.slice(0, STROKE_NUMBERS_MAX - (STROKE_NUMBERS_MAX % 2)).map(clamp)));
}

/** Strokes rounded to four places, as they are kept. */
export function rounded(strokes: Strokes): Strokes {
  return strokes.map((stroke) => stroke.map((v) => Math.round(v * 10_000) / 10_000));
}

/** A stroke as SVG polyline points in a 0–1 box (a single point drawn as a dot). */
export function svgPoints(stroke: readonly number[]): string {
  const out: string[] = [];
  for (let i = 0; i + 1 < stroke.length; i += 2) { out.push(`${stroke[i] ?? 0},${stroke[i + 1] ?? 0}`); }
  if (out.length === 1) { out.push(out[0] ?? '0,0'); }
  return out.join(' ');
}

/** Draw strokes on a canvas `width` × `height`, the halo first. */
export function drawStrokes(g: CanvasRenderingContext2D, strokes: Strokes, width: number, height: number, line: number): void {
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const [colour, lw] of [[HALO, line * 2], [INK, line]] as const) {
    g.strokeStyle = colour;
    g.lineWidth = lw;
    for (const stroke of strokes) {
      g.beginPath();
      g.moveTo((stroke[0] ?? 0) * width, (stroke[1] ?? 0) * height);
      if (stroke.length === 2) { g.lineTo((stroke[0] ?? 0) * width + 0.1, (stroke[1] ?? 0) * height); }
      for (let i = 2; i + 1 < stroke.length; i += 2) { g.lineTo((stroke[i] ?? 0) * width, (stroke[i + 1] ?? 0) * height); }
      g.stroke();
    }
  }
}

/** Base64 of a data URL's bytes. */
function dataOf(url: string): string {
  return url.slice(url.indexOf(',') + 1);
}

/**
 * The picture with its marks drawn on, at most `PHOTO_SIDE_MAX` px, as base64 PNG; `undefined` when the browser won't
 * read the picture back (one from another origin).
 */
export function markedCopy(img: HTMLImageElement, strokes: Strokes): string | undefined {
  const w0 = img.naturalWidth || img.clientWidth;
  const h0 = img.naturalHeight || img.clientHeight;
  const k = Math.min(1, PHOTO_SIDE_MAX / Math.max(w0, h0, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w0 * k));
  canvas.height = Math.max(1, Math.round(h0 * k));
  const g = canvas.getContext('2d');
  if (g === null) { return undefined; }
  try {
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    drawStrokes(g, strokes, canvas.width, canvas.height, Math.max(3, canvas.width / 250));
    return dataOf(canvas.toDataURL('image/png'));
  } catch {
    return undefined;
  }
}

/** A picked photo shrunk to at most `PHOTO_SIDE_MAX` px: a small PNG screenshot stays PNG, the rest become JPEG. */
export async function shrinkPhoto(file: File): Promise<PhotoData & { url: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const pic = new Image();
      pic.onload = () => { resolve(pic); };
      pic.onerror = () => { reject(new Error('That picture couldn\'t be read.')); };
      pic.src = url;
    });
    const k = Math.min(1, PHOTO_SIDE_MAX / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = canvas.getContext('2d');
    if (g === null) { throw new Error('This browser can\'t shrink pictures.'); }
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const png = file.type === 'image/png' && file.size < 1.5 * 1024 * 1024;
    const shrunk = png ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
    return { mime: png ? 'image/png' : 'image/jpeg', data: dataOf(shrunk), url: shrunk };
  } finally {
    URL.revokeObjectURL(url);
  }
}
