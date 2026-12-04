/**
 * Things from a start to an end, each a bar across its range (`custom` series): a gantt chart (one lane per row, or per
 * lane value, named on the axis) and a timeline (items packed into as few lanes as fit without overlapping, each bar
 * labelled inside), and durations (`bar`: each row as long as it lasts, longest first). The time axis zooms; a zoom sets
 * the widget's from/to args.
 */
import type { CustomSeriesRenderItem } from 'echarts';
import { bound, chartValue, dimension, labelOf, needed, plotGrid, splitRows, tooltip, zoom, type ChartBuilder, type ChartInput, type ChartValue } from '../chart-data.ts';
import { timeAxis, timeExtent, utcDay } from './time.ts';

/** A value as milliseconds, or `null` when it is not a time. */
function msOf(value: ChartValue): number | null {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The lane each item takes when packed: in start order, an item goes in the first lane whose last item has ended by
 * its start, else a new lane. Items without both times take lane 0. Returns one lane per item, in the items' order.
 */
export function packLanes(items: readonly { readonly start: number | null; readonly end: number | null }[]): number[] {
  const lanes = items.map(() => 0);
  const ends: number[] = [];
  const order = items.map((_, i) => i).sort((a, b) => (items[a]?.start ?? 0) - (items[b]?.start ?? 0));
  for (const at of order) {
    const from = items[at]?.start ?? null; const to = items[at]?.end ?? null;
    if (from === null || to === null) { continue; }
    const free = ends.findIndex((end) => end <= from);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = Math.max(to, from);
    lanes[at] = lane;
  }
  return lanes;
}

/**
 * A bar from the start's point to the end's on the item's lane, a little under the lane's height; given `ink` (the
 * label's colour) it writes its label inside.
 */
function bar(ink?: string): CustomSeriesRenderItem {
  return (_params, api) => {
    const lane = api.value(0); const start = api.coord([api.value(1), lane]); const end = api.coord([api.value(2), lane]);
    const size = api.size?.([0, 1]);
    const height = (Array.isArray(size) ? size[1] ?? 16 : 16) * 0.6;
    const [x0 = 0, y0 = 0] = start; const [x1 = 0] = end;
    const width = Math.max(2, x1 - x0);
    const fill = api.visual('color');
    const text = String(api.value(3));
    return {
      type: 'rect', shape: { x: x0, y: y0 - height / 2, width, height, r: 3 }, style: fill === undefined ? {} : { fill },
      // the label rides inside the bar and is cut at its end, so neighbouring bars never collide
      ...(ink === undefined ? {} : { textContent: { type: 'text' as const, style: { text, fill: ink, fontSize: 11, width: Math.max(0, width - 8), overflow: 'truncate' as const } }, textConfig: { position: 'insideLeft' as const } }),
    };
  };
}

/** A gantt bar (no label inside: the lane's name is on the axis). */
export const ganttBar: CustomSeriesRenderItem = bar();

/** How long a span is, in the unit that reads best for the longest one: days, hours or minutes. */
export function durationUnit(longest: number): { readonly label: string; readonly ms: number } {
  if (longest >= 2 * 86_400_000) { return { label: 'days', ms: 86_400_000 }; }
  if (longest >= 2 * 3_600_000) { return { label: 'hours', ms: 3_600_000 }; }
  return { label: 'minutes', ms: 60_000 };
}

/** Durations: a horizontal bar per row, as long as its end minus its start, longest first. */
function durations(input: ChartInput, items: readonly { readonly label: string; readonly start: number | null; readonly end: number | null }[], day: boolean): ReturnType<ChartBuilder> {
  const spans = items.map((item, row) => ({ row, label: item.label, ms: item.start === null || item.end === null ? null : Math.max(0, item.end - item.start) }))
    .filter((span) => span.ms !== null).sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0));
  const unit = day ? { label: 'days', ms: 86_400_000 } : durationUnit(spans[0]?.ms ?? 0);
  return {
    option: {
      tooltip: tooltip('item'), grid: plotGrid(8),
      xAxis: { type: 'value', name: unit.label, nameLocation: 'middle', nameGap: 26 },
      yAxis: { type: 'category', inverse: true, data: spans.map((span) => span.label), axisLabel: { hideOverlap: true, width: input.phone ? 80 : 160, overflow: 'truncate' } },
      series: [{ type: 'bar', barMaxWidth: 20, itemStyle: { borderRadius: 3 }, data: spans.map((span) => Math.round(((span.ms ?? 0) / unit.ms) * 10) / 10), label: { show: !input.phone, position: 'right', color: input.palette.muted, fontSize: 11 } }],
    },
    rowOf: (click) => (click.dataIndex === undefined ? undefined : spans[click.dataIndex]?.row),
    points: spans.length,
    height: Math.max(200, Math.min(640, spans.length * 28 + 60)),
  };
}

export const timeline: ChartBuilder = (input) => {
  const start = needed(input, 'start'); const end = needed(input, 'end'); const label = needed(input, 'label');
  const lane = bound(input, 'series');
  const day = start.facts?.day === true && end.facts?.day === true;
  const packed = input.style === 'timeline';
  const rows = input.table.rows;
  if (input.style === 'durations') { return durations(input, rows.map((row) => ({ label: labelOf(chartValue(row[label.index])), start: msOf(chartValue(row[start.index])), end: msOf(chartValue(row[end.index])) })), day); }
  const lanes = packed
    ? packLanes(rows.map((row) => ({ start: msOf(chartValue(row[start.index])), end: msOf(chartValue(row[end.index])) })))
    : undefined;
  const groups = lane === undefined ? rows.map((row, at) => ({ key: chartValue(row[label.index]), rows: [at] })) : splitRows(input.table, lane.index);
  const laneOf = new Map(groups.flatMap((group, i) => group.rows.map((at) => [at, i] as const)));
  const count = lanes === undefined ? groups.length : Math.max(0, ...lanes) + 1;
  const names = lanes === undefined ? groups.map((group) => labelOf(group.key)) : Array.from({ length: count }, (_, i) => String(i + 1));
  const source = rows.map((row, at) => [lanes?.[at] ?? laneOf.get(at) ?? 0, utcDay(chartValue(row[start.index]), day), utcDay(chartValue(row[end.index]), day), labelOf(chartValue(row[label.index]))]);
  return {
    option: {
      useUTC: day, tooltip: tooltip('item'), grid: plotGrid(input.phone ? 8 : 40), dataZoom: zoom(input.phone, { xAxisIndex: [0] }),
      // typed dimensions, so a bar's start and end read as times (text dates otherwise read as names and draw nothing)
      dataset: { dimensions: [{ name: 'lane', type: 'number' as const }, { ...dimension(start, 'start'), type: 'time' as const }, { ...dimension(end, 'end'), type: 'time' as const }, { ...dimension(label, 'label'), type: 'ordinal' as const }], source },
      xAxis: timeAxis(day, timeExtent(source.flatMap((row) => [row[1] ?? null, row[2] ?? null]))),
      yAxis: { type: 'category' as const, data: names, inverse: true, ...(packed ? { show: false } : { axisLabel: { hideOverlap: true, width: input.phone ? 80 : 160, overflow: 'truncate' as const } }) },
      series: [{ type: 'custom' as const, renderItem: packed ? bar(input.palette.surface) : ganttBar, encode: { x: ['start', 'end'], y: 'lane', tooltip: ['label', 'start', 'end'] } }],
    },
    rowOf: (click) => click.dataIndex,
    range: { kind: 'time', values: [], day },
    points: source.length,
    height: Math.max(packed ? 200 : 240, Math.min(640, count * (packed ? 36 : 28) + 80)),
  };
};
