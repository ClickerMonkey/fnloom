<script setup lang="ts">
/**
 * What a dry run found, nothing kept: how many files were listed, what the rules drop (with why), what is left to
 * decide and what deciding would take (calls and an estimate), and a few names of each. With a sample, what the
 * decider said about one batch.
 */
import type { SourcePreview } from '@fnloom/core';
import { computed } from 'vue';
import { UiBadge, UiBanner } from '../../../ui/index.ts';
import { estimateText, filesText } from '../logic/sources.ts';

const props = defineProps<{ preview: SourcePreview }>();
const lines = computed(() => {
  const counts = props.preview.counts;
  return [
    { label: 'Listed', value: counts.listed },
    { label: 'Ruled out by the rules', value: counts.ruledOut },
    { label: 'To decide', value: props.preview.toDecide },
    { label: 'Would be imported', value: counts.included },
    { label: 'Already excluded', value: counts.excluded },
    { label: 'Gone at the source', value: counts.gone },
  ].filter((line) => line.label === 'Listed' || line.value > 0);
});
</script>

<template>
  <section class="preview" data-testid="source-preview" aria-label="Dry run">
    <UiBanner v-if="preview.problem" tone="warn">{{ preview.problem }}</UiBanner>
    <dl class="counts">
      <div v-for="line in lines" :key="line.label"><dt>{{ line.label }}</dt><dd>{{ line.value.toLocaleString('en-US') }}</dd></div>
    </dl>
    <p class="estimate" data-testid="source-estimate">{{ estimateText(preview) }}</p>
    <details v-if="preview.samples.ruledOut.length > 0">
      <summary>Ruled out ({{ filesText(preview.counts.ruledOut) }})</summary>
      <ul><li v-for="one in preview.samples.ruledOut" :key="one.path"><code>{{ one.path }}</code> — {{ one.reason }}</li></ul>
    </details>
    <details v-if="preview.samples.toDecide.length > 0">
      <summary>To decide</summary>
      <ul><li v-for="path in preview.samples.toDecide" :key="path"><code>{{ path }}</code></li></ul>
    </details>
    <details v-if="preview.samples.included.length > 0">
      <summary>Would be imported</summary>
      <ul><li v-for="path in preview.samples.included" :key="path"><code>{{ path }}</code></li></ul>
    </details>
    <div v-if="preview.sampled && preview.sampled.length > 0" class="sampled" data-testid="source-sampled">
      <h4>What the decider said about one batch (not kept)</h4>
      <ul>
        <li v-for="one in preview.sampled" :key="one.path">
          <UiBadge :tone="one.include ? 'ok' : 'danger'">{{ one.include ? 'Include' : 'Skip' }}</UiBadge>
          <code>{{ one.path }}</code>
          <span v-if="one.reason" class="dim">{{ one.reason }}</span>
          <span v-else-if="one.probability !== undefined" class="dim">{{ Math.round(one.probability * 100) }}% yes</span>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.preview { display: grid; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-2, var(--surface)); }
.counts { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--space-2); margin: 0; }
.counts div { display: grid; }
.counts dt { color: var(--text-dim); font-size: var(--text-xs); }
.counts dd { margin: 0; font-size: var(--text-lg); font-weight: var(--weight-semibold); }
.estimate { margin: 0; }
ul { margin: var(--space-1) 0 0; padding-left: var(--space-4); font-size: var(--text-sm); }
.sampled h4 { margin: 0; font-size: var(--text-sm); }
.sampled li { display: flex; gap: var(--space-2); align-items: center; list-style: none; margin-left: calc(var(--space-4) * -1); }
.dim { color: var(--text-dim); }
code { overflow-wrap: anywhere; }
</style>
