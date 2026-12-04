<script setup lang="ts">
/**
 * Merging a duplicate pair: pick the item to keep (the newer one at first), give a reason if you like, and merge. The
 * other item is hidden, and the links people drew to it and the mentions of it move to the one kept.
 */
import type { ContextMergeArgs, ContextReviewEntry } from '@fnloom/core';
import { computed, ref, watch } from 'vue';
import { UiButton, UiDialog, UiInput } from '../../ui/index.ts';

const props = withDefaults(defineProps<{ entry: ContextReviewEntry | undefined; busy?: boolean; problem?: string }>(), { busy: false, problem: '' });
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ merge: [args: ContextMergeArgs] }>();

const keep = ref<'item' | 'other'>('other');
const reason = ref('');
watch(open, (now) => { if (now) { keep.value = 'other'; reason.value = ''; } });

const choices = computed(() => {
  const { item, other } = props.entry ?? {};
  if (item === undefined || other === undefined) { return []; }
  return [
    { value: 'other' as const, record: other, label: 'Keep the newer' },
    { value: 'item' as const, record: item, label: 'Keep the older' },
  ];
});

function merge(): void {
  const { item, other } = props.entry ?? {};
  if (item === undefined || other === undefined) { return; }
  const [kept, dropped] = keep.value === 'other' ? [other, item] : [item, other];
  const why = reason.value.trim();
  emit('merge', { keep: kept.name, drop: dropped.name, ...(why === '' ? {} : { reason: why }) });
}
</script>

<template>
  <UiDialog v-model:open="open" title="Merge these items" description="Keep one. The other is hidden, and its links and mentions move to the one you keep." width="560px">
    <div class="body" data-testid="merge-dialog">
      <div class="choices" role="radiogroup" aria-label="Which to keep">
        <label v-for="choice in choices" :key="choice.value" class="choice" :class="{ chosen: keep === choice.value }" :data-keep="choice.value" data-testid="merge-choice">
          <input v-model="keep" type="radio" name="keep" :value="choice.value" />
          <span class="words">
            <span class="label">{{ choice.label }}</span>
            <span class="title">{{ choice.record.title }}</span>
            <code class="name">{{ choice.record.name }}</code>
          </span>
        </label>
      </div>
      <UiInput v-model="reason" label="Reason (optional)" placeholder="Kept in the hidden item's history" data-testid="merge-reason" />
      <p v-if="problem !== ''" class="problem" role="alert">{{ problem }}</p>
    </div>
    <template #footer>
      <UiButton variant="ghost" @click="open = false">Cancel</UiButton>
      <UiButton variant="primary" :loading="busy" data-testid="merge-save" @click="merge">Merge</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.body { display: grid; gap: var(--space-3); }
.choices { display: grid; gap: var(--space-2); }
.choice { display: flex; align-items: flex-start; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); cursor: pointer; }
.choice.chosen { border-color: var(--accent); background: var(--accent-soft); }
.choice input { margin-top: 3px; accent-color: var(--accent); }
.words { display: grid; gap: 2px; min-width: 0; }
.label { color: var(--text-faint); font-size: var(--text-xs); font-weight: var(--weight-medium); }
.title { font-size: var(--text-sm); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.name { color: var(--text-dim); font-size: var(--text-xs); overflow-wrap: anywhere; }
.problem { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
