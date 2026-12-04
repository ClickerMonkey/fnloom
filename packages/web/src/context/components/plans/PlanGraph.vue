<script setup lang="ts">
/**
 * A plan as a graph: its questions as boxes in layers by level, an edge from each question to the questions its
 * options raise, labelled with the option. A picked option's edges are strong, the others of an answered question
 * faint; ruled-out questions are greyed and dashed, answered ones marked. Labels are placed so none overlaps another or
 * a question (`planGraph`): on their edge, wrapped, with the bands between levels grown to make room, and where there
 * still is none, a number on the edge with its label in the legend under the graph. Hovering an edge (or its label)
 * shows the whole label. Drawn as SVG in a box of its own that scrolls both ways, so a wide plan never widens the page;
 * pressing a question shows it in the outline. A graph wider than its box opens centred on it (`graphOpening`).
 */
import type { ContextPlan, QualifiedName } from '@fnloom/core';
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { LABEL_LINE, NODE_H, NODE_W, graphOpening, planGraph, wrapLabel, clipLabel, type GraphNode } from '../../logic/plans.ts';

const props = defineProps<{ plan: ContextPlan }>();
const emit = defineEmits<{ pick: [name: QualifiedName] }>();

const layout = computed(() => planGraph(props.plan));

// opens centred on the graph (a phone saw its top left corner, the edges off to the right); a later change of the
// plan of the same width keeps where the person scrolled to
const box = ref<HTMLElement | null>(null);
const centre = async (): Promise<void> => {
  await nextTick();
  if (box.value !== null) box.value.scrollLeft = graphOpening(layout.value.width, box.value.clientWidth);
};
onMounted(() => { void centre(); });
watch(() => layout.value.width, () => { void centre(); });

const lines = (node: GraphNode): string[] => wrapLabel(node.label, 30, node.picked === '' ? 3 : 2);
const STATE_WORDS: Readonly<Record<GraphNode['state'], string>> = { answered: 'answered', open: 'open', out: 'ruled out', unplanned: 'no options yet' };
</script>

<template>
  <div class="plan-graph-wrap">
    <div ref="box" class="plan-graph" data-testid="plan-graph" tabindex="0" aria-label="The plan as a graph; scrolls both ways">
      <svg :width="layout.width" :height="layout.height" :viewBox="`0 0 ${layout.width} ${layout.height}`" role="img" :aria-label="`${layout.nodes.length} questions and how they connect`">
        <defs>
          <marker id="plan-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 8 4 L 0 8 z" class="arrow" />
          </marker>
        </defs>
        <g class="edges">
          <g v-for="edge in layout.edges" :key="`${edge.from}-${edge.to}`" :class="['edge', edge.state]" data-testid="plan-graph-edge">
            <title>{{ edge.label }}</title>
            <path :d="edge.path" marker-end="url(#plan-arrow)" />
            <!-- a wide invisible stroke, so the edge is easy to hover for its whole label -->
            <path :d="edge.path" class="hit" />
          </g>
        </g>
        <g class="labels">
          <template v-for="edge in layout.edges" :key="`${edge.from}-${edge.to}-label`">
            <g v-if="edge.placed" :class="['label', edge.state]" data-testid="plan-graph-label" :data-x="edge.placed.x" :data-y="edge.placed.y" :data-w="edge.placed.width" :data-h="edge.placed.height">
              <title>{{ edge.label }}</title>
              <rect :x="edge.placed.x" :y="edge.placed.y" :width="edge.placed.width" :height="edge.placed.height" rx="4" />
              <text :x="edge.placed.x + edge.placed.width / 2" :y="edge.placed.y + LABEL_LINE - 1" text-anchor="middle">
                <tspan v-for="(line, index) in edge.placed.lines" :key="index" :x="edge.placed.x + edge.placed.width / 2" :dy="index === 0 ? 0 : LABEL_LINE">{{ line }}</tspan>
              </text>
            </g>
            <g v-else-if="edge.marker" :class="['label', 'numbered', edge.state]" data-testid="plan-graph-marker">
              <title>{{ edge.marker.n }}: {{ edge.label }}</title>
              <rect :x="edge.marker.x - 10" :y="edge.marker.y - 8" width="20" height="16" rx="8" />
              <text :x="edge.marker.x" :y="edge.marker.y + 4" text-anchor="middle">{{ edge.marker.n }}</text>
            </g>
          </template>
        </g>
        <g
          v-for="node in layout.nodes" :key="node.name" :class="['node', node.state]" :transform="`translate(${node.x} ${node.y})`" role="button" tabindex="0"
          :aria-label="`${node.label} (${STATE_WORDS[node.state]})`" data-testid="plan-graph-node" :data-question="node.name" :data-state="node.state"
          @click="emit('pick', node.name)" @keydown.enter="emit('pick', node.name)"
        >
          <rect :width="NODE_W" :height="NODE_H" rx="10" />
          <text x="12" y="20">
            <tspan v-for="(line, index) in lines(node)" :key="index" x="12" :dy="index === 0 ? 0 : 15">{{ line }}</tspan>
          </text>
          <text v-if="node.picked !== ''" x="12" :y="NODE_H - 10" class="picked">✓ {{ clipLabel(node.picked, 28) }}</text>
        </g>
      </svg>
    </div>
    <ol v-if="layout.legend.length > 0" class="legend" data-testid="plan-graph-legend" aria-label="Options too long to fit on their edges">
      <li v-for="item in layout.legend" :key="item.n" :class="item.state"><span class="n">{{ item.n }}</span> {{ item.label }}</li>
    </ol>
  </div>
</template>

<style scoped>
.plan-graph-wrap { display: grid; gap: 8px; min-width: 0; }
.plan-graph {
  max-width: 100%; max-height: min(62vh, 640px); overflow: auto; border: 1px solid var(--border); border-radius: var(--radius-lg);
  background: radial-gradient(circle, color-mix(in oklab, var(--text) 9%, transparent) 1px, transparent 1px) 0 0 / 18px 18px, var(--surface);
  overscroll-behavior: contain;
}
.plan-graph:focus-visible { outline: none; box-shadow: var(--ring); }
/* drawn at its own size: a wide plan scrolls inside the box, never shrinks to unreadable */
svg { display: block; max-width: none; height: auto; }
.edge path { fill: none; stroke: var(--text-faint); stroke-width: 1.5; }
.edge path.hit { stroke: transparent; stroke-width: 12; }
.edge.picked path:not(.hit) { stroke: var(--accent); stroke-width: 2.4; }
.edge.not path:not(.hit) { stroke-dasharray: 4 4; opacity: 0.45; }
.edge:hover path:not(.hit) { stroke: var(--text-dim); stroke-width: 2.4; opacity: 1; }
.label rect { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
.label text { fill: var(--text-dim); font-size: 11px; }
.label.picked rect { stroke: var(--accent); }
.label.picked text { fill: var(--accent); font-weight: 600; }
.label.not { opacity: 0.55; }
.label.numbered text { font-weight: 700; }
.arrow { fill: var(--text-faint); }
.node { cursor: pointer; }
.node rect { fill: var(--surface); stroke: var(--border-strong, var(--border)); stroke-width: 1.5; }
.node:hover rect, .node:focus-visible rect { stroke: var(--accent); }
.node:focus-visible { outline: none; }
.node text { fill: var(--text); font-size: 12px; }
.node.answered rect { fill: color-mix(in oklab, var(--ok) 12%, var(--surface)); stroke: var(--ok); }
.node.open rect { stroke: var(--accent); }
.node.unplanned rect { stroke: var(--warn); stroke-dasharray: 5 3; }
.node.out { opacity: 0.5; }
.node.out rect { fill: var(--surface-2); stroke-dasharray: 3 3; }
.node.out text { text-decoration: line-through; }
.node .picked { fill: var(--ok); font-size: 11px; font-weight: 600; }
.legend { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; font-size: 13px; color: var(--text-dim); }
.legend li { display: flex; gap: 8px; align-items: baseline; overflow-wrap: anywhere; }
.legend .n { flex: none; min-width: 20px; padding: 0 6px; border: 1px solid var(--border); border-radius: 999px; text-align: center; font-weight: 700; font-size: 11px; }
.legend li.picked { color: var(--accent); }
</style>
