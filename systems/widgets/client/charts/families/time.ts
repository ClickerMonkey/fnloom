/**
 * Measures over time: line, smooth, area, stacked area, 100% area, step, running total, highs and lows (marked) and a
 * range band between two measures (`line`), bars and stacked bars (`bar`), points (`scatter`), bars with a line, and
 * stream (`themeRiver`), on a time axis that zooms (pinch on a phone, a slider on a wide screen); a zoom sets the
 * widget's from/to args. A day axis is drawn in UTC, so a date never shifts by the viewer's zone.
 */
import type { BarSeriesOption, LineSeriesOption, ScatterSeriesOption } from 'echarts/charts';
import { legend, needed, plotGrid, SMOOTH, tooltip, zoom, type ChartBuilder, type ChartValue } from '../chart-data.ts';
import { asPercent, wide } from './wide.ts';

/** Each series' running total down the rows (an empty cell adds nothing), the key kept. */
export function runningTotals(source: readonly (readonly ChartValue[])[]): ChartValue[][] {
  const sums: number[] = [];
  return source.map(([key = null, ...values]) => [key, ...values.map((value, s) => {
    sums[s] = (sums[s] ?? 0) + (typeof value === 'number' ? value : 0);
    return sums[s] ?? 0;
  })]);
}

/** A time value as milliseconds, for ordering; text that is not a time sorts last. */
function timeOf(value: ChartValue): number {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/**
 * A time axis's labels at each level: a new month or year names it, a day reads "Mar 3", and hours show only within
 * a day, so an axis never shows a bare day number.
 */
export const TIME_LABELS = {
  year: '{yyyy}', month: '{MMM} {yyyy}', day: '{MMM} {d}', hour: '{HH}:{mm}', minute: '{HH}:{mm}', second: '{HH}:{mm}:{ss}', millisecond: '{HH}:{mm}:{ss}',
} as const;

/**
 * The labels for an axis spanning a few months or less: every day reads "Mar 3" (a new year "Jan 1, 2026"), so the
 * first of a month or a year is still a date, not "Jan 2026" or "2026" beside "Jan 2".
 */
export const SHORT_TIME_LABELS = { ...TIME_LABELS, year: '{MMM} {d}, {yyyy}', month: '{MMM} {d}' } as const;

/**
 * A day as its UTC midnight in milliseconds; anything else as it is. ECharts reads a `YYYY-MM-DD` text as the
 * viewer's local midnight while a day axis labels in UTC, which drew every day hours off its tick.
 */
export function utcDay(value: ChartValue, day: boolean): ChartValue {
  if (!day || typeof value !== 'string') { return value; }
  const ms = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(ms) ? value : ms;
}

/** One day in milliseconds: a day axis never ticks finer than this. */
const DAY_MS = 86_400_000;

/** The longest span (about three months) the short labels are used for. */
const SHORT_SPAN_MS = 92 * DAY_MS;

/** The earliest and latest times an axis draws, and the smallest gap between two of them (0 for one time). */
export interface TimeExtent {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** The extent of some times (text that is not a time is skipped), or `undefined` when there are none. */
export function timeExtent(values: readonly ChartValue[]): TimeExtent | undefined {
  const times = [...new Set(values.map(timeOf).filter(Number.isFinite))].sort((a, b) => a - b);
  const [min] = times; const max = times.at(-1);
  if (min === undefined || max === undefined) { return undefined; }
  const step = times.slice(1).reduce((least, time, i) => Math.min(least, time - (times[i] ?? time)), Number.POSITIVE_INFINITY);
  return { min, max, step: Number.isFinite(step) ? step : 0 };
}

/** A time axis's options: its type, the finest tick, its ends and its labels. */
export interface TimeAxis {
  readonly type: 'time';
  readonly minInterval?: number;
  readonly min?: number;
  readonly max?: number;
  readonly axisLabel: { readonly hideOverlap: true; readonly formatter: typeof TIME_LABELS | typeof SHORT_TIME_LABELS };
}

/**
 * A time axis (an x axis, or a stream's single axis): labels per level, and on a day axis no tick finer than a day.
 * Given the data's extent, the axis ends exactly at the first and last times (ECharts' own rounded ends leave the first
 * one unlabelled), or, for bars (`padded`), half a step past each, so the end bars sit whole inside the plot.
 */
export function timeAxis(day: boolean, extent?: TimeExtent, padded = false): TimeAxis {
  const pad = extent === undefined || !padded ? 0 : (extent.step > 0 ? extent.step : day ? DAY_MS : 3_600_000) / 2;
  const short = extent !== undefined && extent.max - extent.min <= SHORT_SPAN_MS;
  return {
    type: 'time', ...(day ? { minInterval: DAY_MS } : {}),
    ...(extent === undefined ? {} : { min: extent.min - pad, max: extent.max + pad }),
    axisLabel: { hideOverlap: true, formatter: short ? SHORT_TIME_LABELS : TIME_LABELS },
  };
}

export const time: ChartBuilder = (input) => {
  const data = wide(input, 'x');
  const day = needed(input, 'x').facts?.day === true;
  const order = data.source.map((_, i) => i).sort((a, b) => timeOf(data.source[a]?.[0] ?? null) - timeOf(data.source[b]?.[0] ?? null));
  const sorted = order.map((i) => data.source[i] ?? []);
  const shaped = input.style === 'percent-area' ? asPercent(sorted) : input.style === 'cumulative' ? runningTotals(sorted) : sorted;
  const source = shaped.map(([key = null, ...values]) => [utcDay(key, day), ...values]);
  const many = data.names.length > 1;
  const range = { kind: 'time' as const, values: [], day };
  const points = source.length * data.names.length;
  const extent = timeExtent(source.map((row) => row[0] ?? null));
  // bars on a time axis are centred on their time: the axis runs half a step past each end so the first and last sit whole
  const bars = input.style === 'bar' || input.style === 'stacked-bar' || input.style === 'mixed';

  if (input.style === 'river') {
    const river = source.flatMap((row) => {
      const at = row[0];
      return at === undefined || at === null ? [] : data.names.map((name, s): [string | number, number, string] => [at, typeof row[s + 1] === 'number' ? Number(row[s + 1]) : 0, name]);
    });
    return {
      option: {
        useUTC: day, tooltip: { ...tooltip('axis'), axisPointer: { type: 'line' } }, legend: legend(true),
        singleAxis: { ...timeAxis(day, extent), top: 16, bottom: 48, left: 16, right: 16 },
        series: [{ type: 'themeRiver', data: river, label: { show: false } }],
      },
      range, points,
    };
  }

  if (input.style === 'band') {
    // the lower measure as a line, the gap to the upper stacked on it as a filled band, the upper as a dashed line
    const [low = '', high = ''] = data.names;
    const band = source.map((row) => [row[0] ?? null, row[1] ?? null, row[2] ?? null, typeof row[1] === 'number' && typeof row[2] === 'number' ? row[2] - row[1] : null]);
    const accent = input.palette.series[0] ?? input.palette.text;
    return {
      option: {
        useUTC: day, dataset: { dimensions: ['key', 'low', 'high', 'gap'], source: band }, tooltip: { ...tooltip('axis'), axisPointer: { type: 'line' } },
        // the band itself has no legend entry: it would read as a third measure
        legend: { show: true, type: 'scroll', bottom: 0, left: 'center', icon: 'roundRect', itemWidth: 12, itemHeight: 8, data: [low, high] },
        grid: plotGrid(28 + (input.phone ? 8 : 40)), xAxis: timeAxis(day, extent), yAxis: { type: 'value', scale: true }, dataZoom: zoom(input.phone, { xAxisIndex: [0] }),
        series: [
          { type: 'line', name: low, encode: { x: 'key', y: 'low' }, stack: 'band', showSymbol: false, lineStyle: { color: accent, width: 1.5 }, itemStyle: { color: accent } },
          { type: 'line', name: 'band', encode: { x: 'key', y: 'gap', tooltip: [] }, stack: 'band', showSymbol: false, lineStyle: { opacity: 0 }, areaStyle: { color: accent, opacity: 0.18 }, silent: true },
          { type: 'line', name: high, encode: { x: 'key', y: 'high' }, showSymbol: false, lineStyle: { color: accent, width: 1.5, type: 'dashed' }, itemStyle: { color: accent } },
        ],
      },
      rowOf: (click) => (click.dataIndex === undefined ? undefined : data.rowAt(order[click.dataIndex] ?? -1, 0)),
      range, points: source.length * 2,
    };
  }

  const dims = ['key', ...data.names.map((_, i) => `s${String(i)}`)];
  const stacked = input.style === 'stacked' || input.style === 'percent-area';
  const series = data.names.map((name, s): BarSeriesOption | LineSeriesOption | ScatterSeriesOption => {
    const encode = { x: 'key', y: dims[s + 1] ?? 's0' };
    if (input.style === 'bar' || input.style === 'stacked-bar' || (input.style === 'mixed' && s === 0)) {
      return { type: 'bar', name, encode, barMaxWidth: 24, ...(input.style === 'stacked-bar' ? { stack: 'total' } : {}) };
    }
    if (input.style === 'points') { return { type: 'scatter', name, encode, symbolSize: 7, itemStyle: { opacity: 0.85 } }; }
    return {
      type: 'line', name, encode, showSymbol: source.length <= 40, connectNulls: false,
      ...(input.style === 'smooth' || input.style === 'mixed' ? SMOOTH : {}), ...(input.style === 'step' ? { step: 'end' as const } : {}),
      ...(input.style === 'area' || stacked ? { areaStyle: { opacity: stacked ? 0.5 : 0.16 } } : {}), ...(stacked ? { stack: 'total' } : {}),
      ...(input.style === 'mixed' ? { yAxisIndex: 1 } : {}),
      ...(input.style === 'markers' ? {
        markPoint: { symbolSize: 40, label: { fontSize: 10 }, data: [{ type: 'max' as const, name: 'High' }, { type: 'min' as const, name: 'Low' }] },
        markLine: { symbol: 'none', label: { formatter: 'avg {c}', color: input.palette.muted, fontSize: 10 }, lineStyle: { type: 'dashed' as const }, data: [{ type: 'average' as const, name: 'Average' }] },
      } : {}),
    };
  });
  const percent = input.style === 'percent-area';
  return {
    option: {
      useUTC: day, dataset: { dimensions: dims, source }, tooltip: { ...tooltip('axis'), axisPointer: { type: 'line' } }, legend: legend(many),
      grid: plotGrid((many ? 28 : 0) + (input.phone ? 8 : 40)), xAxis: timeAxis(day, extent, bars),
      yAxis: input.style === 'mixed' ? [{ type: 'value' }, { type: 'value', splitLine: { show: false } }] : { type: 'value', ...(percent ? { max: 100, axisLabel: { formatter: '{value}%' } } : {}) },
      dataZoom: zoom(input.phone, { xAxisIndex: [0] }), series,
    },
    rowOf: (click) => (click.dataIndex === undefined ? undefined : data.rowAt(order[click.dataIndex] ?? -1, click.seriesIndex ?? 0)),
    range, points,
  };
};
