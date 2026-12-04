<script setup lang="ts">
/**
 * A compaction opened from its line: the summary the model reads in place of the messages before it (as markdown),
 * what it cost and which model wrote it and why, and, on the one in force, Undo compaction (the hub refuses when the
 * full chat wouldn't fit the chat's model, and says why).
 */
import type { Compaction } from '@fnloom/core';
import { computed } from 'vue';
import { fullTime, UiBanner, UiButton, UiDialog, UiMarkdown } from '../../ui/index.ts';
import { compactionFacts, compactionLine } from '../logic/compaction.ts';

const props = withDefaults(defineProps<{
  compaction: Compaction | undefined;
  /** It is the one in force: it can be undone. */
  inForce: boolean;
  busy?: boolean;
  /** Why the last undo was refused. */
  problem?: string;
}>(), { busy: false, problem: '' });
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ undo: [compaction: Compaction] }>();

const facts = computed(() => (props.compaction === undefined ? [] : compactionFacts(props.compaction)));
const title = computed(() => (props.compaction?.status === 'failed' ? 'Couldn’t compact' : 'Compaction summary'));
</script>

<template>
  <UiDialog v-model:open="open" :title="title" :description="compaction ? fullTime(compaction.createdAt) : ''" width="min(720px, 96vw)">
    <div v-if="compaction" class="content" data-testid="compaction-dialog">
      <UiBanner v-if="compaction.status === 'failed'" tone="warn">{{ compactionLine(compaction).text }}</UiBanner>
      <UiBanner v-else-if="compaction.undone" tone="neutral">Undone: the model reads the full messages again.</UiBanner>
      <UiBanner v-else-if="compaction.cutShort" tone="warn">The summary stopped at its cap, so its end may be missing.</UiBanner>
      <dl class="facts" data-testid="compaction-facts">
        <template v-for="fact in facts" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></template>
      </dl>
      <div v-if="compaction.summary !== ''" class="summary" data-testid="compaction-summary"><UiMarkdown :source="compaction.summary" /></div>
      <UiBanner v-if="problem !== ''" tone="danger" data-testid="compaction-problem">{{ problem }}</UiBanner>
    </div>
    <template #footer>
      <UiButton variant="ghost" @click="open = false">Close</UiButton>
      <UiButton v-if="compaction && inForce" icon="undo" :loading="busy" data-testid="undo-compaction" @click="emit('undo', compaction)">Undo compaction</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.content { display: grid; gap: var(--space-4); min-width: 0; }
.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--space-1) var(--space-4); margin: 0; font-size: var(--text-sm); }
.facts dt { color: var(--text-dim); }
.facts dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.summary { min-width: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
@media (max-width: 420px) { .facts { grid-template-columns: minmax(0, 1fr); } .facts dt { margin-top: var(--space-1); } }
</style>
