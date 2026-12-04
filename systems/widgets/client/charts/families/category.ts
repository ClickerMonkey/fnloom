/**
 * Measures per category: bars, stacked, 100% stacked, horizontal, stacked horizontal, bars with values (`bar`), line,
 * smooth line and area (`line`), radar (`radar`), polar and radial bars (`bar` on `polar`), pictorial bars
 * (`pictorialBar`), lollipops (`bar` stems with `scatter` heads), a waterfall (stacked `bar` over an invisible base), a
 * pareto (sorted `bar` with a cumulative-share `line` on a second axis) and bars with a line (the first measure as bars,
 * the rest as lines). Many categories zoom (pinch on a phone).
 */
import type { BarSeriesOption, LineSeriesOption, PictorialBarSeriesOption, ScatterSeriesOption } from 'echarts/charts';
import { legend, plotGrid, SMOOTH, tooltip, zoom, type ChartBuilder, type ChartClick, type ChartInput, type ChartValue } from '../chart-data.ts';
import { asPercent, wide, type Wide } from './wide.ts';

/** Past this many categories the axis zooms instead of squeezing every label in. */
export const CATEGORY_ZOOM_AFTER = 20;

/** A cell as a number for maths (empty is 0). */
function num(value: ChartValue | undefined): number {
  return typeof value === 'number' ? value : 0;
}

/**
 * A waterfall's bars: each value as a step from the running total before it, on an invisible base (`base` is where the
 * step starts, `rise` and `fall` its height), and a final total bar.
 */
export function waterfallSteps(values: readonly number[]): { readonly base: number[]; readonly rise: (number | null)[]; readonly fall: (number | null)[]; readonly total: number } {
  const base: number[] = []; const rise: (number | null)[] = []; const fall: (number | null)[] = [];
  let running = 0;
  for (const value of values) {
    const next = running + value;
    base.push(Math.min(running, next));
    rise.push(value >= 0 ? value : null);
    fall.push(value < 0 ? -value : null);
    running = next;
  }
  return { base, rise, fall, total: running };
}

/** A pareto's order and running share: the categories largest first, and each one's cumulative percentage of the total. */
export function paretoOf(values: readonly number[]): { readonly order: number[]; readonly share: number[] } {
  const order = values.map((_, i) => i).sort((a, b) => (values[b] ?? 0) - (values[a] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  let running = 0;
  const share = order.map((i) => { running += values[i] ?? 0; return total === 0 ? 0 : (running / total) * 100; });
  return { order, share };
}

/** The largest total of one category's values (its stacked bar's length), at least 1. */
function radialMax(source: readonly (readonly ChartValue[])[]): number {
  return Math.max(1, ...source.map((row) => row.slice(1).reduce<number>((sum, value) => sum + Math.abs(num(value)), 0)));
}

/** The category and value axes, swapped for horizontal styles (categories read top to bottom). */
function axes(input: ChartInput, count: number, horizontal: boolean, percent = false): { xAxis: object; yAxis: object } {
  const categoryAxis = { type: 'category' as const, axisLabel: { hideOverlap: true, ...(horizontal ? {} : { rotate: input.phone && count > 6 ? 30 : 0 }) } };
  const valueAxis = { type: 'value' as const, ...(percent ? { max: 100, axisLabel: { formatter: '{value}%' } } : {}) };
  return horizontal ? { xAxis: valueAxis, yAxis: { ...categoryAxis, inverse: true } } : { xAxis: categoryAxis, yAxis: valueAxis };
}

/** A waterfall: a step per category from the running total, rises and falls in the theme's colours, then the total. */
function waterfall(input: ChartInput, data: Wide): ReturnType<ChartBuilder> {
  const keys = data.source.map((row) => String(row[0] ?? ''));
  const steps = waterfallSteps(data.source.map((row) => num(row[1])));
  const name = data.names[0] ?? '';
  const total = 'Total';
  const stack = { stack: 'steps', barMaxWidth: 40 } as const;
  return {
    option: {
      // per bar, so the invisible base never shows in a tooltip
      tooltip: tooltip('item'), legend: legend(false), grid: plotGrid(8),
      xAxis: { type: 'category', data: [...keys, total], axisLabel: { hideOverlap: true, rotate: input.phone && keys.length > 6 ? 30 : 0 } }, yAxis: { type: 'value' },
      series: [
        { ...stack, type: 'bar', name: 'base', data: [...steps.base, 0], itemStyle: { color: 'transparent' }, tooltip: { show: false }, silent: true },
        { ...stack, type: 'bar', name, data: [...steps.rise, steps.total >= 0 ? steps.total : null], itemStyle: { color: input.palette.up, borderRadius: 2 } },
        { ...stack, type: 'bar', name: `${name} (down)`, data: [...steps.fall, steps.total < 0 ? -steps.total : null], itemStyle: { color: input.palette.down, borderRadius: 2 } },
      ],
    },
    rowOf: (click) => (click.dataIndex === undefined || click.dataIndex >= keys.length || (click.seriesIndex ?? 0) === 0 ? undefined : data.rowAt(click.dataIndex, 0)),
    points: keys.length + 1,
  };
}

/** A pareto: bars largest first, with the running share of the total as a line on a 0–100% axis. */
function pareto(input: ChartInput, data: Wide): ReturnType<ChartBuilder> {
  const values = data.source.map((row) => num(row[1]));
  const { order, share } = paretoOf(values);
  const keys = order.map((i) => String(data.source[i]?.[0] ?? ''));
  return {
    option: {
      tooltip: tooltip('axis'), legend: legend(true), grid: plotGrid(36),
      xAxis: { type: 'category', data: keys, axisLabel: { hideOverlap: true, rotate: input.phone && keys.length > 6 ? 30 : 0 } },
      yAxis: [{ type: 'value' }, { type: 'value', max: 100, axisLabel: { formatter: '{value}%' }, splitLine: { show: false } }],
      series: [
        { type: 'bar', name: data.names[0] ?? '', data: order.map((i) => values[i] ?? 0), barMaxWidth: 36, itemStyle: { borderRadius: 3 } },
        { type: 'line', name: 'Cumulative %', yAxisIndex: 1, data: share.map((s) => Math.round(s * 10) / 10), symbolSize: 6, itemStyle: { color: input.palette.series[1] ?? input.palette.text } },
      ],
    },
    rowOf: (click) => (click.dataIndex === undefined || (click.seriesIndex ?? 0) !== 0 ? undefined : data.rowAt(order[click.dataIndex] ?? -1, 0)),
    points: keys.length * 2,
  };
}

export const category: ChartBuilder = (input) => {
  const data = wide(input, 'x');
  const percent = input.style === 'percent';
  const source = percent ? asPercent(data.source) : data.source;
  const dims = ['key', ...data.names.map((_, i) => `s${String(i)}`)];
  const many = data.names.length > 1;
  const rowOf = (click: ChartClick): number | undefined => (click.dataIndex === undefined ? undefined : data.rowAt(click.dataIndex, click.seriesIndex ?? 0));
  const points = source.length * data.names.length;

  if (input.style === 'waterfall') { return waterfall(input, data); }
  if (input.style === 'pareto') { return pareto(input, data); }

  if (input.style === 'radar') {
    const max = Math.max(0, ...source.flatMap((row) => row.slice(1).map((value) => (typeof value === 'number' ? value : 0))));
    return {
      option: {
        tooltip: tooltip('item'), legend: legend(many),
        radar: { indicator: source.map((row) => ({ name: String(row[0] ?? ''), max: max === 0 ? 1 : max })), radius: input.phone ? '58%' : '66%', center: ['50%', '48%'] },
        series: [{ type: 'radar', data: data.names.map((name, s) => ({ name, value: source.map((row) => (typeof row[s + 1] === 'number' ? Number(row[s + 1]) : 0)) })), areaStyle: { opacity: 0.12 } }],
      },
      points,
    };
  }

  const dataset = { dimensions: dims, source };
  if (input.style === 'polar' || input.style === 'radial') {
    // polar: categories round the circle, bars outwards; radial: categories as rings, bars round the circle
    const radial = input.style === 'radial';
    return {
      option: {
        dataset, tooltip: tooltip('item'), legend: legend(many), polar: { radius: radial ? ['16%', '76%'] : ['12%', '72%'], center: ['50%', many ? '46%' : '50%'] },
        // radial: the largest total takes three quarters of the circle, so each ring's name at its start stays clear of the others' ends
        angleAxis: radial ? { type: 'value', startAngle: 90, max: radialMax(source) * 4 / 3, splitLine: { show: false }, axisLabel: { show: false }, axisTick: { show: false }, axisLine: { show: false } } : { type: 'category' },
        radiusAxis: radial ? { type: 'category', z: 10, axisLabel: { interval: 0, fontSize: input.phone ? 10 : 12, color: input.palette.text }, axisTick: { show: false }, axisLine: { show: false } } : { type: 'value' },
        series: data.names.map((name, s) => ({
          type: 'bar' as const, name, coordinateSystem: 'polar' as const, stack: 'total', ...(radial ? { roundCap: true, barWidth: '60%' } : {}),
          encode: radial ? { radius: 'key', angle: dims[s + 1] ?? 's0' } : { angle: 'key', radius: dims[s + 1] ?? 's0' },
        })),
      },
      rowOf, points,
    };
  }

  const horizontal = input.style === 'horizontal' || input.style === 'stacked-horizontal';
  const stacked = input.style === 'stacked' || input.style === 'stacked-horizontal' || percent;
  const series = data.names.flatMap((name, s): (BarSeriesOption | LineSeriesOption | PictorialBarSeriesOption | ScatterSeriesOption)[] => {
    const value = dims[s + 1] ?? 's0';
    const encode = horizontal ? { y: 'key', x: value } : { x: 'key', y: value };
    switch (input.style) {
      case 'line': case 'area': case 'smooth':
        return [{ type: 'line', name, encode, showSymbol: source.length <= 30, ...(input.style === 'area' ? { areaStyle: { opacity: 0.16 } } : {}), ...(input.style === 'smooth' ? SMOOTH : {}) }];
      case 'pictorial':
        // a pictorial bar overlaps the one before it by default (barGap -100%): each series takes its own slot instead
        return [{ type: 'pictorialBar', name, encode, symbol: 'roundRect', symbolRepeat: true, symbolSize: ['80%', 6], symbolMargin: 2, barGap: '12%', barCategoryGap: many ? '28%' : '40%' }];
      case 'lollipop': {
        const color = input.palette.series[s % input.palette.series.length] ?? input.palette.text;
        return [
          { type: 'bar', name, encode, barWidth: 2, itemStyle: { color }, tooltip: { show: false } },
          { type: 'scatter', name, encode, symbolSize: 12, itemStyle: { color }, z: 3 },
        ];
      }
      case 'mixed':
        return [s === 0
          ? { type: 'bar', name, encode, barMaxWidth: 36, itemStyle: { borderRadius: 3 } }
          : { type: 'line', name, encode, yAxisIndex: 1, showSymbol: source.length <= 30, ...SMOOTH }];
      default:
        return [{
          type: 'bar', name, encode, ...(stacked ? { stack: 'total' } : {}), barMaxWidth: 36, itemStyle: { borderRadius: stacked ? 0 : 3 },
          ...(input.style === 'labels' ? { label: { show: true, position: horizontal ? 'right' as const : 'top' as const, color: input.palette.text, fontSize: 11 } } : {}),
        }];
    }
  });
  const zoomed = source.length > CATEGORY_ZOOM_AFTER;
  const legendRoom = many ? 28 : 0;
  const { xAxis, yAxis } = axes(input, source.length, horizontal, percent);
  const lollipop = input.style === 'lollipop';
  return {
    option: {
      dataset, tooltip: tooltip(lollipop ? 'item' : 'axis'), legend: legend(many && !lollipop), grid: plotGrid(legendRoom + (zoomed && !input.phone && !horizontal ? 36 : 8)),
      xAxis, yAxis: input.style === 'mixed' ? [yAxis, { type: 'value', splitLine: { show: false } }] : yAxis,
      ...(zoomed ? { dataZoom: zoom(input.phone, horizontal ? { yAxisIndex: [0] } : { xAxisIndex: [0] }) } : {}),
      series,
    },
    rowOf: lollipop ? (click) => (click.dataIndex === undefined ? undefined : data.rowAt(click.dataIndex, 0)) : rowOf, points,
  };
};
