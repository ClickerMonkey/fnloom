/**
 * Each row as a shape across three or more measures (`radar`): its measures are the axes, each scaled to its own
 * largest value so a count and a score sit on one chart; lines, filled shapes or a round grid.
 */
import { boundAll, chartValue, labelOf, legend, needed, numberOf, tooltip, type ChartBuilder } from '../chart-data.ts';

export const profile: ChartBuilder = (input) => {
  const name = needed(input, 'name');
  const measures = boundAll(input, 'values');
  const rows = input.table.rows;
  const most = measures.map((measure) => Math.max(0, ...rows.map((row) => numberOf(row[measure.index]) ?? 0)));
  const filled = input.style === 'filled';
  return {
    option: {
      tooltip: tooltip('item'), legend: legend(rows.length > 1),
      radar: {
        indicator: measures.map((measure, i) => { const top = most[i] ?? 0; return { name: measure.label, max: top === 0 ? 1 : top }; }),
        shape: input.style === 'circle' ? 'circle' : 'polygon', radius: input.phone ? '56%' : '64%', center: ['50%', rows.length > 1 ? '46%' : '50%'],
        axisName: { color: input.palette.muted, fontSize: input.phone ? 10 : 12 },
      },
      series: [{
        type: 'radar', symbolSize: 5,
        data: rows.map((row) => ({ name: labelOf(chartValue(row[name.index])), value: measures.map((measure) => numberOf(row[measure.index]) ?? 0) })),
        areaStyle: { opacity: filled ? 0.28 : 0.06 }, lineStyle: { width: filled ? 1 : 2 },
      }],
    },
    rowOf: (click) => click.dataIndex,
    points: rows.length * measures.length,
  };
};
