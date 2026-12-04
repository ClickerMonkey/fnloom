<script setup lang="ts">
/** A git diff drawn with fs's own diff view (`DiffBody`): its hunks, line numbers both sides, gaps between them. */
import { computed } from 'vue';
import DiffBody from '../../DiffBody.vue';
import { blockStats, patchBlocks } from '../../diff.ts';

const props = defineProps<{ diff: string; label: string; binary?: boolean; truncated?: boolean }>();
const blocks = computed(() => patchBlocks(props.diff));
const stats = computed(() => blockStats(blocks.value));
</script>

<template>
  <div class="patch">
    <p v-if="binary" class="note">A binary file changed; there are no lines to show.</p>
    <p v-else-if="blocks.length === 0" class="note">No changes.</p>
    <template v-else>
      <p class="stats"><span class="plus">+{{ stats.added }}</span> <span class="minus">−{{ stats.removed }}</span></p>
      <div class="frame"><DiffBody :blocks="blocks" :label="label" /></div>
    </template>
    <p v-if="truncated" class="note">The diff is long; only its start is shown.</p>
  </div>
</template>

<style scoped>
.patch { display: grid; gap: var(--space-2); min-width: 0; }
.frame { min-width: 0; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; background: var(--surface); }
.stats { margin: 0; font: var(--text-xs) var(--mono); }
.plus { color: var(--ok); }
.minus { color: var(--danger); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
</style>
