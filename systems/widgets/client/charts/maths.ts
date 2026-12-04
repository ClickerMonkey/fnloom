/**
 * The browser maths over rows (charts-browser-math: only over a whole result; ranking hides the styles that need it
 * otherwise, and the authoring agent writes an aggregate query instead): a histogram's bins, a part-to-whole's
 * "Other" slice, and the samples a box plot's quartiles are taken from (ECharts' `boxplot` transform takes the
 * quartiles itself).
 */
import { PART_TO_WHOLE_MAX_SLICES } from '../../shared/charts.ts';
import type { ChartValue } from './chart-data.ts';

/** The most bins a histogram draws. */
export const HISTOGRAM_MAX_BINS = 30;

/** One bin: its range (from inclusive, to exclusive but for the last) and how many values fall in it. */
export interface Bin {
  readonly from: number;
  readonly to: number;
  readonly count: number;
}

/** A readable step near `raw` (1, 2 or 5 times a power of ten), so bin edges are round numbers. */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

/** Bins over numbers (Sturges' count, rounded edges); one bin when every value is the same, none for no values. */
export function histogram(values: readonly number[]): Bin[] {
  if (values.length === 0) { return []; }
  const min = Math.min(...values); const max = Math.max(...values);
  if (min === max) { return [{ from: min, to: max, count: values.length }]; }
  const count = Math.min(HISTOGRAM_MAX_BINS, Math.ceil(Math.log2(values.length)) + 1);
  const step = niceStep((max - min) / count);
  const start = Math.floor(min / step) * step;
  const bins = Math.max(1, Math.ceil((max - start) / step + 1e-9));
  const counts = Array.from({ length: bins }, () => 0);
  for (const value of values) {
    const at = Math.min(bins - 1, Math.floor((value - start) / step));
    counts[at] = (counts[at] ?? 0) + 1;
  }
  return counts.map((n, i) => ({ from: start + i * step, to: start + (i + 1) * step, count: n }));
}

/** One slice of a part-to-whole: its name, size, and the row it came from (none for "Other"). */
export interface Slice {
  readonly name: ChartValue;
  readonly value: number;
  readonly row: number | undefined;
}

/** The label of the slice the smallest ones fold into. */
export const OTHER_SLICE = 'Other';

/**
 * Slices largest first, the smallest folded into one "Other" when there are more than `max` (`size: 'partition'`).
 * Rows without a size are left out.
 */
export function foldSlices(slices: readonly Slice[], max = PART_TO_WHOLE_MAX_SLICES): Slice[] {
  const sorted = [...slices].sort((a, b) => b.value - a.value);
  if (sorted.length <= max) { return sorted; }
  const kept = sorted.slice(0, max - 1);
  const rest = sorted.slice(max - 1).reduce((sum, slice) => sum + slice.value, 0);
  return [...kept, { name: OTHER_SLICE, value: rest, row: undefined }];
}

/** One point of a curve. */
export interface CurvePoint {
  readonly x: number;
  readonly y: number;
}

/** How many points a density curve is drawn with. */
export const DENSITY_POINTS = 60;

/**
 * A kernel density estimate of numbers (Gaussian kernel, Silverman's bandwidth), from a little below the smallest to
 * a little above the largest: the smooth shape of how they spread. Empty for no values; a single spike's width for one.
 */
export function density(values: readonly number[], points = DENSITY_POINTS): CurvePoint[] {
  if (values.length === 0) { return []; }
  const n = values.length;
  const mean = values.reduce((sum, v) => sum + v, 0) / n;
  const sd = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / Math.max(1, n - 1));
  const min = Math.min(...values); const max = Math.max(...values);
  const spread = sd > 0 ? sd : Math.max(1, Math.abs(mean) * 0.1);
  const bandwidth = 1.06 * spread * n ** -0.2;
  const from = min - 3 * bandwidth; const to = max + 3 * bandwidth;
  const step = (to - from) / (points - 1);
  const scale = 1 / (n * bandwidth * Math.sqrt(2 * Math.PI));
  return Array.from({ length: points }, (_, i) => {
    const x = from + i * step;
    const y = values.reduce((sum, v) => sum + Math.exp(-0.5 * ((x - v) / bandwidth) ** 2), 0) * scale;
    return { x, y };
  });
}

/** The empirical cumulative share: each distinct value, and the share (0 to 1) of values at or below it. */
export function ecdf(values: readonly number[]): CurvePoint[] {
  const sorted = [...values].sort((a, b) => a - b);
  const points: CurvePoint[] = [];
  sorted.forEach((x, i) => {
    const share = (i + 1) / sorted.length;
    if (points.at(-1)?.x === x) { points[points.length - 1] = { x, y: share }; } else { points.push({ x, y: share }); }
  });
  return points;
}

/**
 * The least-squares line through points, as its two ends over the points' x range, with its slope and intercept;
 * `undefined` for fewer than two points or when every x is the same.
 */
export function linearFit(pairs: readonly CurvePoint[]): { readonly slope: number; readonly intercept: number; readonly points: readonly [CurvePoint, CurvePoint] } | undefined {
  if (pairs.length < 2) { return undefined; }
  const n = pairs.length;
  const mx = pairs.reduce((sum, p) => sum + p.x, 0) / n; const my = pairs.reduce((sum, p) => sum + p.y, 0) / n;
  const sxx = pairs.reduce((sum, p) => sum + (p.x - mx) ** 2, 0);
  if (sxx === 0) { return undefined; }
  const slope = pairs.reduce((sum, p) => sum + (p.x - mx) * (p.y - my), 0) / sxx;
  const intercept = my - slope * mx;
  const xs = pairs.map((p) => p.x);
  const lo = Math.min(...xs); const hi = Math.max(...xs);
  return { slope, intercept, points: [{ x: lo, y: intercept + slope * lo }, { x: hi, y: intercept + slope * hi }] };
}

/** A fixed nudge in -0.5 … 0.5 for the `i`th point (the same every draw), so points with equal values don't sit on each other. */
export function jitter(i: number): number {
  const s = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return s - Math.floor(s) - 0.5;
}

/** The mean of each window of `size` values ending at each index (`null` until a window is full or while it holds an empty value). */
export function movingAverage(values: readonly (number | null)[], size: number): (number | null)[] {
  return values.map((_, i) => {
    if (i + 1 < size) { return null; }
    const window = values.slice(i + 1 - size, i + 1);
    if (window.some((v) => v === null)) { return null; }
    return window.reduce<number>((sum, v) => sum + (v ?? 0), 0) / size;
  });
}
