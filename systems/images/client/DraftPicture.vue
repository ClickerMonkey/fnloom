<script setup lang="ts">
/**
 * A picture being made, drawn under its run while the model works: the latest draft the run reported as its progress
 * (a hub resource kept beside the image's versions), with the run's words for it ("Draft 1 of 2"); while there is no
 * draft yet, a quiet placeholder. The run card's own line says what is happening; this only shows the picture forming.
 */
import { APP_COMPONENTS } from '@fnloom/sdk';
import { computed, inject } from 'vue';
import { readDraft } from '../shared/index.ts';

const props = defineProps<{
  /** The run's progress message, which carries the latest draft. */
  message?: string | undefined;
  run?: string | undefined;
}>();

const parts = inject(APP_COMPONENTS, undefined);
const draft = computed(() => readDraft(props.message));
const words = computed(() => (props.message ?? '').replace(/\s*\[[^\]]*\]\s*$/, ''));
</script>

<template>
  <figure class="draft" data-testid="image-draft" :data-uri="draft">
    <component :is="parts.Image" v-if="draft && parts" :src="draft" :uri="draft" :name="words || 'Draft'" mime="image/png" where="result" :run="run" size="fit" :actions="false" />
    <div v-else class="empty" aria-hidden="true" />
    <figcaption>{{ draft ? words : 'Making the picture…' }}</figcaption>
  </figure>
</template>

<style scoped>
.draft { display: grid; gap: var(--space-1); margin: 0; max-width: 28rem; opacity: 0.85; }
.empty { aspect-ratio: 1; border-radius: var(--radius-md); background: var(--surface-2); }
figcaption { color: var(--text-faint); font-size: var(--text-xs); }
</style>
