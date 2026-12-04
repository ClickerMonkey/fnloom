/**
 * How numbers spread: points and bubbles (`scatter`), rippling points (`effectScatter`), points with a least-squares
 * trend line and points split into quadrants at the means (`scatter` with a `line` or `markLine`), a strip plot (points
 * per group along one axis), a histogram (`bar` over bins), box plots (`boxplot`, quartiles from ECharts' `boxplot`
 * transform), a density curve and the cumulative share (`line`), and parallel axes (`parallel`). A group column makes a
 * series per group. Histogram, box plot, density and cumulative share are whole-result styles (ranking hides them
 * otherwise).
 */
import type { EffectScatterSeriesOption, LineSeriesOption, ScatterSeriesOption } from 'echarts/charts';
import { bound, boundAll, dimension, labelOf, legend, needed, numberOf, plotGrid, SMOOTH, splitRows, tooltip, type ChartBuilder, type ChartInput, type RowGroup } from '../chart-data.ts';
import { density, ecdf, histogram, jitter, linearFit } from '../maths.ts';

/** The smallest and largest bubble, in pixels. */
const BUBBLE = { min: 6, max: 36 } as const;

/** The rows by the group column, or every row as one group. */
function groupsOf(input: ChartInput): RowGroup[] {
  const group = bound(input, 'group');
  return group === undefined ? [{ key: null, rows: input.table.rows.map((_, i) => i) }] : splitRows(input.table, group.index);
}

export const distribution: ChartBuilder = (input) => {
  const x = needed(input, 'x');
  const groups = groupsOf(input);
  const named = bound(input, 'group') !== undefined;
  const values = (rows: readonly number[], index: number): number[] => rows.flatMap((at) => { const v = numberOf(input.table.rows[at]?.[index]); return v === null ? [] : [v]; });
  const nameOf = (group: RowGroup): string => (named ? labelOf(group.key) : x.label);
  const valueAxis = { type: 'value' as const, name: x.label, nameLocation: 'middle' as const, nameGap: 28, scale: true };

  if (input.style === 'histogram') {
    const bins = histogram(values(input.table.rows.map((_, i) => i), x.index));
    return {
      option: {
        tooltip: tooltip('axis'), grid: plotGrid(8),
        dataset: { dimensions: ['bin', 'count'], source: bins.map((bin) => [`${bin.from.toLocaleString()}–${bin.to.toLocaleString()}`, bin.count]) },
        xAxis: { type: 'category', name: x.label, nameLocation: 'middle', nameGap: 28, axisLabel: { hideOverlap: true } }, yAxis: { type: 'value', minInterval: 1 },
        series: [{ type: 'bar', encode: { x: 'bin', y: 'count' }, barCategoryGap: '2%' }],
      },
      points: bins.length,
    };
  }

  if (input.style === 'boxplot') {
    const samples = groups.map((group) => values(group.rows, x.index));
    const names = groups.map(nameOf);
    return {
      option: {
        tooltip: tooltip('item'), grid: plotGrid(8),
        dataset: [
          { source: samples },
          { fromDatasetIndex: 0, transform: { type: 'boxplot', config: { itemNameFormatter: (params: { value: number }) => names[params.value] ?? '' } } },
          { fromDatasetIndex: 1, fromTransformResult: 1 },
        ],
        xAxis: { type: 'category', axisLabel: { hideOverlap: true } }, yAxis: { type: 'value', name: x.label },
        series: [{ type: 'boxplot', datasetIndex: 1, itemStyle: { color: input.palette.surface, borderColor: input.palette.series[0] ?? input.palette.text } }, { type: 'scatter', datasetIndex: 2, symbolSize: 6 }],
      },
      points: samples.reduce((sum, list) => sum + list.length, 0),
    };
  }

  if (input.style === 'density' || input.style === 'ecdf') {
    const curves = groups.map((group) => {
      const sample = values(group.rows, x.index);
      return input.style === 'density' ? density(sample) : ecdf(sample);
    });
    const share = input.style === 'ecdf';
    return {
      option: {
        tooltip: { ...tooltip('axis'), axisPointer: { type: 'line' } }, legend: legend(named), grid: plotGrid(named ? 36 : 8),
        xAxis: valueAxis, yAxis: share ? { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } } : { type: 'value', axisLabel: { show: false }, splitLine: { show: false } },
        series: groups.map((group, g): LineSeriesOption => ({
          type: 'line', name: nameOf(group), data: (curves[g] ?? []).map((point) => [point.x, share ? Math.round(point.y * 1000) / 10 : point.y]),
          showSymbol: false, ...(share ? {} : SMOOTH), ...(share ? { step: 'end' as const } : { areaStyle: { opacity: 0.14 } }),
        })),
      },
      points: curves.reduce((sum, curve) => sum + curve.length, 0),
    };
  }

  if (input.style === 'strip') {
    // each group on its own row, its values along the axis, nudged up and down (the same way every time) so equal values don't hide each other
    const names = groups.map(nameOf);
    const drawn = groups.map((group) => group.rows.filter((at) => numberOf(input.table.rows[at]?.[x.index]) !== null));
    return {
      option: {
        tooltip: tooltip('item'), grid: plotGrid(8),
        xAxis: valueAxis,
        // a row per group; each point nudged up or down within its row (the same way every draw)
        yAxis: { type: 'category', data: names, inverse: true, axisTick: { show: false }, axisLabel: { width: input.phone ? 80 : 140, overflow: 'truncate' } },
        series: drawn.map((rows, g): ScatterSeriesOption => ({
          type: 'scatter', name: names[g] ?? '', symbolSize: 8, itemStyle: { opacity: 0.7 },
          data: rows.map((at, i) => ({ value: [numberOf(input.table.rows[at]?.[x.index]) ?? 0, names[g] ?? ''], symbolOffset: [0, Math.round(jitter(i) * 24)] })),
        })),
      },
      rowOf: (click) => (click.dataIndex === undefined ? undefined : drawn[click.seriesIndex ?? 0]?.[click.dataIndex]),
      points: input.table.rows.length,
    };
  }

  if (input.style === 'parallel') {
    const axes = [x, needed(input, 'y'), ...boundAll(input, 'dims')];
    return {
      option: {
        tooltip: tooltip('item'), legend: legend(named),
        parallel: { left: 24, right: 32, top: 24, bottom: named ? 40 : 16 },
        parallelAxis: axes.map((axis, dim) => ({ dim, name: axis.label, nameTextStyle: { color: input.palette.muted } })),
        series: groups.map((group) => ({
          type: 'parallel' as const, name: labelOf(group.key), lineStyle: { width: 1, opacity: 0.5 },
          data: group.rows.map((at) => axes.map((axis) => numberOf(input.table.rows[at]?.[axis.index]) ?? 0)),
        })),
      },
      rowOf: (click) => (click.dataIndex === undefined ? undefined : groups[click.seriesIndex ?? 0]?.rows[click.dataIndex]),
      points: input.table.rows.length,
    };
  }

  const y = needed(input, 'y');
  const size = input.style === 'bubble' ? bound(input, 'size') : undefined;
  const low = typeof size?.facts?.min === 'number' ? size.facts.min : 0;
  const high = typeof size?.facts?.max === 'number' ? size.facts.max : 1;
  const symbolSize = (value: readonly (number | null)[]): number => {
    const v = value[2] ?? low;
    return high === low ? (BUBBLE.min + BUBBLE.max) / 2 : BUBBLE.min + ((v - low) / (high - low)) * (BUBBLE.max - BUBBLE.min);
  };
  const pairs = input.table.rows.flatMap((row) => { const a = numberOf(row[x.index]); const b = numberOf(row[y.index]); return a === null || b === null ? [] : [{ x: a, y: b }]; });
  const series: (ScatterSeriesOption | EffectScatterSeriesOption | LineSeriesOption)[] = groups.map((group, g): ScatterSeriesOption | EffectScatterSeriesOption => {
    const common = {
      name: named ? labelOf(group.key) : y.label, datasetIndex: g, encode: { x: 'x', y: 'y', tooltip: size === undefined ? ['x', 'y'] : ['x', 'y', 'size'] },
      ...(size === undefined ? { symbolSize: 8 } : { symbolSize }), itemStyle: { opacity: size === undefined ? 0.85 : 0.6 },
    };
    if (input.style === 'quadrants' && g === 0 && pairs.length > 0) {
      const mean = (pick: (p: { x: number; y: number }) => number): number => pairs.reduce((sum, p) => sum + pick(p), 0) / pairs.length;
      return {
        ...common, type: 'scatter',
        markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: input.palette.muted, type: 'dashed' }, data: [{ xAxis: mean((p) => p.x) }, { yAxis: mean((p) => p.y) }] },
      };
    }
    return input.style === 'ripple' ? { ...common, type: 'effectScatter', rippleEffect: { scale: 2.5 } } : { ...common, type: 'scatter' };
  });
  const fit = input.style === 'trend' ? linearFit(pairs) : undefined;
  if (fit !== undefined) {
    series.push({
      type: 'line', name: 'Trend', data: fit.points.map((p) => [p.x, p.y]), showSymbol: false, silent: true,
      lineStyle: { color: input.palette.text, width: 1.5, type: 'dashed' }, itemStyle: { color: input.palette.text }, tooltip: { show: false }, z: 4,
    });
  }
  return {
    option: {
      tooltip: tooltip('item'), legend: legend(named || fit !== undefined), grid: plotGrid(named || fit !== undefined ? 36 : 8),
      dataset: groups.map((group) => ({
        dimensions: [dimension(x, 'x'), dimension(y, 'y'), ...(size === undefined ? [] : [dimension(size, 'size')])],
        source: group.rows.map((at) => { const row = input.table.rows[at] ?? []; return [numberOf(row[x.index]), numberOf(row[y.index]), ...(size === undefined ? [] : [numberOf(row[size.index])])]; }),
      })),
      xAxis: valueAxis, yAxis: { type: 'value', name: y.label, scale: true },
      series,
    },
    rowOf: (click) => (click.dataIndex === undefined || (click.seriesIndex ?? 0) >= groups.length ? undefined : groups[click.seriesIndex ?? 0]?.rows[click.dataIndex]),
    points: input.table.rows.length,
  };
};
