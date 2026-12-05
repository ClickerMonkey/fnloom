<script setup lang="ts">
/**
 * One breakdown of spend (by source, owner, group, model, person, kind of work, or a top list) as horizontal bars
 * sorted by spend, each with its amount, calls and computer time; a row may link somewhere (an item, a source's files).
 * A CSV button saves the rows behind it.
 */
import type { CostSlice } from '@fnloom/core';
import type { RouteLocationRaw } from 'vue-router';
import { computed } from 'vue';
import { UiButton } from '../../../ui/index.ts';
import { download, duration, money, slicesCsv } from '../../logic/insight.ts';

const props = withDefaults(defineProps<{
  title: string;
  slices: readonly CostSlice[];
  /** Where a row links, if anywhere. */
  linkOf?: ((slice: CostSlice) => RouteLocationRaw | undefined) | undefined;
  empty?: string;
  testid?: string;
}>(), { linkOf: undefined, empty: 'No spend in this window.', testid: 'breakdown' });

const most = computed(() => Math.max(0, ...props.slices.map((slice) => slice.cost)));
const width = (slice: CostSlice): string => `${most.value <= 0 ? 0 : Math.max(1, (slice.cost / most.value) * 100)}%`;
</script>

<template>
  <section class="breakdown" :data-testid="testid">
    <header class="head">
      <h3 class="title">{{ title }}</h3>
      <UiButton v-if="slices.length > 0" size="sm" variant="ghost" icon="download" :data-testid="`${testid}-csv`" @click="download(`${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`, slicesCsv(title, slices))">CSV</UiButton>
    </header>
    <p v-if="slices.length === 0" class="dim">{{ empty }}</p>
    <ol v-else class="rows">
      <li v-for="(slice, i) in slices" :key="slice.key" class="row">
        <span class="label">
          <RouterLink v-if="linkOf?.(slice)" :to="linkOf(slice)!">{{ slice.label }}</RouterLink>
          <template v-else>{{ slice.label }}</template>
        </span>
        <span class="bar" aria-hidden="true"><span class="fill" :style="{ width: width(slice), background: `var(--chart-${(i % 8) + 1})` }" /></span>
        <span class="amount">{{ money(slice.cost) }}</span>
        <span class="dim">{{ slice.calls }} calls<template v-if="slice.computeMs > 0"> · {{ duration(slice.computeMs) }}</template></span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.breakdown { display: grid; align-content: start; gap: var(--space-2); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.title { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-strong); }
.rows { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.row { display: grid; grid-template-columns: minmax(80px, 1.2fr) minmax(60px, 2fr) auto; align-items: center; gap: 2px var(--space-2); font-size: var(--text-sm); }
.row .dim { grid-column: 1 / -1; }
.label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar { height: 8px; overflow: hidden; border-radius: var(--radius-full); background: var(--surface-3); }
.fill { display: block; height: 100%; border-radius: inherit; }
.amount { font-variant-numeric: tabular-nums; text-align: right; }
.dim { margin: 0; color: var(--text-faint); font-size: var(--text-xs); }
</style>
