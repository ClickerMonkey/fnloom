/**
 * How far each row is towards its target (the bound `max` column) or its known maximum (the value's declared range):
 * progress bars over a track (`bar`), concentric rings (`gauge`, one ring per row) and bullets (`bar` with the target
 * marked, and the value's share written beside it).
 */
import type { BarSeriesOption } from 'echarts/charts';
import { bound, chartValue, labelOf, needed, numberOf, tooltip, type ChartBuilder } from '../chart-data.ts';

/** One row's progress: its label, value, target and the share of it done (0 to 1, capped). */
export interface Progress {
  readonly label: string;
  readonly value: number;
  readonly target: number;
  readonly share: number;
  readonly row: number;
}

export const progress: ChartBuilder = (input) => {
  const label = needed(input, 'label'); const value = needed(input, 'value'); const target = bound(input, 'max');
  const ceiling = value.facts?.bound?.max ?? 1;
  const items = input.table.rows.flatMap((row, at): Progress[] => {
    const shown = numberOf(row[value.index]);
    if (shown === null) { return []; }
    const goal = (target === undefined ? null : numberOf(row[target.index])) ?? ceiling;
    return [{ label: labelOf(chartValue(row[label.index])), value: shown, target: goal, share: goal <= 0 ? 0 : Math.min(1, shown / goal), row: at }];
  });
  const rowOf = (click: { readonly dataIndex?: number | undefined; readonly seriesIndex?: number | undefined }): number | undefined => (click.dataIndex === undefined ? undefined : items[click.dataIndex]?.row);
  const percent = (share: number): string => `${String(Math.round(share * 100))}%`;

  if (input.style === 'rings') {
    const ring = 100 / Math.max(1, items.length + 1);
    return {
      option: {
        tooltip: { trigger: 'item', confine: true },
        legend: { show: true, type: 'scroll', bottom: 0, left: 'center', itemWidth: 12, itemHeight: 8, data: items.map((item) => item.label) },
        series: items.map((item, i) => {
          const outer = 92 - i * ring * 0.9; const width = Math.max(6, ring * 0.9 * 0.7);
          const color = input.palette.series[i % input.palette.series.length] ?? input.palette.text;
          return {
            type: 'gauge' as const, name: item.label, startAngle: 90, endAngle: -270, min: 0, max: 1, radius: `${String(outer)}%`, center: ['50%', '46%'],
            pointer: { show: false }, progress: { show: true, roundCap: true, width, itemStyle: { color } }, axisLine: { lineStyle: { width, color: [[1, input.palette.grid]] } },
            splitLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false }, title: { show: false }, detail: { show: false },
            data: [{ value: item.share, name: item.label }], itemStyle: { color },
            tooltip: { formatter: `${item.label}: ${item.value.toLocaleString()} of ${item.target.toLocaleString()} (${percent(item.share)})` },
          };
        }),
      },
      rowOf: (click) => (click.seriesIndex === undefined ? undefined : items[click.seriesIndex]?.row),
      points: items.length, height: 300,
    };
  }

  const keys = items.map((item) => item.label);
  const bullet = input.style === 'bullet';
  const track: BarSeriesOption = {
    type: 'bar', data: items.map(() => 100), barWidth: bullet ? 18 : 14, barGap: '-100%', silent: true, tooltip: { show: false },
    itemStyle: { color: input.palette.grid, borderRadius: 7 }, z: 1,
    // the value and target past the track's end, clear of the bar and a bullet's target mark
    label: { show: true, position: 'right', distance: bullet ? 10 : 6, color: input.palette.muted, fontSize: 11, formatter: (p: { dataIndex: number }) => { const item = items[p.dataIndex]; return item === undefined ? '' : `${item.value.toLocaleString()} / ${item.target.toLocaleString()}`; } },
  };
  const done: BarSeriesOption = {
    type: 'bar', name: value.label, barWidth: bullet ? 8 : 14, z: 2,
    data: items.map((item) => ({ value: Math.round(item.share * 1000) / 10, itemStyle: { color: item.share >= 1 ? input.palette.up : input.palette.series[0] ?? input.palette.text, borderRadius: 7 } })),
    ...(bullet ? { markLine: { symbol: 'none', silent: true, label: { show: false }, lineStyle: { color: input.palette.text, width: 2, type: 'solid' }, data: [{ xAxis: 100 }] } } : {}),
    tooltip: { formatter: (p: { dataIndex: number }) => { const item = items[p.dataIndex]; return item === undefined ? '' : `${item.label}: ${item.value.toLocaleString()} of ${item.target.toLocaleString()} (${percent(item.share)})`; } },
  };
  return {
    option: {
      tooltip: tooltip('item'), grid: { left: 8, right: input.phone ? 72 : 96, top: 24, bottom: 8, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
      xAxis: { type: 'value', min: 0, max: 100, show: false },
      yAxis: { type: 'category', data: keys, inverse: true, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { hideOverlap: true, width: input.phone ? 80 : 160, overflow: 'truncate', color: input.palette.text } },
      series: [track, done],
    },
    rowOf, points: items.length * 2, height: Math.max(160, Math.min(560, items.length * 36 + 40)),
  };
};
