<script setup lang="ts">
/**
 * A picture's actions as a bar of buttons (under the picture opened large) or as a menu list (its corner menu),
 * grouped (open, chat, edit, share) with a line between groups. A running action shows as busy and blocks the rest.
 */
import { computed, ref } from 'vue';
import UiIcon from '../UiIcon.vue';
import { groupActions, type ImageActionItem } from './actions.ts';

const props = withDefaults(defineProps<{ actions: readonly ImageActionItem[]; layout?: 'bar' | 'menu' }>(), { layout: 'bar' });
const emit = defineEmits<{ ran: [id: string] }>();

const groups = computed(() => groupActions(props.actions));
const busy = ref<string | undefined>(undefined);

async function run(item: ImageActionItem): Promise<void> {
  if (busy.value !== undefined) { return; }
  busy.value = item.id;
  emit('ran', item.id);
  try {
    await item.run();
  } finally {
    busy.value = undefined;
  }
}
</script>

<template>
  <div class="image-actions" :class="layout" :role="layout === 'menu' ? 'menu' : 'toolbar'" aria-label="Picture actions" data-testid="image-actions">
    <template v-for="(group, g) in groups" :key="g">
      <span v-if="g > 0" class="separator" :role="layout === 'menu' ? 'separator' : undefined" aria-hidden="true" />
      <button
        v-for="item in group" :key="item.id" type="button" class="action" :role="layout === 'menu' ? 'menuitem' : undefined"
        :data-action="item.id" :aria-busy="busy === item.id ? 'true' : undefined" :disabled="busy !== undefined && busy !== item.id" @click="run(item)"
      >
        <UiIcon :name="item.icon" :size="16" class="icon" />
        <span class="label">{{ item.label }}</span>
      </button>
    </template>
  </div>
</template>

<style scoped>
.image-actions.bar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 2px; max-width: 100%; padding: 4px;
  border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface-2);
}
.image-actions.menu { display: grid; min-width: 200px; padding: var(--space-1); }
.action {
  display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 12px; border: 0; border-radius: var(--radius);
  background: transparent; color: var(--text); font: inherit; font-size: var(--text-sm); white-space: nowrap; cursor: pointer;
  transition: background-color var(--fast) var(--ease);
}
.menu .action { justify-content: flex-start; gap: var(--space-3); height: 36px; padding: 0 var(--space-3); border-radius: var(--radius-sm); font-size: var(--text-md); }
.action:hover:not(:disabled) { background: var(--surface-3); }
.menu .action:hover:not(:disabled) { background: var(--surface-2); }
.action:focus-visible { outline: none; box-shadow: var(--ring); }
.action:disabled { opacity: 0.45; cursor: default; }
.action[aria-busy='true'] { color: var(--accent); }
.action[aria-busy='true'] .icon { animation: ui-pulse 1s infinite; }
.icon { color: var(--text-dim); }
.separator { align-self: stretch; width: 1px; margin: 6px 4px; background: var(--border); }
.menu .separator { width: auto; height: 1px; margin: var(--space-1) var(--space-2); }
</style>
