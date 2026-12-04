<script setup lang="ts">
/**
 * The admin's setting "New context from systems and resources": what a new item a system declares, or one made from a
 * resource, starts as. Active (in use at once, as before), pending approval (an admin approves each in Review), or
 * hidden (off until an admin restores it). Memory people write is always active at once. Says who set it and when.
 */
import type { NewContextStatus, NewContextStatusView } from '@fnloom/core';
import { computed } from 'vue';
import { relativeTime, UiCard, UiSegmented } from '../../ui/index.ts';
import { NEW_STATUS_WORDS } from '../logic/review.ts';

const props = withDefaults(defineProps<{ view: NewContextStatusView | undefined; now: number; busy?: boolean; problem?: string; nameOf?: (actor: string) => string }>(), { busy: false, problem: '', nameOf: (actor: string) => actor });
const emit = defineEmits<{ change: [value: NewContextStatus] }>();

const options = Object.entries(NEW_STATUS_WORDS).flatMap(([value, words]) => (isStatus(value) ? [{ value, label: words.label }] : []));
const value = computed({
  get: (): NewContextStatus => props.view?.value ?? 'active',
  set: (next: NewContextStatus) => { if (next !== props.view?.value) { emit('change', next); } },
});
const setBy = computed(() => (props.view?.setBy === undefined || props.view.updatedAt === undefined ? '' : `Set by ${props.nameOf(props.view.setBy)} ${relativeTime(props.view.updatedAt, props.now)}.`));

function isStatus(text: string): text is NewContextStatus {
  return Object.hasOwn(NEW_STATUS_WORDS, text);
}
</script>

<template>
  <UiCard title="New context from systems and resources" subtitle="What an item a system declares, or one made from a resource, starts as. Memory people write is always active at once." compact data-testid="new-context-setting">
    <div class="body">
      <UiSegmented v-model="value" :options="options" label="New context starts as" :class="{ busy }" />
      <p class="about" data-testid="new-context-about">{{ NEW_STATUS_WORDS[value].about }} <span v-if="setBy !== ''" class="dim">{{ setBy }}</span></p>
      <p v-if="problem !== ''" class="problem" role="alert">{{ problem }}</p>
    </div>
  </UiCard>
</template>

<style scoped>
.body { display: grid; gap: var(--space-2); justify-items: start; min-width: 0; }
.body > :first-child { max-width: 100%; overflow-x: auto; }
.busy { opacity: 0.7; pointer-events: none; }
.about { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.dim { color: var(--text-faint); }
.problem { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
