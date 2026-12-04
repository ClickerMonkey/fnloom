/**
 * Links between things, a row per edge: a force graph and a circle (`graph`), a flow (`sankey`, which needs links
 * without a cycle, left to right or top to bottom), a chord diagram (`chord`), an adjacency matrix (`heatmap`, from by
 * to) and an arc diagram (`graph` with the nodes in a row). Nodes are the distinct from and to values, sized by their
 * links.
 */
import type { GraphSeriesOption, SankeySeriesOption } from 'echarts/charts';
import { z } from 'zod';
import { bound, chartValue, labelOf, needed, numberOf, tooltip, type ChartBuilder } from '../chart-data.ts';

/** What the arc diagram's tooltip reads of a hovered node or link. */
const Hovered = z.object({ name: z.string().optional(), dataType: z.string().optional(), data: z.object({ source: z.string(), target: z.string(), value: z.unknown() }).partial().optional() });

/** A node's name, or a link's ends and weight (a node's value is its place on the hidden grid, never shown). */
function arcTip(params: unknown): string {
  const hovered = Hovered.safeParse(params);
  if (!hovered.success) { return ''; }
  const { name, dataType, data } = hovered.data;
  return dataType === 'edge' ? `${data?.source ?? ''} → ${data?.target ?? ''}${typeof data?.value === 'number' ? `: ${String(data.value)}` : ''}` : name ?? '';
}

/** One edge per row (rows without both ends are left out), with the row it came from. */
interface Edge {
  readonly source: string;
  readonly target: string;
  readonly value: number;
  readonly row: number;
}

/** Whether edges go round in a loop (a flow chart can't lay one out). */
export function hasCycle(edges: readonly Pick<Edge, 'source' | 'target'>[]): boolean {
  const next = new Map<string, string[]>();
  for (const edge of edges) { next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]); }
  const state = new Map<string, 'open' | 'done'>();
  const visit = (node: string): boolean => {
    if (state.get(node) === 'open') { return true; }
    if (state.get(node) === 'done') { return false; }
    state.set(node, 'open');
    const found = (next.get(node) ?? []).some(visit);
    state.set(node, 'done');
    return found;
  };
  return [...next.keys()].some(visit);
}

export const network: ChartBuilder = (input) => {
  const from = needed(input, 'source'); const to = needed(input, 'target'); const weight = bound(input, 'value');
  const edges = input.table.rows.flatMap((row, at): Edge[] => {
    const source = chartValue(row[from.index]); const target = chartValue(row[to.index]);
    if (source === null || target === null) { return []; }
    return [{ source: labelOf(source), target: labelOf(target), value: weight === undefined ? 1 : numberOf(row[weight.index]) ?? 0, row: at }];
  });
  const degree = new Map<string, number>();
  for (const edge of edges) { for (const end of [edge.source, edge.target]) { degree.set(end, (degree.get(end) ?? 0) + 1); } }
  const most = Math.max(1, ...degree.values());
  const nodes = [...degree.entries()].map(([name, links]) => ({ name, value: links, symbolSize: 8 + (links / most) * 24 }));
  const links = edges.map((edge) => ({ source: edge.source, target: edge.target, value: edge.value }));
  const rowOf = (click: { readonly dataType?: string | undefined; readonly dataIndex?: number | undefined }): number | undefined =>
    (click.dataType === 'edge' && click.dataIndex !== undefined ? edges[click.dataIndex]?.row : undefined);
  const points = nodes.length + links.length;

  if (input.style === 'sankey' || input.style === 'vertical') {
    if (hasCycle(edges)) { return { problem: 'These links go round in a loop, so they can’t be drawn as a flow. Try Graph or Chord.' }; }
    const vertical = input.style === 'vertical';
    const flow: SankeySeriesOption = {
      type: 'sankey', data: nodes.map(({ name }) => ({ name })), links, emphasis: { focus: 'adjacency' }, lineStyle: { color: 'gradient', opacity: 0.35 },
      label: { color: input.palette.text, ...(vertical ? { position: 'top' as const } : {}) },
      ...(vertical ? { orient: 'vertical' as const, left: 16, right: 16, top: 24, bottom: 24 } : { left: 8, right: input.phone ? 48 : 96, top: 8, bottom: 8 }),
    };
    return {
      option: { tooltip: tooltip('item'), series: [flow] },
      rowOf, points,
    };
  }
  if (input.style === 'chord') {
    return {
      // every node named on its arc (smaller on a phone) and coloured from the palette; links take their source's colour
      option: {
        tooltip: tooltip('item'),
        series: [{
          type: 'chord', data: nodes.map(({ name }, i) => ({ name, itemStyle: { color: input.palette.series[i % input.palette.series.length] ?? input.palette.text } })), links,
          radius: input.phone ? ['52%', '58%'] : ['62%', '68%'], center: ['50%', '50%'],
          label: { show: nodes.length <= 40, position: 'outside', color: input.palette.text, fontSize: input.phone ? 10 : 12 }, lineStyle: { color: 'source', opacity: 0.4 },
        }],
      },
      rowOf, points,
    };
  }
  if (input.style === 'adjacency') {
    // a cell per from and to pair, shaded by the link's weight
    const froms = [...new Set(edges.map((edge) => edge.source))]; const tos = [...new Set(edges.map((edge) => edge.target))];
    const weights = edges.map((edge) => edge.value);
    return {
      option: {
        tooltip: tooltip('item'),
        visualMap: { type: 'continuous', min: Math.min(0, ...weights), max: Math.max(1, ...weights), calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: input.phone ? 120 : 180, itemWidth: 10, inRange: { color: [input.palette.grid, input.palette.series[0] ?? input.palette.text] } },
        grid: { left: 8, right: 8, top: 16, bottom: 48, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
        xAxis: { type: 'category', data: tos, name: to.label, nameLocation: 'middle', nameGap: 24, axisLabel: { hideOverlap: true, rotate: tos.length > 6 ? 30 : 0 } },
        yAxis: { type: 'category', data: froms, name: from.label, axisLabel: { hideOverlap: true } },
        series: [{ type: 'heatmap', data: edges.map((edge) => [edge.target, edge.source, edge.value]), itemStyle: { borderColor: input.palette.surface, borderWidth: 1 }, label: { show: !input.phone && edges.length <= 80, color: input.palette.text } }],
      },
      rowOf: (click) => (click.dataIndex === undefined ? undefined : edges[click.dataIndex]?.row),
      points: edges.length,
    };
  }
  if (input.style === 'arc') {
    // the nodes in a row along the bottom, each link an arc over them (wider for a heavier link)
    const most = Math.max(1, ...links.map((link) => link.value));
    // on a hidden grid (a row of nodes has no height of its own to scale into), the line along its bottom
    const busiest = Math.max(1, ...nodes.map((n) => n.value));
    const at = new Map(nodes.map((node, i) => [node.name, i]));
    const placed = nodes.map((node, i) => ({ ...node, value: [i, 0], symbolSize: 6 + (node.value / busiest) * 10 }));
    const arc: GraphSeriesOption = {
      type: 'graph', layout: 'none', coordinateSystem: 'cartesian2d', data: placed, links: links.map((link) => ({ ...link, lineStyle: { width: 1 + (link.value / most) * 4, curveness: (at.get(link.source) ?? 0) < (at.get(link.target) ?? 0) ? 0.5 : -0.5 } })),
      edgeSymbol: ['none', 'arrow'], edgeSymbolSize: 6,
      label: { show: nodes.length <= 40, position: 'bottom', rotate: nodes.length > 8 ? 45 : 0, color: input.palette.text, fontSize: input.phone ? 10 : 12, formatter: '{b}' },
      lineStyle: { color: 'source', opacity: 0.5 }, emphasis: { focus: 'adjacency' },
    };
    return {
      option: {
        tooltip: { ...tooltip('item'), formatter: arcTip },
        grid: { left: 24, right: 24, top: 16, bottom: input.phone ? 56 : 64 },
        xAxis: { type: 'value', min: -0.5, max: Math.max(0, nodes.length - 1) + 0.5, show: false }, yAxis: { type: 'value', min: 0, max: 1, show: false },
        series: [arc],
      },
      rowOf, points,
    };
  }
  const circular = input.style === 'circular';
  const graph: GraphSeriesOption = {
    type: 'graph', layout: circular ? 'circular' : 'force', roam: true, data: nodes, links, edgeSymbol: ['none', 'arrow'], edgeSymbolSize: 6,
    ...(circular ? { circular: { rotateLabel: true } } : { force: { repulsion: 120, edgeLength: [40, 120], gravity: 0.1 } }),
    label: { show: nodes.length <= 40, position: 'right', color: input.palette.text }, lineStyle: { color: input.palette.muted, opacity: 0.5, curveness: circular ? 0.2 : 0 },
    emphasis: { focus: 'adjacency' },
  };
  return {
    option: { tooltip: tooltip('item'), series: [graph] },
    rowOf, points,
  };
};
