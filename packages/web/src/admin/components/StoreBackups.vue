<script setup lang="ts">
/**
 * A store's backups, newest first: where each is, its size, when it was made and why (left by a move, or kept when
 * its instance was removed: "orphaned", picked up again if the same system and instance are installed again), each
 * with Delete, asked first. Deleting an external one only takes it off the list (its tables stay in their schema);
 * `note` is what the hub said about the last delete.
 */
import type { StoreBackup, StoreBackupId } from '@fnloom/core';
import { computed, ref } from 'vue';
import { formatBytes } from '../../chat/logic/format.ts';
import { UiBadge, UiBanner, UiButton, fullTime, relativeTime } from '../../ui/index.ts';
import { backupWhere, backupWhy } from '../logic/stores.ts';
import ConfirmDialog from './ConfirmDialog.vue';

const props = withDefaults(defineProps<{ backups: readonly StoreBackup[]; now: number; busy?: boolean; note?: string }>(), { busy: false, note: '' });
const emit = defineEmits<{ delete: [backup: StoreBackupId] }>();

const asking = ref<StoreBackup | undefined>(undefined);
const confirmOpen = computed({ get: () => asking.value !== undefined, set: (isOpen) => { if (!isOpen) { asking.value = undefined; } } });
const confirmBody = computed(() => {
  const backup = asking.value;
  if (backup === undefined) { return ''; }
  return backup.where.placement === 'external'
    ? 'It leaves this list. Its tables stay in their schema in the external database: the hub never drops them, so drop them there if you want them gone.'
    : 'Its copy of the data is deleted for good.';
});
const ago = (at: number): string => { const text = relativeTime(at, props.now); return /^\d+[mhd]$/.test(text) ? `${text} ago` : text; };

function confirm(): void {
  const backup = asking.value;
  if (backup === undefined) { return; }
  emit('delete', backup.id);
  asking.value = undefined;
}
</script>

<template>
  <div class="backups">
    <UiBanner v-if="note !== ''" tone="accent" data-testid="backup-note">{{ note }}</UiBanner>
    <ul v-if="backups.length > 0" class="rows" data-testid="store-backup-list">
      <li v-for="backup in backups" :key="backup.id" class="row" :data-backup="backup.id">
        <div class="main">
          <span class="where">{{ backupWhere(backup) }}<UiBadge v-if="backup.orphaned" tone="warn" data-testid="backup-orphaned">Orphaned</UiBadge></span>
          <span class="meta">
            {{ backupWhy(backup) }} · <span :title="fullTime(backup.at)">{{ ago(backup.at) }}</span><template v-if="backup.bytes !== undefined"> · {{ formatBytes(backup.bytes) }}</template>
          </span>
          <code class="id">{{ backup.id }}</code>
        </div>
        <UiButton size="sm" variant="ghost" icon="trash" :disabled="busy" :aria-label="`Delete backup ${backup.id}`" data-testid="backup-delete" @click="asking = backup">Delete</UiButton>
      </li>
    </ul>
    <p v-else class="dim">No backups.</p>
    <ConfirmDialog v-model:open="confirmOpen" title="Delete this backup?" :body="confirmBody" confirm="Delete" :busy="busy" @confirm="confirm" />
  </div>
</template>

<style scoped>
.backups { display: grid; gap: var(--space-3); min-width: 0; }
.rows { display: grid; margin: 0; padding: 0; list-style: none; }
.rows > li + li { border-top: 1px solid var(--border); }
.row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-3); padding: var(--space-2) 0; min-width: 0; }
.main { display: grid; gap: 2px; flex: 1 1 14rem; min-width: 0; }
.where { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--text-sm); font-weight: var(--weight-medium); }
.meta { color: var(--text-dim); font-size: var(--text-sm); }
.id { min-width: 0; color: var(--text-faint); font-size: var(--text-xs); overflow-wrap: anywhere; }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
</style>
