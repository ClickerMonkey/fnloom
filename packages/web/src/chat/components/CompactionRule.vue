<script setup lang="ts">
/**
 * A compaction's line across the thread, where it happened: "Compacted 142k → 6k tokens · Compact now · gpt-4.1" (or
 * "Compacting…" while the summary is written, or why it failed). The messages above it stay as they were; from here on
 * the model reads a summary of them. Clicking it opens the summary.
 */
import type { Compaction } from '@fnloom/core';
import { computed } from 'vue';
import { fullTime, UiIcon, UiSpinner } from '../../ui/index.ts';
import { compactionLine } from '../logic/compaction.ts';

const props = defineProps<{ compaction: Compaction }>();
const emit = defineEmits<{ open: [compaction: Compaction] }>();

const line = computed(() => compactionLine(props.compaction));
</script>

<template>
  <div class="compaction" :class="line.tone" role="separator" :aria-label="line.text" data-testid="compaction-line" :data-compaction="compaction.id">
    <span class="rule" aria-hidden="true" />
    <button type="button" class="label" :title="`${line.text} · ${fullTime(compaction.createdAt)}`" :disabled="line.tone === 'running'" @click="emit('open', compaction)">
      <UiSpinner v-if="line.tone === 'running'" :size="12" label="Compacting" />
      <UiIcon v-else :name="line.tone === 'failed' ? 'warning' : 'layers'" :size="14" />
      <span class="text">{{ line.text }}</span>
    </button>
    <span class="rule" aria-hidden="true" />
  </div>
</template>

<style scoped>
.compaction { display: flex; align-items: center; gap: var(--space-3); color: var(--text-dim); font-size: var(--text-xs); font-weight: var(--weight-medium); }
.rule { flex: 1; min-width: var(--space-4); height: 0; border-top: 1px dashed var(--border); }
.label {
  display: inline-flex; flex: 0 1 auto; align-items: center; gap: var(--space-2); min-width: 0; padding: var(--space-1) var(--space-3); border: 1px solid var(--border);
  border-radius: var(--radius-full); background: var(--surface); color: inherit; font: inherit; text-align: left; cursor: pointer;
  transition: border-color var(--fast) var(--ease), color var(--fast) var(--ease);
}
.label:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.label:disabled { cursor: default; }
.text { min-width: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.failed { color: var(--warn); }
.undone { opacity: 0.6; }
.undone .text { text-decoration: line-through; }
</style>
