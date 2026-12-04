<script setup lang="ts">
/**
 * The bar over the context list while items are selected: how many, an optional reason (kept in each item's status
 * history), and the actions the selection allows, each saying how many items it applies to ("Approve 3"). Confirming a
 * removal asks first, since it removes the items for good. Clearing empties the selection.
 */
import type { ContextStatusAction } from '@fnloom/core';
import { computed, ref } from 'vue';
import ConfirmDialog from '../../admin/components/ConfirmDialog.vue';
import { UiButton, UiInput } from '../../ui/index.ts';
import type { BulkAction } from '../logic/review.ts';

const props = withDefaults(defineProps<{ count: number; actions: readonly BulkAction[]; busy?: boolean }>(), { busy: false });
const emit = defineEmits<{ act: [action: ContextStatusAction, names: BulkAction['names'], reason: string | undefined]; clear: [] }>();
const reason = ref('');
const confirming = ref<BulkAction | undefined>(undefined);
const confirmOpen = computed({ get: () => confirming.value !== undefined, set: (open) => { if (!open) { confirming.value = undefined; } } });

function act(action: BulkAction): void {
  if (action.action === 'confirm_removal') { confirming.value = action; return; }
  send(action);
}

function send(action: BulkAction): void {
  const why = reason.value.trim();
  emit('act', action.action, action.names, why === '' ? undefined : why);
  confirming.value = undefined;
  reason.value = '';
}

const removing = computed(() => confirming.value?.names.length ?? 0);
const none = computed(() => props.actions.length === 0);
</script>

<template>
  <div class="bulk" role="toolbar" aria-label="Selected context" data-testid="context-bulk">
    <div class="head">
      <span class="count" data-testid="context-bulk-count">{{ count }} selected</span>
      <UiButton size="sm" variant="ghost" icon="x" data-testid="context-bulk-clear" @click="emit('clear')">Clear</UiButton>
    </div>
    <UiInput v-model="reason" label="Reason" hide-label placeholder="Reason (optional), kept in each item's history" size="sm" class="reason" data-testid="context-bulk-reason" />
    <div class="actions">
      <p v-if="none" class="none">None of the selected items can be changed from here.</p>
      <UiButton
        v-for="action in actions" :key="action.action" size="sm" :variant="action.danger ? 'danger' : 'secondary'" :icon="action.icon" :loading="busy"
        :data-action="action.action" data-testid="context-bulk-action" @click="act(action)"
      >
        {{ action.label }} {{ action.names.length }}
      </UiButton>
    </div>
    <ConfirmDialog
      v-model:open="confirmOpen" :title="`Remove ${removing} ${removing === 1 ? 'item' : 'items'} for good?`"
      body="Their systems or resources dropped them. Removing them deletes their records, links and search entries; this can't be undone."
      confirm="Remove" :busy="busy" @confirm="confirming && send(confirming)"
    />
  </div>
</template>

<style scoped>
.bulk {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--space-2) var(--space-3); padding: var(--space-2) var(--space-3);
  border: 1px solid color-mix(in oklab, var(--accent) 40%, var(--border)); border-radius: var(--radius); background: color-mix(in oklab, var(--accent) 6%, var(--surface));
}
.head { display: flex; align-items: center; gap: var(--space-2); }
.count { font-size: var(--text-sm); font-weight: var(--weight-medium); white-space: nowrap; }
.reason { min-width: 0; }
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); }
.none { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
@media (max-width: 799.98px) {
  .bulk { grid-template-columns: minmax(0, 1fr); }
  .head { justify-content: space-between; }
  .actions { justify-content: flex-start; }
}
</style>
