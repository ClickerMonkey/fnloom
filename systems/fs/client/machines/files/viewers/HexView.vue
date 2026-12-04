<script setup lang="ts">
/** A binary file's first bytes as a hex dump: offset, sixteen bytes in hex, and the same as text. */
import { computed } from 'vue';
import { formatSize, fromBase64, hexRows } from '../logic.ts';

const props = defineProps<{ head: string; size: number }>();
const bytes = computed(() => fromBase64(props.head));
const rows = computed(() => hexRows(bytes.value));
</script>

<template>
  <div class="hex" role="table" aria-label="Hex dump">
    <div v-for="row in rows" :key="row.offset" class="row" role="row">
      <span class="off" role="cell">{{ row.offset }}</span><span class="bytes" role="cell">{{ row.hex }}</span><span class="text" role="cell">{{ row.text }}</span>
    </div>
  </div>
  <p v-if="bytes.length < size" class="note">The first {{ formatSize(bytes.length) }} of {{ formatSize(size) }}.</p>
</template>

<style scoped>
.hex { max-height: 70vh; overflow: auto; padding: var(--space-2) var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); background: var(--code-bg, var(--surface)); font: var(--text-xs)/1.6 var(--mono); }
.row { display: flex; gap: var(--space-3); white-space: pre; }
.off { color: var(--text-dim); }
.text { color: var(--text-dim); }
.note { margin: var(--space-2) 0 0; color: var(--text-dim); font-size: var(--text-xs); }
@media (max-width: 560px) { .text { display: none; } }
</style>
