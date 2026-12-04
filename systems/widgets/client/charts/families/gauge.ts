/**
 * One value against its known range: a dial, a half dial and a dial with low, middle and high bands (`gauge`), a
 * progress ring (`gauge` without a pointer), and a bullet bar (`bar` against the range, the maximum marked). The range
 * is the column's declared bound, or 0 to the bound maximum column.
 */
import type { GaugeSeriesOption } from 'echarts/charts';
import { bound, needed, numberOf, type ChartBuilder } from '../chart-data.ts';

/** A value as a person reads it on a dial. */
function shownText(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: Number.isInteger(value) ? 0 : 2 });
}

export const gauge: ChartBuilder = (input) => {
  const value = needed(input, 'value'); const maximum = bound(input, 'max');
  const row = input.table.rows[0] ?? [];
  const shown = numberOf(row[value.index]) ?? 0;
  const min = value.facts?.bound?.min ?? 0;
  const raw = (maximum === undefined ? undefined : numberOf(row[maximum.index])) ?? value.facts?.bound?.max ?? Math.max(1, shown);
  const max = raw === min ? min + 1 : raw;
  const accent = input.palette.series[0] ?? input.palette.text;
  const { palette } = input;

  if (input.style === 'bullet') {
    return {
      option: {
        tooltip: { trigger: 'item', confine: true },
        grid: { left: 8, right: 24, top: 56, bottom: 40, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
        title: { text: shownText(shown), subtext: `${value.label} of ${shownText(max)}`, left: 8, top: 0, itemGap: 2, textStyle: { color: palette.text, fontSize: 22, fontWeight: 600 }, subtextStyle: { color: palette.muted } },
        xAxis: { type: 'value', min, max, splitNumber: 4 }, yAxis: { type: 'category', data: [value.label], show: false },
        series: [
          { type: 'bar', data: [max], barWidth: 22, itemStyle: { color: palette.grid, borderRadius: 4 }, silent: true, barGap: '-100%', tooltip: { show: false } },
          { type: 'bar', name: value.label, data: [shown], barWidth: 10, itemStyle: { color: accent, borderRadius: 3 }, z: 3, markLine: { symbol: 'none', silent: true, label: { show: false }, lineStyle: { color: palette.text, width: 2, type: 'solid' }, data: [{ xAxis: max }] } },
        ],
      },
      rowOf: () => 0, points: 2, height: 160,
    };
  }

  const common = { type: 'gauge' as const, min, max, data: [{ value: shown, name: value.label }], radius: '88%' };
  const detail = { color: palette.text, valueAnimation: true, formatter: shownText };
  const series = ((): GaugeSeriesOption => {
    switch (input.style) {
      case 'progress':
        return {
          ...common, center: ['50%', '50%'], startAngle: 90, endAngle: -270, pointer: { show: false }, progress: { show: true, roundCap: true, width: 14, itemStyle: { color: accent } },
          axisLine: { lineStyle: { width: 14, color: [[1, palette.grid]] } }, splitLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false },
          title: { offsetCenter: [0, '28%'], color: palette.muted }, detail: { ...detail, offsetCenter: [0, '-4%'], fontSize: 26 },
        };
      case 'half':
        return {
          ...common, center: ['50%', '72%'], radius: '110%', startAngle: 180, endAngle: 0, pointer: { show: false }, progress: { show: true, width: 18, itemStyle: { color: accent } },
          axisLine: { lineStyle: { width: 18, color: [[1, palette.grid]] } }, splitLine: { show: false }, axisTick: { show: false }, axisLabel: { show: !input.phone, color: palette.muted, distance: -40, fontSize: 11 },
          title: { offsetCenter: [0, '18%'], color: palette.muted }, detail: { ...detail, offsetCenter: [0, '-12%'], fontSize: 26 },
        };
      case 'bands': {
        // low, middle and high thirds in the theme's danger, a series colour and ok: the needle says which
        const bands: [number, string][] = [[1 / 3, palette.down], [2 / 3, palette.series[5] ?? palette.muted], [1, palette.up]];
        return {
          ...common, center: ['50%', '58%'], axisLine: { lineStyle: { width: 12, color: bands } }, pointer: { itemStyle: { color: palette.text }, width: 5 },
          splitLine: { length: 12, distance: -12, lineStyle: { color: palette.surface, width: 2 } }, axisTick: { show: false },
          axisLabel: { show: !input.phone, color: palette.muted, distance: 18 }, anchor: { show: true, size: 10, itemStyle: { color: palette.text } },
          title: { offsetCenter: [0, '72%'], color: palette.muted }, detail: { ...detail, offsetCenter: [0, '42%'], fontSize: 22 },
        };
      }
      default:
        return {
          ...common, center: ['50%', '58%'], progress: { show: true, width: 10, itemStyle: { color: accent } }, axisLine: { lineStyle: { width: 10, color: [[1, palette.grid]] } },
          pointer: { itemStyle: { color: palette.muted } }, splitLine: { length: 8, lineStyle: { color: palette.grid } }, axisTick: { show: false },
          axisLabel: { show: !input.phone, color: palette.muted, distance: 16 }, title: { offsetCenter: [0, '72%'], color: palette.muted }, detail: { ...detail, offsetCenter: [0, '42%'], fontSize: 22 },
        };
    }
  })();
  return { option: { series: [series] }, rowOf: () => 0, points: 1, height: 240 };
};
