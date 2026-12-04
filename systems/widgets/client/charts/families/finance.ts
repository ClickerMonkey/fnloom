/**
 * Open, high, low and close per period: candles (`candlestick`), candles with volume bars in a second grid under them
 * (`bar`), candles with 5- and 20-period moving averages (`line`), OHLC bars (`custom`: a high–low stick with the open
 * ticked left and the close right) and the close alone (`line`); rises and falls in the theme's ok and danger colours.
 * The period axis zooms every grid; a zoom sets the widget's from/to args.
 */
import type { CustomSeriesRenderItem } from 'echarts';
import { chartValue, dimension, needed, numberOf, SMOOTH, tooltip, type ChartBuilder } from '../chart-data.ts';
import { movingAverage } from '../maths.ts';

/** The moving averages the "Candles and averages" style draws, in periods. */
export const AVERAGE_PERIODS = [5, 20] as const;

/** An OHLC bar: values are [index, open, close, low, high]; the stick runs low to high, the open ticks left, the close right. */
function ohlcBar(up: string, down: string): CustomSeriesRenderItem {
  return (_params, api) => {
    const at = api.value(0);
    const [open, close, low, high] = [api.value(1), api.value(2), api.value(3), api.value(4)].map(Number);
    const [x = 0, yHigh = 0] = api.coord([at, high ?? 0]);
    const [, yLow = 0] = api.coord([at, low ?? 0]);
    const [, yOpen = 0] = api.coord([at, open ?? 0]);
    const [, yClose = 0] = api.coord([at, close ?? 0]);
    const size = api.size?.([1, 0]);
    const tick = Math.max(3, Math.min(10, (Array.isArray(size) ? size[0] ?? 8 : 8) * 0.3));
    const stroke = (close ?? 0) >= (open ?? 0) ? up : down;
    const style = { stroke, lineWidth: 2 };
    return {
      type: 'group',
      children: [
        { type: 'line', shape: { x1: x, y1: yHigh, x2: x, y2: yLow }, style },
        { type: 'line', shape: { x1: x - tick, y1: yOpen, x2: x, y2: yOpen }, style },
        { type: 'line', shape: { x1: x, y1: yClose, x2: x + tick, y2: yClose }, style },
      ],
    };
  };
}

export const finance: ChartBuilder = (input) => {
  const x = needed(input, 'x');
  const columns = ['open', 'close', 'low', 'high'].map((channel) => needed(input, channel));
  const volume = input.style === 'volume' ? needed(input, 'volume') : undefined;
  const all = [x, ...columns, ...(volume === undefined ? [] : [volume])];
  const source = input.table.rows.map((row) => all.map((column) => chartValue(row[column.index])));
  const dims = all.map((column) => dimension(column));
  const periods = source.map((row) => row[0] ?? null);
  const axes = volume === undefined ? [0] : [0, 1];
  const zoomBottom = input.phone ? 0 : 28;
  const averages = input.style === 'averages';
  const legendRoom = averages ? 28 : 0;
  const { up, down } = input.palette;
  const [, closeColumn] = columns;
  const closes = input.table.rows.map((row) => (closeColumn === undefined ? null : numberOf(row[closeColumn.index])));

  const price = (() => {
    switch (input.style) {
      case 'close':
        return [{ type: 'line' as const, name: closeColumn?.label ?? 'Close', encode: { x: x.name, y: closeColumn?.name ?? '' }, showSymbol: source.length <= 40, areaStyle: { opacity: 0.12 } }];
      case 'ohlc':
        return [{
          type: 'custom' as const, name: x.label, renderItem: ohlcBar(up, down),
          data: input.table.rows.map((row, at) => [at, ...columns.map((column) => numberOf(row[column.index]))]), encode: { x: 0, y: [1, 2, 3, 4], tooltip: [1, 2, 3, 4] },
          dimensions: ['period', ...columns.map((column) => column.label)],
        }];
      default:
        return [
          { type: 'candlestick' as const, name: x.label, encode: { x: x.name, y: columns.map((column) => column.name) }, itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down } },
          ...(averages ? AVERAGE_PERIODS.map((period, i) => ({
            type: 'line' as const, name: `${String(period)}-period average`, data: movingAverage(closes, period).map((average, i) => [String(periods[i] ?? ''), average]), showSymbol: false, ...SMOOTH,
            lineStyle: { width: 1.5, color: input.palette.series[i + 1] ?? input.palette.muted }, itemStyle: { color: input.palette.series[i + 1] ?? input.palette.muted },
          })) : []),
        ];
    }
  })();
  return {
    option: {
      dataset: { dimensions: dims, source },
      tooltip: { ...tooltip('axis'), axisPointer: { type: 'cross' } },
      ...(averages ? { legend: { show: true, type: 'scroll', bottom: input.phone ? 0 : 28, left: 'center', itemWidth: 12, itemHeight: 8 } } : {}),
      grid: volume === undefined
        ? [{ left: 8, right: 16, top: 16, bottom: zoomBottom + legendRoom + 12, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' }]
        : [{ left: 8, right: 16, top: 16, height: '56%', outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' }, { left: 8, right: 16, top: '72%', bottom: zoomBottom + 12, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' }],
      xAxis: axes.map((gridIndex) => ({ type: 'category' as const, gridIndex, boundaryGap: true, axisLabel: { show: gridIndex === axes.length - 1, hideOverlap: true }, ...(input.style === 'ohlc' ? { data: periods.map((p) => String(p ?? '')) } : {}) })),
      // prices float (scale); volume bars start at 0, so their heights compare
      yAxis: axes.map((gridIndex) => (gridIndex === 0 ? { type: 'value' as const, gridIndex, scale: true, splitNumber: 4 } : { type: 'value' as const, gridIndex, min: 0, splitNumber: 2 })),
      dataZoom: input.phone ? [{ type: 'inside', xAxisIndex: axes }] : [{ type: 'inside', xAxisIndex: axes }, { type: 'slider', xAxisIndex: axes, height: 18, bottom: 4 }],
      series: [
        ...price,
        ...(volume === undefined ? [] : [{ type: 'bar' as const, name: volume.label, xAxisIndex: 1, yAxisIndex: 1, encode: { x: x.name, y: volume.name }, itemStyle: { color: input.palette.muted, opacity: 0.5 } }]),
      ],
    },
    rowOf: (click) => click.dataIndex,
    range: { kind: 'category', values: periods, day: x.facts?.day === true },
    points: source.length,
    height: volume === undefined ? 300 : 360,
  };
};
