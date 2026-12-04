<script setup lang="ts">
/** JSON as a tree that folds; text that isn't valid JSON says why (its Source tab still shows it). */
import { computed } from 'vue';
import JsonNode from './JsonNode.vue';

const props = defineProps<{ text: string }>();
const parsed = computed((): { ok: true; value: unknown } | { ok: false; problem: string } => {
  try {
    const value: unknown = JSON.parse(props.text);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, problem: error instanceof Error ? error.message : 'It isn\'t valid JSON.' };
  }
});
</script>

<template>
  <ul v-if="parsed.ok" class="json"><JsonNode :value="parsed.value" :depth="0" /></ul>
  <p v-else class="bad">This isn't valid JSON ({{ parsed.problem }}). The Source tab shows it as it is.</p>
</template>

<style scoped>
.json { margin: 0; padding: var(--space-3); max-height: 70vh; overflow: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--code-bg, var(--surface)); font: var(--text-xs)/1.7 var(--mono); list-style: none; }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
