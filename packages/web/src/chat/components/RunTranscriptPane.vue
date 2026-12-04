<script setup lang="ts">
/**
 * A run's transcript loaded from the hub and kept live until the run settles (`useTranscript`), for the run details'
 * Transcript tab and the llm fn page's "Run with these args": a skeleton while it loads, the problem with Retry, then
 * `RunTranscriptView`.
 */
import type { RunId } from '@fnloom/core';
import { useTranscript } from '../../fns/state/transcript.ts';
import { UiBanner, UiButton, UiSkeleton } from '../../ui/index.ts';
import RunTranscriptView from './RunTranscriptView.vue';

const props = defineProps<{ run: RunId }>();
const emit = defineEmits<{ run: [id: RunId] }>();
const { transcript, loading, problem, reload } = useTranscript(() => props.run);
</script>

<template>
  <div class="pane" data-testid="run-transcript-pane">
    <UiBanner v-if="problem !== ''" tone="danger">
      {{ problem }}
      <template #actions><UiButton size="sm" variant="ghost" @click="reload()">Retry</UiButton></template>
    </UiBanner>
    <RunTranscriptView v-if="transcript" :transcript="transcript" @run="emit('run', $event)" />
    <UiSkeleton v-else-if="loading" shape="lines" :lines="5" />
  </div>
</template>

<style scoped>
.pane { display: grid; gap: var(--space-3); min-width: 0; }
</style>
