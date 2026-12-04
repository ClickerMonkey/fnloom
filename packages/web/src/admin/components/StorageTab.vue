<script setup lang="ts">
/**
 * The Storage tab of a system's page (its default instance) and of an instance's page: reads the instance's store and
 * follows it while it settles or moves (`StorageStore`), draws it (`StoragePanel`), and moves it (`StoreMoveDialog`)
 * and deletes its backups. Closing the tab stops following.
 */
import type { InstanceName, StoreBackupId, StoreMoveAnswer, StorePlacementInput, SystemName } from '@fnloom/core';
import { onBeforeUnmount, ref, watch } from 'vue';
import { useStores } from '../../state/stores.ts';
import LoadState from './LoadState.vue';
import StoragePanel from './StoragePanel.vue';
import StoreMoveDialog from './StoreMoveDialog.vue';

const props = defineProps<{
  system: SystemName;
  /** The instance; its system's default instance when absent. */
  instance?: InstanceName | undefined;
  now: number;
}>();

const { admin, toasts } = useStores();
const storage = admin.storage;
const moveOpen = ref(false);
watch([() => props.system, () => props.instance], ([system, instance]) => { void storage.open(system, instance); }, { immediate: true });
onBeforeUnmount(() => { storage.close(); });

async function move(to: StorePlacementInput): Promise<void> {
  const result = await storage.move(to);
  if (!result.ok) { toasts.error(result.problem); }
}

async function answer(choice: StoreMoveAnswer): Promise<void> {
  const result = await storage.answer(choice);
  if (!result.ok) { toasts.error(result.problem); }
}

async function deleteBackup(backup: StoreBackupId): Promise<void> {
  if (await storage.deleteBackup(backup)) { toasts.ok('Backup deleted'); } else { toasts.error(storage.deleting.problem.value); }
}
</script>

<template>
  <LoadState
    :loading="storage.view.loading.value" :problem="storage.view.problem.value" :ready="storage.view.value.value !== undefined" :empty="false" :lines="6"
    @retry="storage.open(system, instance)"
  >
    <template v-if="storage.view.value.value">
      <StoragePanel
        :view="storage.view.value.value" :now="now" :deleting="storage.deleting.busy.value" :deleted-note="storage.deletedNote.value"
        @refresh="storage.refresh()" @move="moveOpen = true" @delete-backup="deleteBackup"
      />
      <StoreMoveDialog
        v-model:open="moveOpen" :view="storage.view.value.value" :busy="storage.moveTask.busy.value" :answering="storage.answering.busy.value"
        :problem="storage.moveTask.problem.value" @move="move" @answer="answer"
      />
    </template>
  </LoadState>
</template>
