/**
 * Marks drawn the one way the app and the images system both draw them (core's `markupSvg`): as an SVG laid over a
 * picture, and as a marked copy (the picture with its marks drawn in) made in the browser on a canvas, which a chat
 * message carries beside a marked picture so a model sees the marks.
 */
import { markupSvg, type Markup, type MarkupSvgOptions } from '@fnloom/core';

let instances = 0;
/** A suffix that keeps one overlay's SVG ids apart from another's on the same page. */
export function overlayId(): string {
  instances += 1;
  return `mk${instances.toString(36)}`;
}

/**
 * The marks as SVG markup for an overlay `width`×`height` (the picture's own pixels; CSS scales it), its ids made
 * unique with `uid` (an id in one inline SVG is seen by every other on the page).
 */
export function overlaySvg(markup: Pick<Markup, 'shapes'>, width: number, height: number, uid: string, options: MarkupSvgOptions = {}): string {
  return markupSvg(markup, Math.max(1, width), Math.max(1, height), { tint: true, ...options })
    .replace(/id="painted"/g, `id="painted-${uid}"`).replace(/url\(#painted\)/g, `url(#painted-${uid})`);
}

/** The longest side of a marked copy (bigger pictures are scaled down: the copy only shows where the marks are). */
export const MARKED_SIDE_MAX = 2048;

/** A picture loaded for drawing on a canvas, read back allowed when its host says so. */
function loadPicture(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { resolve(img); };
    img.onerror = () => { reject(new Error("The picture couldn't be loaded.")); };
    img.src = src;
  });
}

/**
 * The picture at `src` with its marks drawn in (painted areas tinted, marks numbered), as a PNG, at most
 * `MARKED_SIDE_MAX` on its longer side. Undefined when the browser can't read the picture back (another host that
 * doesn't allow it) or can't draw.
 */
export async function markedCopy(src: string, markup: Pick<Markup, 'shapes'>): Promise<Blob | undefined> {
  try {
    const img = await loadPicture(src);
    const w0 = img.naturalWidth || 1;
    const h0 = img.naturalHeight || 1;
    const k = Math.min(1, MARKED_SIDE_MAX / Math.max(w0, h0));
    const width = Math.max(1, Math.round(w0 * k));
    const height = Math.max(1, Math.round(h0 * k));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d');
    if (g === null) { return undefined; }
    g.drawImage(img, 0, 0, width, height);
    const svg = new Blob([markupSvg(markup, width, height, { tint: true })], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(svg);
    try {
      g.drawImage(await loadPicture(url), 0, 0, width, height);
    } finally {
      URL.revokeObjectURL(url);
    }
    return await new Promise<Blob | undefined>((resolve) => { canvas.toBlob((blob) => { resolve(blob ?? undefined); }, 'image/png'); });
  } catch {
    return undefined;
  }
}
