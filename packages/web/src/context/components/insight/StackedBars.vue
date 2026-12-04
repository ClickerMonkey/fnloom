<script setup lang="ts">
/**
 * Spend over time as stacked bars, drawn by hand like the admin's day bars: one column per bucket, its parts stacked in
 * the chart colours (`--chart-1` …), the biggest keys named in a legend and the rest folded into "Other", a tooltip
 * for the column under the pointer or focus, a few labels so none collide, and the same numbers as a table.
 */
import type { CostPoint } from '@fnloom/core';
import { computed, ref } from 'vue';
import { niceMax } from '../../../admin/logic/metrics.ts';

const props = withDefaults(defineProps<{
  title: string;
  points: readonly CostPoint[];
  keys: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  format: (value: number) => string;
  /** How many keys get their own colour; the rest are "Other". */
  most?: number;
  testid?: string;
}>(), { most: 7, testid: 'stacked-bars' });

const OTHER = '\u0000other';
const shownKeys = computed(() => {
  const top = props.keys.slice(0, props.most);
  return props.keys.length > props.most ? [...top, { key: OTHER, label: 'Other' }] : top;
});
const colour = (index: number): string => (shownKeys.value[index]?.key === OTHER ? 'var(--text-faint)' : `var(--chart-${String((index % 8) + 1)})`);
/** Each point's parts by the shown keys (the rest added into Other). */
const columns = computed(() => props.points.map((point) => {
  const named = new Set(shownKeys.value.map((one) => one.key));
  const other = Object.entries(point.parts).filter(([key]) => !named.has(key)).reduce((sum, [, cost]) => sum + cost, 0);
  return { point, parts: shownKeys.value.map((one) => (one.key === OTHER ? other : point.parts[one.key] ?? 0)) };
}));
const top = computed(() => niceMax(Math.max(0, ...props.points.map((point) => point.total))));
const pointed = ref<number | undefined>(undefined);
const labelEvery = computed(() => Math.max(1, Math.ceil(props.points.length / 7)));
const shown = computed(() => (pointed.value === undefined ? undefined : columns.value[pointed.value]));
</script>

<template>
  <figure class="stacked" :data-testid="testid">
    <figcaption class="title">{{ title }}</figcaption>
    <ul v-if="shownKeys.length > 0" class="legend" aria-label="Legend">
      <li v-for="(one, i) in shownKeys" :key="one.key"><span class="swatch" :style="{ background: colour(i) }" />{{ one.label }}</li>
    </ul>
    <div class="plot" role="img" :aria-label="`${title}: ${points.map((p) => `${p.label} ${format(p.total)}`).join(', ')}`" @pointerleave="pointed = undefined">
      <span class="scale top">{{ format(top) }}</span>
      <span class="scale zero">$0</span>
      <div class="grid" aria-hidden="true" />
      <div class="columns">
        <button
          v-for="(column, i) in columns" :key="column.point.bucket" type="button" class="column" :class="{ pointed: pointed === i }"
          :aria-label="`${column.point.label}: ${format(column.point.total)}`" :data-bucket="column.point.bucket" @pointerenter="pointed = i" @focus="pointed = i" @blur="pointed = undefined"
        >
          <span class="stack" :style="{ height: `${column.point.total <= 0 ? 0 : Math.max(2, (column.point.total / top) * 100)}%` }">
            <span v-for="(part, j) in column.parts" :key="j" class="part" :style="{ flexGrow: part, background: colour(j) }" />
          </span>
        </button>
      </div>
      <div v-if="shown && pointed !== undefined" class="tip" role="status" :style="{ left: `${Math.min(80, Math.max(20, ((pointed + 0.5) / columns.length) * 100))}%` }">
        <strong>{{ shown.point.label }} · {{ format(shown.point.total) }}</strong>
        <span v-for="(part, j) in shown.parts" v-show="part > 0" :key="j"><span class="swatch" :style="{ background: colour(j) }" />{{ shownKeys[j]?.label }}: {{ format(part) }}</span>
      </div>
    </div>
    <div class="labels" aria-hidden="true">
      <span v-for="(column, i) in columns" :key="column.point.bucket" class="label">{{ i % labelEvery === 0 ? column.point.label : '' }}</span>
    </div>
    <details class="table">
      <summary>As a table</summary>
      <table>
        <thead><tr><th>When</th><th>Total</th><th v-for="one in shownKeys" :key="one.key">{{ one.label }}</th></tr></thead>
        <tbody>
          <tr v-for="column in columns" :key="column.point.bucket"><td>{{ column.point.label }}</td><td>{{ format(column.point.total) }}</td><td v-for="(part, j) in column.parts" :key="j">{{ format(part) }}</td></tr>
        </tbody>
      </table>
    </details>
  </figure>
</template>

<style scoped>
.stacked { display: grid; gap: var(--space-2); margin: 0; min-width: 0; }
.title { font-size: var(--text-sm); font-weight: var(--weight-strong); }
.legend { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); margin: 0; padding: 0; list-style: none; color: var(--text-dim); font-size: var(--text-xs); }
.legend li { display: inline-flex; align-items: center; gap: 4px; }
.swatch { display: inline-block; width: 10px; height: 10px; margin-right: 4px; border-radius: 2px; }
.plot { position: relative; height: 180px; margin-left: 52px; }
.scale { position: absolute; left: -52px; width: 46px; color: var(--text-faint); font-size: var(--text-xs); text-align: right; font-variant-numeric: tabular-nums; }
.scale.top { top: -7px; }
.scale.zero { bottom: -7px; }
.grid { position: absolute; inset: 0; border-top: 1px dashed var(--border); border-bottom: 1px solid var(--border-strong); pointer-events: none; }
.columns { position: absolute; inset: 0; display: flex; gap: 2px; align-items: stretch; }
.column { display: flex; flex: 1; align-items: flex-end; justify-content: center; min-width: 0; padding: 0; border: 0; border-radius: var(--radius-sm); background: transparent; }
.column:hover, .column.pointed { background: var(--surface-2); }
.column:focus-visible { outline: none; box-shadow: var(--ring); }
.stack { display: flex; flex-direction: column-reverse; width: min(70%, 22px); overflow: hidden; border-radius: 4px 4px 0 0; transition: height var(--medium) var(--ease); }
.part { display: block; flex-basis: 0; min-height: 0; }
.tip {
  position: absolute; bottom: calc(100% + 6px); z-index: 2; display: grid; gap: 2px; min-width: 160px; padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-md);
  color: var(--text); font-size: var(--text-xs); white-space: nowrap; transform: translateX(-50%); pointer-events: none;
}
.labels { display: flex; gap: 2px; margin-left: 52px; }
.label { flex: 1; min-width: 0; overflow: visible; color: var(--text-faint); font-size: var(--text-xs); text-align: center; white-space: nowrap; }
.table summary { color: var(--text-dim); font-size: var(--text-xs); cursor: pointer; }
.table table { width: 100%; margin-top: var(--space-2); border-collapse: collapse; font-size: var(--text-sm); }
.table th, .table td { padding: 2px var(--space-2); border-bottom: 1px solid var(--border); text-align: left; }
</style>
