/**
 * Part of a whole: pie, doughnut, rose (by radius or by area), half doughnut and a doughnut with the total in its
 * middle (`pie`), funnel and pyramid (`funnel`), one slice per row, the smallest folded into "Other" past
 * `PART_TO_WHOLE_MAX_SLICES` (the result is whole, or ranking would not offer it).
 */
import { chartValue, dimension, legend, needed, numberOf, tooltip, type ChartBuilder } from '../chart-data.ts';
import { foldSlices, type Slice } from '../maths.ts';

/** A total as a person reads it: whole numbers grouped, others to two places. */
export function totalText(total: number): string {
  return total.toLocaleString(undefined, { maximumFractionDigits: Number.isInteger(total) ? 0 : 2 });
}

export const part: ChartBuilder = (input) => {
  const name = needed(input, 'itemName');
  const size = needed(input, 'value');
  const slices = foldSlices(input.table.rows.flatMap((row, at): Slice[] => {
    const value = numberOf(row[size.index]);
    return value === null ? [] : [{ name: chartValue(row[name.index]), value, row: at }];
  }));
  const source = slices.map((slice) => [slice.name, slice.value]);
  const encode = { itemName: name.name, value: size.name, tooltip: size.name };
  const label = { show: !input.phone, color: input.palette.text, formatter: '{b}: {d}%' };
  const common = { name: size.label, datasetIndex: 0, encode, label, labelLine: { show: !input.phone } };
  const funnel = input.style === 'funnel' || input.style === 'pyramid';
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const radius = (): [string, string] => {
    switch (input.style) {
      case 'pie': case 'rose': case 'rose-area': return ['0%', '68%'];
      case 'half': return ['48%', '92%'];
      case 'total': return ['52%', '72%'];
      default: return ['42%', '68%'];
    }
  };
  const series = funnel
    ? [{
      ...common, type: 'funnel' as const, sort: input.style === 'pyramid' ? 'ascending' as const : 'descending' as const, left: '10%', right: '10%', top: 16, bottom: 40, gap: 2,
      label: { ...label, show: true, position: 'inside' as const, formatter: '{b}', color: input.palette.surface }, itemStyle: { borderColor: input.palette.surface, borderWidth: 1 },
    }]
    : [{
      ...common, type: 'pie' as const, center: ['50%', input.style === 'half' ? '70%' : '46%'], radius: radius(),
      ...(input.style === 'rose' ? { roseType: 'radius' as const } : input.style === 'rose-area' ? { roseType: 'area' as const } : {}),
      ...(input.style === 'half' ? { startAngle: 180, endAngle: 360 } : {}),
      // the total's doughnut keeps its middle for the total: slice labels go outside only on a wide screen
      ...(input.style === 'total' ? { label: { ...label, show: !input.phone } } : {}),
      itemStyle: { borderColor: input.palette.surface, borderWidth: 1, ...(input.style === 'rose' || input.style === 'rose-area' ? { borderRadius: 4 } : {}) },
    }];
  return {
    option: {
      dataset: { dimensions: [dimension(name), dimension(size)], source }, tooltip: tooltip('item'), legend: legend(true), series,
      ...(input.style === 'total' ? {
        title: {
          text: totalText(total), subtext: size.label, left: 'center', top: '38%', itemGap: 2,
          textStyle: { color: input.palette.text, fontSize: input.phone ? 20 : 26, fontWeight: 600 }, subtextStyle: { color: input.palette.muted, fontSize: 12 },
        },
      } : {}),
    },
    rowOf: (click) => (click.dataIndex === undefined ? undefined : slices[click.dataIndex]?.row),
    points: slices.length,
  };
};
