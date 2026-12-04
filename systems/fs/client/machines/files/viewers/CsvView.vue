<script setup lang="ts">
/** CSV (or TSV) as a table: the first row as its header, the first 2000 rows, wide tables scrolling sideways. */
import { computed } from 'vue';
import { parseCsv } from '../logic.ts';

const props = defineProps<{ text: string }>();
const table = computed(() => parseCsv(props.text));
const head = computed(() => table.value.rows[0] ?? []);
const body = computed(() => table.value.rows.slice(1));
</script>

<template>
  <div class="scroll">
    <table class="table">
      <thead><tr><th class="n">#</th><th v-for="(cell, i) in head" :key="i">{{ cell }}</th></tr></thead>
      <tbody><tr v-for="(row, r) in body" :key="r"><td class="n">{{ r + 1 }}</td><td v-for="(cell, i) in row" :key="i">{{ cell }}</td></tr></tbody>
    </table>
  </div>
  <p v-if="table.truncated" class="note">Only the first rows are shown.</p>
</template>

<style scoped>
.scroll { max-width: 100%; max-height: 70vh; overflow: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.table { border-collapse: collapse; font-size: var(--text-xs); }
th, td { padding: 4px 10px; border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; max-width: 28em; overflow: hidden; text-overflow: ellipsis; }
th { position: sticky; top: 0; background: var(--surface-2); font-weight: 600; }
.n { color: var(--text-dim); text-align: right; font-variant-numeric: tabular-nums; }
.note { margin: var(--space-2) 0 0; color: var(--text-dim); font-size: var(--text-xs); }
</style>
