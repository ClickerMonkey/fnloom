/**
 * Local picture work on sharp (libvips; decision `local-library`): free and instant, no model. What a picture is
 * (`probe`), the mask an edit sends (`maskPng`, core's `maskSvg` drawn at the picture's size), the marked copy every
 * edit model also gets (`markedCopy`), marks drawn in for good (`flattened`), what goes to a provider (`forModel`:
 * turned upright, re-encoded without its metadata, shrunk under the size limit; decision `privacy`), and the transform
 * ops with the way saved marks move with them.
 *
 * sharp drops a picture's metadata (EXIF, GPS, XMP) unless told to keep it, and nothing here tells it to; the
 * originals a person saves are kept as they came (decision `privacy`), only what is sent or made here is re-encoded.
 */
import { cropMarkup, markupSvg, maskSvg, maskSvgWhite, type Markup, type MarkPoint } from '@fnloom/core';
import sharp, { type Sharp } from 'sharp';

/** The picture formats kept as they are; anything else readable becomes a PNG. */
export const FORMAT_MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' } as const;
export type KeptFormat = keyof typeof FORMAT_MIME;
/** A file extension by MIME type. */
export const EXTENSIONS: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };

/** A picture's bytes and what they are. */
export interface Picture {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
}

/** What `probe` learns: the size as it shows (EXIF orientation applied), its type, and whether it has see-through parts. */
export interface Probed {
  readonly width: number;
  readonly height: number;
  readonly mime: string;
  readonly format: string;
  readonly alpha: boolean;
}

/** The format sharp read, as a MIME type. */
function mimeOfFormat(format: string | undefined): string {
  if (format === 'jpeg' || format === 'jpg') { return 'image/jpeg'; }
  if (format === 'svg') { return 'image/svg+xml'; }
  if (format === 'heif') { return 'image/heif'; }
  return format === undefined ? 'application/octet-stream' : `image/${format}`;
}

/** What a picture is, or a problem in words when it isn't one sharp can read. */
export async function probe(bytes: Uint8Array): Promise<Probed | { problem: string }> {
  try {
    // sharp types these as always there; a picture it cannot size may still leave them out
    const meta: { width?: number | undefined; height?: number | undefined; orientation?: number | undefined; format?: string | undefined; hasAlpha?: boolean | undefined } = await sharp(bytes).metadata();
    if (meta.width === undefined || meta.height === undefined) { return { problem: 'it has no size' }; }
    // EXIF orientations 5 to 8 turn the picture a quarter: it shows with its sides swapped
    const turned = (meta.orientation ?? 1) >= 5;
    return {
      width: turned ? meta.height : meta.width, height: turned ? meta.width : meta.height,
      mime: mimeOfFormat(meta.format), format: meta.format ?? '', alpha: meta.hasAlpha === true,
    };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : 'it is not a picture' };
  }
}

/** The picture turned upright (by its EXIF orientation), as sharp's next step. */
function upright(bytes: Uint8Array): Sharp {
  return sharp(bytes).rotate();
}

/** An SVG drawn to a PNG of its own size, see-through where it draws nothing. */
async function svgPng(svg: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer());
}

/**
 * The edit mask as a PNG at the picture's size: opaque black where the picture must stay, fully transparent where the
 * painted area lets it change (what OpenAI and Flux fill read). Undefined when nothing is painted.
 */
export async function maskPng(markup: Pick<Markup, 'shapes'>, width: number, height: number): Promise<Uint8Array | undefined> {
  const svg = maskSvg(markup, width, height);
  return svg === undefined ? undefined : svgPng(svg);
}

/** The same mask the other way round (white where painted, opaque black elsewhere), as Replicate's fill models read it. */
export async function maskPngWhite(markup: Pick<Markup, 'shapes'>, width: number, height: number): Promise<Uint8Array | undefined> {
  const svg = maskSvgWhite(markup, width, height);
  return svg === undefined ? undefined : new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/** Whether marks draw anything onto a picture (anything but a crop box). */
export function drawsMarks(markup: Pick<Markup, 'shapes'>): boolean {
  return markup.shapes.some((shape) => shape.kind !== 'crop' && shape.kind !== 'erase');
}

/** The picture with marks laid over it, re-encoded as `format`. */
async function withMarks(picture: Picture, svg: string, format: KeptFormat): Promise<Uint8Array> {
  const overlay = await svgPng(svg);
  const drawn = upright(picture.bytes).composite([{ input: Buffer.from(overlay), top: 0, left: 0 }]);
  return new Uint8Array(await encode(drawn, format).toBuffer());
}

/**
 * The marked copy an edit model gets beside the picture: the marks drawn on it, numbered, and the painted area as a
 * see-through tint, as a PNG at the picture's size.
 */
export async function markedCopy(picture: Picture, markup: Pick<Markup, 'shapes'>): Promise<Uint8Array> {
  return withMarks(picture, markupSvg(markup, picture.width, picture.height, { tint: true }), 'png');
}

/** The picture with marks drawn into it for good (numbered, no paint tint), in its own format where it can be kept. */
export async function flattened(picture: Picture, markup: Pick<Markup, 'shapes'>): Promise<Picture> {
  const format = keptFormat(picture.mime);
  const bytes = await withMarks(picture, markupSvg(markup, picture.width, picture.height), format);
  return { bytes, mime: FORMAT_MIME[format], width: picture.width, height: picture.height };
}

/** The format a picture is written back in: its own when it is png, jpeg or webp, else png. */
export function keptFormat(mime: string): KeptFormat {
  if (mime === 'image/jpeg') { return 'jpeg'; }
  if (mime === 'image/webp') { return 'webp'; }
  return 'png';
}

/** A pipeline's output in a format, at a quality where the format has one. */
function encode(pipeline: Sharp, format: KeptFormat, quality?: number): Sharp {
  switch (format) {
    case 'jpeg': return pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: quality ?? 85, mozjpeg: true });
    case 'webp': return pipeline.webp({ quality: quality ?? 85 });
    case 'gif': return pipeline.gif();
    case 'png': return quality === undefined ? pipeline.png() : pipeline.png({ quality, palette: quality < 100 });
  }
}

/**
 * What goes to an image model: turned upright, re-encoded as a PNG with no metadata (no location, no camera details),
 * and shrunk until it is under `maxBytes` (decision `privacy`).
 */
export async function forModel(picture: Picture, maxBytes: number): Promise<Picture> {
  let width = picture.width;
  let height = picture.height;
  let bytes = new Uint8Array(await upright(picture.bytes).png().toBuffer());
  for (let tries = 0; bytes.byteLength > maxBytes && tries < 6; tries += 1) {
    const scale = Math.max(0.25, Math.sqrt(maxBytes / bytes.byteLength) * 0.9);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
    bytes = new Uint8Array(await upright(picture.bytes).resize({ width, height, fit: 'fill' }).png().toBuffer());
  }
  return { bytes, mime: 'image/png', width, height };
}

// ─── Transform ────────────────────────────────────────────────────────────────

/** One transform op, as `images/transform` takes it. */
export interface TransformOp {
  readonly op: 'crop' | 'resize' | 'rotate' | 'flip' | 'convert' | 'compress';
  readonly box?: readonly [number, number, number, number] | undefined;
  readonly unit?: 'fraction' | 'pixels' | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly fit?: 'inside' | 'cover' | 'fill' | undefined;
  readonly degrees?: number | undefined;
  readonly direction?: 'horizontal' | 'vertical' | undefined;
  readonly format?: KeptFormat | undefined;
  readonly quality?: number | undefined;
}

/** How a step moved the picture's content, so saved marks can follow it. */
export type Moved =
  | { readonly kind: 'crop'; readonly box: readonly [number, number, number, number]; readonly width: number; readonly height: number }
  | { readonly kind: 'turn'; readonly quarters: 1 | 2 | 3 }
  | { readonly kind: 'flip'; readonly direction: 'horizontal' | 'vertical' }
  | { readonly kind: 'size'; readonly width: number; readonly height: number }
  | { readonly kind: 'lost' };

/** A transform's outcome: the new picture, what each op did in words, and how marks move. */
export interface Transformed {
  readonly picture: Picture;
  readonly notes: string[];
  readonly moved: Moved[];
}

/** Apply ops in order. A problem (a crop box outside the picture, a size over the limit) is the caller's to fix. */
export async function transformed(picture: Picture, ops: readonly TransformOp[], maxSide: number): Promise<Transformed | { problem: string; at: number }> {
  let bytes = new Uint8Array(await upright(picture.bytes).toBuffer());
  let width = picture.width;
  let height = picture.height;
  let format = keptFormat(picture.mime);
  let quality: number | undefined;
  const notes: string[] = [];
  const moved: Moved[] = [];
  for (const [at, op] of ops.entries()) {
    switch (op.op) {
      case 'crop': {
        if (op.box === undefined) { return { problem: 'crop needs `box`: [left, top, right, bottom].', at }; }
        const pixels = op.unit === 'pixels';
        const [l, t, r, b] = pixels ? op.box : [op.box[0] * width, op.box[1] * height, op.box[2] * width, op.box[3] * height];
        const left = Math.max(0, Math.round(l));
        const top = Math.max(0, Math.round(t));
        const right = Math.min(width, Math.round(r));
        const bottom = Math.min(height, Math.round(b));
        if (right - left < 1 || bottom - top < 1) { return { problem: `The crop box [${op.box.join(', ')}] leaves nothing of a ${String(width)}×${String(height)} picture: give [left, top, right, bottom]${pixels ? ' in pixels' : ' as fractions from 0 to 1'}.`, at }; }
        bytes = new Uint8Array(await sharp(bytes).extract({ left, top, width: right - left, height: bottom - top }).toBuffer());
        moved.push({ kind: 'crop', box: [left / width, top / height, right / width, bottom / height], width: right - left, height: bottom - top });
        width = right - left;
        height = bottom - top;
        notes.push(`cropped to ${String(width)}×${String(height)}`);
        break;
      }
      case 'resize': {
        if (op.width === undefined && op.height === undefined) { return { problem: 'resize needs a width, a height or both.', at }; }
        if ((op.width ?? 0) > maxSide || (op.height ?? 0) > maxSide) { return { problem: `A side may be at most ${String(maxSide)} pixels.`, at }; }
        const out = await sharp(bytes).resize({ ...(op.width === undefined ? {} : { width: op.width }), ...(op.height === undefined ? {} : { height: op.height }), fit: op.fit ?? 'inside' }).toBuffer({ resolveWithObject: true });
        bytes = new Uint8Array(out.data);
        if (op.fit === 'cover') { moved.push({ kind: 'lost' }); }
        width = out.info.width;
        height = out.info.height;
        moved.push({ kind: 'size', width, height });
        notes.push(`resized to ${String(width)}×${String(height)}`);
        break;
      }
      case 'rotate': {
        const degrees = (((op.degrees ?? 90) % 360) + 360) % 360;
        if (degrees === 0) { break; }
        const out = await sharp(bytes).rotate(degrees, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer({ resolveWithObject: true });
        bytes = new Uint8Array(out.data);
        width = out.info.width;
        height = out.info.height;
        const quarters = degrees === 90 ? 1 : degrees === 180 ? 2 : degrees === 270 ? 3 : undefined;
        moved.push(quarters === undefined ? { kind: 'lost' } : { kind: 'turn', quarters });
        if (degrees % 90 !== 0 && format === 'jpeg') { format = 'png'; }
        notes.push(`turned ${String(degrees)}°`);
        break;
      }
      case 'flip': {
        const direction = op.direction ?? 'horizontal';
        bytes = new Uint8Array(await (direction === 'horizontal' ? sharp(bytes).flop() : sharp(bytes).flip()).toBuffer());
        moved.push({ kind: 'flip', direction });
        notes.push(direction === 'horizontal' ? 'mirrored left to right' : 'flipped upside down');
        break;
      }
      case 'convert': {
        if (op.format === undefined) { return { problem: 'convert needs `format`: png, jpeg or webp.', at }; }
        format = op.format;
        if (op.quality !== undefined) { quality = op.quality; }
        notes.push(`converted to ${op.format}`);
        break;
      }
      case 'compress': {
        quality = op.quality ?? 80;
        notes.push(`compressed at quality ${String(quality)}`);
        break;
      }
    }
  }
  const out = new Uint8Array(await encode(sharp(bytes), format, quality).toBuffer());
  return { picture: { bytes: out, mime: FORMAT_MIME[format], width, height }, notes, moved };
}

/** A point turned a quarter clockwise `quarters` times, or flipped. */
function movePoint(point: MarkPoint, step: Exclude<Moved, { kind: 'crop' | 'size' | 'lost' }>): MarkPoint {
  const [x, y] = point;
  if (step.kind === 'flip') { return step.direction === 'horizontal' ? [1 - x, y] : [x, 1 - y]; }
  if (step.quarters === 1) { return [1 - y, x]; }
  if (step.quarters === 2) { return [1 - x, 1 - y]; }
  return [y, 1 - x];
}

/** Marks moved the way a transform moved the picture; undefined when they can't follow it (an odd angle, a cover resize). */
export function moveMarkup<M extends Markup>(markup: M, moved: readonly Moved[]): M | undefined {
  let current: M = markup;
  for (const step of moved) {
    switch (step.kind) {
      case 'lost': return undefined;
      case 'size': current = { ...current, width: step.width, height: step.height }; break;
      case 'crop': current = { ...current, ...cropMarkup(current, step.box, step.width, step.height) }; break;
      case 'turn': case 'flip': {
        const swap = step.kind === 'turn' && step.quarters !== 2;
        current = {
          ...current,
          ...(swap ? { width: current.height, height: current.width } : {}),
          shapes: current.shapes.map((shape) => ({ ...shape, points: shape.points.map((point) => movePoint(point, step)) })),
        };
        break;
      }
    }
  }
  return current;
}
