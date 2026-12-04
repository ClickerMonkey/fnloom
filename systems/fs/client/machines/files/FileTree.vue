<script setup lang="ts">
/** The file tree: the machine's roots, each folder opening in place. */
import { computed } from 'vue';
import TreeNode from './TreeNode.vue';
import { useFiles } from './state.ts';

const { state } = useFiles();
const roots = computed(() => state.treeFolder(''));
</script>

<template>
  <nav class="tree" aria-label="Folders">
    <p v-if="roots.loading.value && !roots.value.value" class="note">Loading…</p>
    <p v-else-if="roots.problem.value" class="note bad">{{ roots.problem.value }}</p>
    <ul class="list">
      <TreeNode v-for="root in roots.value.value?.entries ?? []" :key="root.path" :entry="root" :depth="0" />
    </ul>
  </nav>
</template>

<style scoped>
.tree { min-width: 0; padding: var(--space-2) 0; }
.list { list-style: none; margin: 0; padding: 0 var(--space-1); }
.note { margin: 0; padding: var(--space-2) var(--space-3); color: var(--text-dim); font-size: var(--text-sm); }
.note.bad { color: var(--danger); }
</style>
