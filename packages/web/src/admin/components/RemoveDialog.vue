<script setup lang="ts">
/**
 * Asks before removing a system or one instance. For a system that keeps a store of its own it also asks what becomes
 * of its data: "Keep its data" (preselected: the store stays where it is, listed under Backups as orphaned, and
 * installing the same system and instance again picks it up) or "Delete its data" (the hub's file or the system's
 * store folder; an external database is never dropped, only forgotten). `confirm` gives the choice, `undefined` for a
 * system without a store.
 */
import { ref, useId, watch } from 'vue';
import { UiButton, UiDialog } from '../../ui/index.ts';

const props = withDefaults(defineProps<{ title: string; body: string; busy?: boolean; keepsStore?: boolean }>(), { busy: false, keepsStore: false });
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ confirm: [keepStore: boolean | undefined] }>();
const keep = ref(true);
const name = `remove-store-${useId()}`;
watch(open, (isOpen) => { if (isOpen) { keep.value = true; } });

const CHOICES = [
  { keep: true, label: 'Keep its data', line: 'Its store stays where it is, listed under Backups. Installing it again under the same name picks it up.' },
  { keep: false, label: 'Delete its data', line: 'Its store is deleted for good. An external database is never dropped: its tables stay in their schema.' },
] as const;

function confirm(): void {
  emit('confirm', props.keepsStore ? keep.value : undefined);
}
</script>

<template>
  <UiDialog v-model:open="open" :title="title" role="alertdialog" width="460px">
    <div class="body">
      <p class="text">{{ body }}</p>
      <fieldset v-if="keepsStore" class="choices" data-testid="remove-store">
        <legend class="question">Its own data</legend>
        <label v-for="choice in CHOICES" :key="String(choice.keep)" class="choice" :class="{ on: keep === choice.keep }" :data-testid="choice.keep ? 'remove-keep' : 'remove-delete'">
          <input type="radio" :name="name" :checked="keep === choice.keep" @change="keep = choice.keep">
          <span class="words"><span class="label">{{ choice.label }}</span><span class="line">{{ choice.line }}</span></span>
        </label>
      </fieldset>
    </div>
    <template #footer>
      <UiButton variant="ghost" @click="open = false">Cancel</UiButton>
      <UiButton variant="danger" :loading="busy" data-testid="confirm" @click="confirm">Remove</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.body { display: grid; gap: var(--space-3); }
.text { margin: 0; color: var(--text-dim); }
.choices { display: grid; gap: var(--space-2); min-width: 0; margin: 0; padding: 0; border: 0; }
.question { padding: 0; margin-bottom: var(--space-1); font-weight: var(--weight-strong); }
.choice {
  display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--space-3); align-items: start; padding: var(--space-3);
  border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); cursor: pointer;
}
.choice.on { border-color: var(--accent); background: var(--accent-soft); }
.choice:focus-within { box-shadow: var(--ring); }
.choice input { margin: 3px 0 0; accent-color: var(--accent); }
.words { display: grid; gap: 2px; min-width: 0; }
.label { font-weight: var(--weight-medium); }
.line { color: var(--text-dim); font-size: var(--text-sm); }
</style>
