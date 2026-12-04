/**
 * A tree from a name column and its parent column: a tree, a top-down tree and a radial tree (`tree`), a treemap
 * (`treemap`), a sunburst (`sunburst`) and a flow from each parent into its children (`sankey`), sized by a measure (each leaf counts 1 without one). Rows whose parent is empty or names no
 * row are the roots; several roots hang under one "All" in the trees.
 */
import { bound, chartValue, labelOf, needed, numberOf, tooltip, type ChartBuilder } from '../chart-data.ts';

/** A node of the tree, with the row it came from. */
export interface TreeNode {
  name: string;
  value?: number;
  row: number;
  children: TreeNode[];
}

/** The roots of the tree the rows make (a row whose parent is itself or forms a loop is a root, so nothing is lost). */
export function treeOf(rows: readonly { readonly name: string; readonly parent: string | null; readonly value: number | null }[]): TreeNode[] {
  const nodes = rows.map((row, at): TreeNode => ({ name: row.name, row: at, children: [], ...(row.value === null ? {} : { value: row.value }) }));
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const roots: TreeNode[] = [];
  rows.forEach((row, at) => {
    const node = nodes[at];
    if (node === undefined) { return; }
    const parent = row.parent === null ? undefined : byName.get(row.parent);
    let up = parent; let loops = false;
    for (let steps = 0; up !== undefined && steps <= rows.length; steps++) {
      if (up === node) { loops = true; break; }
      const above = rows[up.row]?.parent;
      up = above === null || above === undefined ? undefined : byName.get(above);
    }
    if (parent === undefined || loops) { roots.push(node); } else { parent.children.push(node); }
  });
  return roots;
}

/** A tree node with the colour it is drawn in. */
export interface ColouredNode extends Omit<TreeNode, 'children'> {
  children: ColouredNode[];
  itemStyle?: { color: string };
}

/** A node and everything under it in one colour (the sunburst's levels lighten the deeper rings). */
function paint(node: TreeNode, colour: string | undefined): ColouredNode {
  const children = node.children.map((child) => paint(child, colour));
  return colour === undefined ? { ...node, children } : { ...node, children, itemStyle: { color: colour } };
}

/** A sunburst's nodes coloured by their top-level branch from the palette, each branch's descendants in its colour. */
export function byBranch(roots: readonly TreeNode[], colours: readonly string[]): ColouredNode[] {
  return roots.map((node, i) => paint(node, colours[i % Math.max(1, colours.length)]));
}

/**
 * The tree sized for area charts: a leaf without a value counts 1, and a branch is at least the sum of its children (a
 * branch's own smaller or missing value would otherwise hide or squeeze them).
 */
export function sized(nodes: readonly TreeNode[]): TreeNode[] {
  return nodes.map((node) => {
    if (node.children.length === 0) { return { ...node, value: node.value ?? 1 }; }
    const children = sized(node.children);
    const sum = children.reduce((total, child) => total + (child.value ?? 0), 0);
    return { ...node, children, value: Math.max(node.value ?? 0, sum) };
  });
}

/** The rings a sunburst draws: one root's children (the root is the centre, so its ring would be a plain disc), else the roots. */
export function rings(roots: readonly TreeNode[]): readonly TreeNode[] {
  const [only] = roots;
  return roots.length === 1 && only !== undefined && only.children.length > 0 ? only.children : roots;
}

export const hierarchy: ChartBuilder = (input) => {
  const name = needed(input, 'name'); const parent = needed(input, 'parent'); const size = bound(input, 'value');
  const roots = treeOf(input.table.rows.map((row) => {
    const up = chartValue(row[parent.index]);
    return { name: labelOf(chartValue(row[name.index])), parent: up === null || up === '' ? null : labelOf(up), value: size === undefined ? null : numberOf(row[size.index]) };
  }));
  const rowByName = new Map(input.table.rows.map((row, at) => [labelOf(chartValue(row[name.index])), at]));
  const rowOf = (click: { readonly name?: string | undefined }): number | undefined => (click.name === undefined ? undefined : rowByName.get(click.name));
  const points = input.table.rows.length;
  const text = { color: input.palette.text };

  if (input.style === 'treemap' || input.style === 'sunburst') {
    const data = sized(roots);
    const series = input.style === 'treemap'
      ? [{ type: 'treemap' as const, data, roam: false, left: 4, right: 4, top: 4, bottom: 28, label: { show: true }, upperLabel: { show: !input.phone, height: 20, color: input.palette.text }, breadcrumb: { show: true, bottom: 0, itemStyle: { color: input.palette.grid, textStyle: text } }, levels: [{ itemStyle: { borderColor: input.palette.surface, borderWidth: 2, gapWidth: 2 } }, { colorSaturation: [0.35, 0.6], itemStyle: { borderColorSaturation: 0.7, gapWidth: 1, borderWidth: 1 } }] }]
      : [{
        type: 'sunburst' as const, data: byBranch(rings(data), input.palette.series), radius: ['18%', '92%'], nodeClick: false as const,
        // each top-level branch takes a palette colour its children inherit; labels sit inside each segment, in the ground's colour on the palette's fills; tiny segments drop theirs
        label: { show: true, rotate: 'radial' as const, color: input.palette.surface, fontSize: input.phone ? 9 : 11, minAngle: input.phone ? 12 : 8 },
        itemStyle: { borderColor: input.palette.surface, borderWidth: 1 },
        levels: [{}, { itemStyle: { opacity: 1 } }, { itemStyle: { opacity: 0.72 } }, { itemStyle: { opacity: 0.5 } }],
      }];
    return { option: { tooltip: tooltip('item'), series }, rowOf, points };
  }

  if (input.style === 'flow') {
    // each parent's flow into its children, as wide as the child's size (a leaf without one counts 1)
    const data = sized(roots);
    const links: { source: string; target: string; value: number }[] = [];
    const walk = (node: TreeNode): void => { for (const child of node.children) { links.push({ source: node.name, target: child.name, value: child.value ?? 1 }); walk(child); } };
    for (const node of data) { walk(node); }
    const names = [...new Set(links.flatMap((link) => [link.source, link.target]))];
    if (names.length === 0) { return { problem: 'There are no parents with children here to draw as a flow. Try Tree.' }; }
    return {
      option: {
        tooltip: tooltip('item'),
        series: [{ type: 'sankey', data: names.map((name) => ({ name })), links, left: 8, right: input.phone ? 56 : 104, top: 8, bottom: 8, nodeGap: 10, lineStyle: { color: 'gradient', opacity: 0.35 }, label: text }],
      },
      rowOf, points,
    };
  }

  const [only] = roots;
  const root: TreeNode = roots.length === 1 && only !== undefined ? only : { name: 'All', row: -1, children: roots };
  const radial = input.style === 'radial';
  if (input.style === 'vertical') {
    return {
      option: {
        tooltip: tooltip('item'),
        series: [{
          type: 'tree', data: [root], orient: 'TB', roam: true, initialTreeDepth: input.phone ? 2 : 3, symbolSize: 8, left: 24, right: 24, top: 24, bottom: 56,
          label: { ...text, position: 'top', fontSize: 12 }, leaves: { label: { position: 'bottom', rotate: -60, verticalAlign: 'middle', align: 'left' } }, lineStyle: { color: input.palette.grid },
          expandAndCollapse: true,
        }],
      },
      rowOf, points,
    };
  }
  if (radial) {
    // the root's label sits upright above the centre; every other label runs along its spoke, outwards (ECharts turns
    // and sides them by angle when no position or rotation is given), with room around the ring for the leaves' labels
    // a branch's label points back towards the centre, where the spokes are closest: on a phone those go smaller, so
    // they clear the root's and each other's
    const branchSize = input.phone ? 8 : 11;
    const branches = (node: TreeNode): TreeNode & { readonly label?: { readonly fontSize: number } } => ({
      ...node, children: node.children.map(branches), ...(node.children.length > 0 ? { label: { fontSize: branchSize } } : {}),
    });
    const centre = { ...branches(root), label: { rotate: 0, position: 'top' as const, fontWeight: 'bold' as const, fontSize: input.phone ? 10 : 12 } };
    const room = input.phone ? 48 : 104;
    return {
      option: {
        tooltip: tooltip('item'),
        series: [{
          type: 'tree', data: [centre], layout: 'radial', roam: true, initialTreeDepth: input.phone ? 2 : 3, symbolSize: 7,
          left: room, right: room, top: room * 0.6, bottom: room * 0.6,
          label: { ...text, fontSize: input.phone ? 10 : 11, distance: 6 }, lineStyle: { color: input.palette.grid },
          expandAndCollapse: true,
        }],
      },
      rowOf, points, height: input.phone ? 400 : 440,
    };
  }
  return {
    option: {
      tooltip: tooltip('item'),
      series: [{
        type: 'tree', data: [root], layout: 'orthogonal', roam: true, initialTreeDepth: input.phone ? 2 : 3, symbolSize: 8,
        left: 8, right: input.phone ? 72 : 120, top: 8, bottom: 8,
        label: { ...text, position: 'left', fontSize: 12 }, leaves: { label: { position: 'right' } }, lineStyle: { color: input.palette.grid },
        expandAndCollapse: true,
      }],
    },
    rowOf, points,
  };
};
