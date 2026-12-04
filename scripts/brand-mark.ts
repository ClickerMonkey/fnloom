/**
 * `npm run brand:mark`: draws fnloom's mark — a script "fn" written as one thread woven through four wavy loom threads
 * that fade out at their ends — and writes every copy of it, so the mark has one source:
 *
 *   packages/web/src/app/mark.ts        MARK_INNER (the drawing, 32×32 units) for the app's brand and the tab icon
 *   packages/web/public/favicon.svg     the mark on its rounded tile (first paint, pushes, the PNG icons' source)
 *   packages/web/public/offline.html    the inline copy between its `mark:start` / `mark:end` comments
 *   packages/desktop/build/mark.svg     the desktop app's icon source (`npm run icons` draws the PNGs from it)
 *   packages/desktop/build/tray-template.svg  the macOS menu bar icon: "fn" alone, black (macOS tints it)
 *
 * No ids (no gradients or clip paths), so the drawing can be inlined any number of times on one page: the fading
 * thread ends are short segments of falling opacity, and the places where a loom thread passes over the "fn" are
 * drawn as their own short pieces on top. Then run `npm run app:images` (web PNGs) and `npm run icons` (desktop PNGs).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const ACCENT = '#5b5bd6';
const THREAD = '#a9a9ee';
const INK = '#ffffff';

// Drawn on a 1024 grid, shifted left 23 to centre the "fn", then scaled to the 32-unit viewBox.
const F = 'M250 760 C330 760 360 700 370 600 L395 350 C405 260 470 230 540 250';
const BAR = 'M170 470 H470';
const N = 'M580 760 V520 C580 450 630 420 685 420 C745 420 785 455 785 530 V700 C785 745 810 770 860 770';
const WARP = [262, 480, 682, 900];
const TOP = 90;
const BOTTOM = 934;
const AMP = 12;
const WAVE = 320;
/** Where a loom thread passes over the "fn": [thread index, y]. */
const OVER: ReadonlyArray<readonly [number, number]> = [[0, 470], [2, 421]];

const xAt = (i: number, y: number): number => (WARP[i] ?? 0) + AMP * Math.sin(i * 1.9 + ((y - TOP) / WAVE) * 2 * Math.PI);
const r = (n: number): number => Math.round(n);
function wave(i: number, y1: number, y2: number): string {
  let d = `M${r(xAt(i, y1))} ${String(y1)}`;
  for (let y = y1 + 16; y <= y2; y += 16) d += ` L${r(xAt(i, y))} ${y}`;
  if ((y2 - y1) % 16 !== 0) d += ` L${r(xAt(i, y2))} ${String(y2)}`;
  return d;
}
const line = (d: string, stroke: string, width: number, extra = '', cap = 'round'): string => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="${cap}" stroke-linejoin="round"${extra}/>`;

/** `a` blended toward `b` by `t` (0–1), as a hex colour. */
function mix(a: string, b: string, t: number): string {
  const channel = (hex: string, k: number): number => parseInt(hex.slice(1 + 2 * k, 3 + 2 * k), 16);
  return '#' + [0, 1, 2].map((k) => Math.round(channel(a, k) + (channel(b, k) - channel(a, k)) * t).toString(16).padStart(2, '0')).join('');
}

/**
 * One loom thread: solid in the middle, fading into the tile over its last third or so at each end. The fade is
 * opaque steps of the thread blended toward the tile colour (overlapping see-through steps would show seams).
 */
function thread(i: number): string {
  const fade = (BOTTOM - TOP) * 0.3;
  const steps = 16;
  let out = '';
  for (let s = 0; s < steps; s++) {
    const colour = mix(ACCENT, THREAD, ((s + 1) / (steps + 1)) ** 0.6);
    const a = Math.round(TOP + (fade / steps) * s);
    const b = Math.round(BOTTOM - (fade / steps) * s);
    const span = Math.round(fade / steps) + 2;
    out += line(wave(i, a, a + span), colour, 22, '', 'butt') + line(wave(i, b - span, b), colour, 22, '', 'butt');
  }
  return out + line(wave(i, Math.round(TOP + fade), Math.round(BOTTOM - fade)), THREAD, 22);
}

/** A loom thread passing over the "fn" at y: a gap of tile colour, then the thread. */
function over([i, y]: readonly [number, number]): string {
  const h = 56;
  return `<path d="${wave(i, y - h, y + h)}" fill="none" stroke="${ACCENT}" stroke-width="50"/>`
    + `<path d="${wave(i, y - h - 6, y + h + 6)}" fill="none" stroke="${THREAD}" stroke-width="22"/>`;
}

const fn = (ink: string, width = 80): string => [F, BAR, N].map((d) => line(d, ink, width)).join('');
const drawing = WARP.map((_, i) => thread(i)).join('') + fn(INK) + OVER.map(over).join('');
const inner = `<g transform="scale(0.03125) translate(-23 0)">${drawing}</g>`;
const tile = `<rect width="32" height="32" rx="7" fill="${ACCENT}"/>`;
const svg = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>\n`;

// The menu bar icon: "fn" only, heavier, filling the square, black.
const template = svg(`<g transform="scale(0.03125) translate(-40 0) translate(512 512) scale(1.22) translate(-512 -512)">${fn('#000', 104)}</g>`);

const write = (path: string, text: string): void => { writeFileSync(join(root, path), text); console.info('brand.mark.written', path); };
write('packages/web/public/favicon.svg', svg(tile + inner));
write('packages/desktop/build/mark.svg', svg(tile + inner));
write('packages/desktop/build/tray-template.svg', template);
write('packages/web/src/app/mark.ts', [
  '// Generated by `npm run brand:mark` (scripts/brand-mark.ts): edit that, not this.',
  '/** The mark\'s colours: the tile, its loom threads and the "fn". */',
  `export const MARK_COLORS = { accent: '${ACCENT}', thread: '${THREAD}', ink: '${INK}' } as const;`,
  '/** The mark\'s drawing in a 32×32 viewBox, without its tile: id-free, so it can be inlined any number of times. */',
  `export const MARK_INNER = '${inner}';`,
  '',
].join('\n'));

const offlinePath = 'packages/web/public/offline.html';
const offline = readFileSync(join(root, offlinePath), 'utf8');
const marked = /<!-- mark:start -->[\s\S]*?<!-- mark:end -->/;
if (!marked.test(offline)) throw new Error(`${offlinePath} has no <!-- mark:start --> … <!-- mark:end --> around its mark`);
write(offlinePath, offline.replace(marked, `<!-- mark:start --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="64" height="64" aria-hidden="true">${tile}${inner}</svg><!-- mark:end -->`));
