<script setup lang="ts">
/**
 * Pick what a source syncs from, by its kind: a .zip, files, or a folder on this computer. A folder is picked with
 * the browser's folder picker where it has one (Chrome and Edge; the folder is remembered for later syncs), else with a
 * folder upload input, picked each time. Emits what was picked; reads nothing itself.
 */
import type { SourceKind } from '@fnloom/core';
import { computed, ref } from 'vue';
import { UiButton } from '../../../ui/index.ts';
import { folderPicker } from '../logic/handles.ts';
import type { SourcePick } from '../state/sources.ts';

const props = withDefaults(defineProps<{ kind: SourceKind; label?: string; disabled?: boolean; variant?: 'primary' | 'secondary' | 'ghost' }>(), { label: '', disabled: false, variant: 'secondary' });
const emit = defineEmits<{ picked: [pick: SourcePick] }>();

const zipInput = ref<HTMLInputElement | null>(null);
const filesInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);
const words = computed(() => props.label !== '' ? props.label : props.kind === 'zip' ? 'Choose a .zip' : props.kind === 'files' ? 'Choose files' : 'Choose a folder');
const icon = computed(() => (props.kind === 'zip' ? 'archive' : props.kind === 'files' ? 'file' : 'folder'));

async function choose(): Promise<void> {
  if (props.kind === 'zip') { zipInput.value?.click(); return; }
  if (props.kind === 'files') { filesInput.value?.click(); return; }
  const picker = folderPicker(window);
  if (picker === undefined) { folderInput.value?.click(); return; }
  try {
    emit('picked', { kind: 'folder', handle: await picker({ mode: 'read' }) });
  } catch {
    // the person closed the picker
  }
}

function chosen(event: Event, as: 'zip' | 'files' | 'folder-files'): void {
  const input = event.target instanceof HTMLInputElement ? event.target : undefined;
  const files = [...(input?.files ?? [])];
  if (input !== undefined) { input.value = ''; }
  if (files.length === 0) { return; }
  if (as === 'zip') { const [file] = files; if (file !== undefined) { emit('picked', { kind: 'zip', file }); } return; }
  emit('picked', as === 'files' ? { kind: 'files', files } : { kind: 'folder-files', files });
}
</script>

<template>
  <span class="source-picker">
    <UiButton :variant="variant" :icon="icon" :disabled="disabled" data-testid="source-pick" @click="choose">{{ words }}</UiButton>
    <input ref="zipInput" type="file" accept=".zip,application/zip" hidden data-testid="source-pick-zip" @change="chosen($event, 'zip')" />
    <input ref="filesInput" type="file" multiple hidden data-testid="source-pick-files" @change="chosen($event, 'files')" />
    <input ref="folderInput" type="file" webkitdirectory multiple hidden data-testid="source-pick-folder" @change="chosen($event, 'folder-files')" />
  </span>
</template>

<style scoped>
.source-picker { display: inline-flex; }
</style>
