/**
 * Local picture work on sharp: marks to a mask (fractions to pixels, painted widths, at several sizes and after a crop),
 * the marked copy, marks drawn in, what goes to a model (no metadata, shrunk under the limit), and the transform ops
 * on made-up pictures (sizes, formats, see-through parts kept), with saved marks following crops, turns and flips.
 */
import type { Markup } from '@fnloom/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { drawsMarks, flattened, forModel, markedCopy, maskPng, moveMarkup, probe, transformed, type Picture } from './pictures.ts';

/** A plain picture of one color (see-through when `alpha` is under 1). */
async function plain(width: number, height: number, options: { color?: string; alpha?: number; format?: 'png' | 'jpeg' | 'webp' } = {}): Promise<Picture> {
  const format = options.format ?? 'png';
  const base = sharp({ create: { width, height, channels: 4, background: { r: 40, g: 160, b: 60, alpha: options.alpha ?? 1 } } });
  const bytes = new Uint8Array(await (format === 'jpeg' ? base.jpeg() : format === 'webp' ? base.webp() : base.png()).toBuffer());
  return { bytes, mime: format === 'jpeg' ? 'image/jpeg' : `image/${format}`, width, height };
}

/** One pixel's RGBA. */
async function pixel(bytes: Uint8Array, x: number, y: number): Promise<[number, number, number, number]> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * 4;
  return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0, data[at + 3] ?? 0];
}

/** A value a test has just checked is there: it throws, not asserts, when it isn't. */
function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) { throw new Error('expected a value'); }
  return value;
}

/** A painted stroke across the middle, a tenth of the longer side wide. */
const PAINTED: Markup = { width: 200, height: 100, shapes: [{ id: 'p1', kind: 'area', points: [[0.25, 0.5], [0.75, 0.5]], width: 0.1 }] };

describe('marks to a mask', () => {
  it('is transparent where painted and opaque black elsewhere, at the picture\'s size', async () => {
    for (const [width, height] of [[200, 100], [800, 400], [100, 50]] as const) {
      const mask = await maskPng(PAINTED, width, height);
      expect(mask).toBeDefined();
      const meta = await sharp(mask).metadata();
      expect([meta.width, meta.height, meta.hasAlpha]).toEqual([width, height, true]);
      expect((await pixel(must(mask), Math.round(width / 2), Math.round(height / 2)))[3]).toBe(0);
      expect(await pixel(must(mask), 2, 2)).toEqual([0, 0, 0, 255]);
      // the stroke is a tenth of the longer side wide: inside its half-width it changes, well outside it stays
      const half = Math.round(0.05 * width);
      expect((await pixel(must(mask), Math.round(width / 2), Math.round(height / 2) + half - 2))[3]).toBe(0);
      expect((await pixel(must(mask), Math.round(width / 2), Math.round(height / 2) + half + 3))[3]).toBe(255);
    }
  });

  it('has no mask when nothing is painted, and erase takes paint back', async () => {
    expect(await maskPng({ shapes: [{ id: 'b', kind: 'box', points: [[0.1, 0.1], [0.5, 0.5]] }] }, 100, 100)).toBeUndefined();
    const erased = await maskPng({ shapes: [...PAINTED.shapes, { id: 'e', kind: 'erase', points: [[0.45, 0.5], [0.55, 0.5]], width: 0.2 }] }, 200, 100);
    expect((await pixel(must(erased), 100, 50))[3]).toBe(255);
    expect((await pixel(must(erased), 60, 50))[3]).toBe(0);
  });

  it('still covers the same place after a crop', async () => {
    // keep the right half: the stroke from 0.25 to 0.75 now runs from 0 to 0.5 of the cropped picture
    const moved = moveMarkup(PAINTED, [{ kind: 'crop', box: [0.5, 0, 1, 1], width: 100, height: 100 }]);
    expect(moved?.shapes[0]?.points).toEqual([[0, 0.5], [0.5, 0.5]]);
    const mask = await maskPng(must(moved), 100, 100);
    expect((await pixel(must(mask), 25, 50))[3]).toBe(0);
    expect((await pixel(must(mask), 90, 50))[3]).toBe(255);
    // the stroke keeps its width in pixels (a tenth of 200 is 20, now a fifth of 100)
    expect(moved?.shapes[0]?.width).toBeCloseTo(0.2);
  });
});

describe('the marked copy and marks drawn in', () => {
  const marks: Markup = { width: 200, height: 100, shapes: [{ id: 'b', kind: 'box', points: [[0.1, 0.1], [0.9, 0.9]], color: '#ff0000', width: 0.02, note: 'This part' }] };

  it('draws the marks over the picture at its size', async () => {
    const picture = await plain(200, 100);
    const copy = await markedCopy(picture, marks);
    const meta = await sharp(copy).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([200, 100, 'png']);
    const [r, g] = await pixel(copy, 20, 50);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeLessThan(80);
    // the middle is the picture as it was
    expect((await pixel(copy, 100, 50)).slice(0, 3)).toEqual([40, 160, 60]);
    expect(drawsMarks(marks)).toBe(true);
    expect(drawsMarks({ shapes: [{ id: 'c', kind: 'crop', points: [[0, 0], [1, 1]] }] })).toBe(false);
  });

  it('flattens into the picture\'s own format', async () => {
    const jpeg = await plain(200, 100, { format: 'jpeg' });
    const done = await flattened(jpeg, marks);
    expect(done.mime).toBe('image/jpeg');
    expect((await sharp(done.bytes).metadata()).format).toBe('jpeg');
  });
});

describe('what goes to a model', () => {
  it('drops metadata and turns the picture upright', async () => {
    const turned = new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 3, background: '#336699' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer());
    const probed = await probe(turned);
    expect(probed).toMatchObject({ width: 20, height: 40, mime: 'image/jpeg' });
    const ready = await forModel({ bytes: turned, mime: 'image/jpeg', width: 20, height: 40 }, 20_000_000);
    const meta = await sharp(ready.bytes).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([20, 40, 'png']);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it('shrinks a picture over the limit', async () => {
    const noisy = new Uint8Array(await sharp(Buffer.from(Array.from({ length: 400 * 400 * 3 }, (_, i) => (i * 7919) % 256)), { raw: { width: 400, height: 400, channels: 3 } }).png().toBuffer());
    const limit = Math.round(noisy.byteLength / 2);
    const ready = await forModel({ bytes: noisy, mime: 'image/png', width: 400, height: 400 }, limit);
    expect(ready.bytes.byteLength).toBeLessThanOrEqual(limit);
    expect(ready.width).toBeLessThan(400);
  });

  it('says what is not a picture', async () => {
    expect(await probe(new TextEncoder().encode('not a picture'))).toHaveProperty('problem');
  });
});

describe('transform', () => {
  it('crops by fractions or pixels, resizes, turns and flips', async () => {
    const picture = await plain(200, 100);
    const crop = await transformed(picture, [{ op: 'crop', box: [0, 0, 0.5, 1] }], 12_000);
    expect('picture' in crop && [crop.picture.width, crop.picture.height]).toEqual([100, 100]);
    const pixels = await transformed(picture, [{ op: 'crop', box: [10, 10, 60, 40], unit: 'pixels' }], 12_000);
    expect('picture' in pixels && [pixels.picture.width, pixels.picture.height]).toEqual([50, 30]);
    const resized = await transformed(picture, [{ op: 'resize', width: 50 }], 12_000);
    expect('picture' in resized && [resized.picture.width, resized.picture.height]).toEqual([50, 25]);
    const turned = await transformed(picture, [{ op: 'rotate', degrees: 90 }, { op: 'flip', direction: 'horizontal' }], 12_000);
    expect('picture' in turned && [turned.picture.width, turned.picture.height]).toEqual([100, 200]);
    expect('picture' in turned && turned.notes).toEqual(['turned 90°', 'mirrored left to right']);
  });

  it('refuses a crop that leaves nothing and a size over the limit, naming the op', async () => {
    const picture = await plain(20, 20);
    expect(await transformed(picture, [{ op: 'resize', width: 10 }, { op: 'crop', box: [0.6, 0, 0.4, 1] }], 12_000)).toMatchObject({ at: 1 });
    expect(await transformed(picture, [{ op: 'resize', width: 20_000 }], 12_000)).toMatchObject({ at: 0 });
  });

  it('keeps see-through parts in png and webp, and fills them in jpeg', async () => {
    const clear = await plain(30, 30, { alpha: 0.2 });
    const png = await transformed(clear, [{ op: 'resize', width: 20 }], 12_000);
    expect('picture' in png && (await sharp(png.picture.bytes).metadata()).hasAlpha).toBe(true);
    const webp = await transformed(clear, [{ op: 'convert', format: 'webp' }], 12_000);
    expect('picture' in webp && webp.picture.mime).toBe('image/webp');
    expect('picture' in webp && (await sharp(webp.picture.bytes).metadata()).hasAlpha).toBe(true);
    const jpeg = await transformed(clear, [{ op: 'convert', format: 'jpeg', quality: 70 }], 12_000);
    expect('picture' in jpeg && jpeg.picture.mime).toBe('image/jpeg');
    expect('picture' in jpeg && (await sharp(jpeg.picture.bytes).metadata()).hasAlpha).toBe(false);
  });

  it('compresses to a smaller file', async () => {
    const noisy: Picture = { bytes: new Uint8Array(await sharp(Buffer.from(Array.from({ length: 200 * 200 * 3 }, (_, i) => (i * 31) % 256)), { raw: { width: 200, height: 200, channels: 3 } }).jpeg({ quality: 100 }).toBuffer()), mime: 'image/jpeg', width: 200, height: 200 };
    const small = await transformed(noisy, [{ op: 'compress', quality: 30 }], 12_000);
    expect('picture' in small && small.picture.bytes.byteLength).toBeLessThan(noisy.bytes.byteLength);
  });

  it('moves saved marks with a turn and a flip, and gives up on an odd angle', () => {
    const marks: Markup = { width: 200, height: 100, shapes: [{ id: 'p', kind: 'pin', points: [[0.1, 0.2]] }] };
    expect(moveMarkup(marks, [{ kind: 'turn', quarters: 1 }])).toMatchObject({ width: 100, height: 200, shapes: [{ points: [[0.8, 0.1]] }] });
    expect(moveMarkup(marks, [{ kind: 'flip', direction: 'vertical' }])?.shapes[0]?.points).toEqual([[0.1, 0.8]]);
    expect(moveMarkup(marks, [{ kind: 'lost' }])).toBeUndefined();
  });
});
