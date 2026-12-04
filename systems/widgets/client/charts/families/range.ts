/**
 * Two values per category, a from and a to (where a range starts and ends, or a before and after): dumbbells (`lines`
 * between two `scatter` ends), floating bars (`custom` rectangles from one to the other), arrows (`lines` with an
 * arrowhead, a rise in the ok colour and a fall in the danger colour), a slope chart (`line` per category from a From
 * axis to a To axis) and the change itself (`bar` of to minus from). Categories read top to bottom.
 */
import type { CustomSeriesRenderItem } from 'echarts';
import type { BarSeriesOption, LinesSeriesOption, ScatterSeriesOption } from 'echarts/charts';
import { chartValue, labelOf, legend, needed, numberOf, plotGrid, tooltip, type ChartBuilder, type ChartInput } from '../chart-data.ts';

/** One category's two values, with the row it came from. */
interface Span {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  readonly row: number;
}

/** A bar from the item's from to its to, on its category's band (values are [from, to, category index]). */
const floating: CustomSeriesRenderItem = (_params, api) => {
  const at = api.value(2);
  const [x0 = 0, y = 0] = api.coord([api.value(0), at]);
  const [x1 = 0] = api.coord([api.value(1), at]);
  const size = api.size?.([0, 1]);
  const height = Math.min(22, (Array.isArray(size) ? size[1] ?? 16 : 16) * 0.6);
  const fill = api.visual('color');
  return { type: 'rect', shape: { x: Math.min(x0, x1), y: y - height / 2, width: Math.max(2, Math.abs(x1 - x0)), height, r: 3 }, style: fill === undefined ? {} : { fill } };
};

/** The category axis down the side, first at the top; long names cut, never overlapping. */
function categories(input: ChartInput, keys: readonly string[]): object {
  return { type: 'category', data: keys, inverse: true, axisTick: { show: false }, axisLabel: { hideOverlap: true, width: input.phone ? 80 : 160, overflow: 'truncate' } };
}

export const range: ChartBuilder = (input) => {
  const x = needed(input, 'x'); const from = needed(input, 'from'); const to = needed(input, 'to');
  const spans = input.table.rows.flatMap((row, at): Span[] => {
    const a = numberOf(row[from.index]); const b = numberOf(row[to.index]);
    return a === null || b === null ? [] : [{ key: labelOf(chartValue(row[x.index])), from: a, to: b, row: at }];
  });
  const keys = spans.map((span) => span.key);
  const [fromColor = input.palette.muted, toColor = input.palette.text] = input.palette.series;
  const rowOf = (click: { readonly dataIndex?: number | undefined }): number | undefined => (click.dataIndex === undefined ? undefined : spans[click.dataIndex]?.row);
  const height = Math.max(220, Math.min(640, spans.length * 30 + 80));
  const valueAxis = { type: 'value' as const, scale: true };

  if (input.style === 'slope') {
    return {
      option: {
        tooltip: tooltip('item'), grid: { left: input.phone ? 48 : 96, right: input.phone ? 48 : 96, top: 24, bottom: 16 },
        xAxis: { type: 'category', data: [from.label, to.label], boundaryGap: false, position: 'top', axisLine: { show: false }, axisTick: { show: false } },
        yAxis: { ...valueAxis, show: false },
        series: spans.map((span) => ({
          type: 'line' as const, name: span.key, data: [span.from, span.to], symbolSize: 7,
          lineStyle: { width: 2, color: span.to >= span.from ? input.palette.up : input.palette.down }, itemStyle: { color: span.to >= span.from ? input.palette.up : input.palette.down },
          endLabel: { show: true, formatter: span.key, color: input.palette.text, fontSize: 11, distance: 6 },
          label: { show: true, position: 'left' as const, formatter: (p: { dataIndex: number; value: unknown }) => (p.dataIndex === 0 ? String(p.value) : ''), color: input.palette.muted, fontSize: 11 },
        })),
      },
      rowOf: (click) => (click.seriesIndex === undefined ? undefined : spans[click.seriesIndex]?.row),
      points: spans.length * 2, height: 320,
    };
  }

  if (input.style === 'change') {
    const bars: BarSeriesOption = {
      type: 'bar', name: `${to.label} − ${from.label}`, barMaxWidth: 20,
      data: spans.map((span) => ({ value: span.to - span.from, itemStyle: { color: span.to >= span.from ? input.palette.up : input.palette.down, borderRadius: 3 } })),
      label: { show: !input.phone, position: 'right', color: input.palette.muted, fontSize: 11 },
    };
    return {
      option: { tooltip: tooltip('item'), grid: plotGrid(8), xAxis: { type: 'value' }, yAxis: categories(input, keys), series: [bars] },
      rowOf, points: spans.length, height,
    };
  }

  if (input.style === 'bars') {
    return {
      option: {
        tooltip: tooltip('item'), grid: plotGrid(8), xAxis: valueAxis, yAxis: categories(input, keys),
        series: [{ type: 'custom', name: `${from.label} to ${to.label}`, renderItem: floating, data: spans.map((span, i) => [span.from, span.to, i]), encode: { x: [0, 1], y: 2, tooltip: [0, 1] }, dimensions: [from.label, to.label, x.label], itemStyle: { color: fromColor } }],
      },
      rowOf, points: spans.length, height,
    };
  }

  // dumbbells and arrows: a segment per category on the grid (lines on a cartesian grid need no map)
  const arrows = input.style === 'arrows';
  const segments: LinesSeriesOption = {
    type: 'lines', coordinateSystem: 'cartesian2d', silent: true, z: 1,
    data: spans.map((span, i) => ({
      coords: [[span.from, i], [span.to, i]],
      lineStyle: { color: arrows ? (span.to >= span.from ? input.palette.up : input.palette.down) : input.palette.grid, width: arrows ? 2 : 4, opacity: 1 },
    })),
    ...(arrows ? { symbol: ['none', 'arrow'], symbolSize: 10 } : {}),
  };
  const ends = (name: string, color: string, pick: (span: Span) => number): ScatterSeriesOption => ({
    type: 'scatter', name, symbolSize: arrows ? 6 : 12, itemStyle: { color }, z: 3, data: spans.map((span, i) => [pick(span), i]),
  });
  return {
    option: {
      tooltip: tooltip('item'), legend: legend(!arrows), grid: plotGrid(arrows ? 8 : 36), xAxis: valueAxis, yAxis: categories(input, keys),
      series: arrows ? [segments, ends(from.label, input.palette.muted, (span) => span.from)] : [segments, ends(from.label, fromColor, (span) => span.from), ends(to.label, toColor, (span) => span.to)],
    },
    rowOf: (click) => (click.seriesIndex === 0 ? undefined : rowOf(click)), points: spans.length * 3, height,
  };
};
