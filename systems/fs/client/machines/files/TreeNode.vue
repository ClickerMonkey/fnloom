<script setup lang="ts">
/**
 * One folder of the file tree and what is in it: folders open in place (loaded the first time), files open in the
 * file view. Each row shows its git mark and its open comments; the open file and folder are marked.
 */
import { computed, ref } from 'vue';
import type { FolderEntry } from '../../../shared/files-page.ts';
import { MARK_WORDS } from './logic.ts';
import { useFiles } from './state.ts';

defineOptions({ name: 'TreeNode' });
const props = defineProps<{ entry: FolderEntry; depth: number }>();
const { state } = useFiles();

/** Folders on the way to the open folder or file start open. */
const startsOpen = (): boolean => {
  const target = state.open.value || state.dir.value;
  return props.entry.type === 'folder' && (target === props.entry.path || target.startsWith(`${props.entry.path}/`));
};
const expanded = ref(startsOpen());
// a refresh loads the same folders again in place, so the tree follows it
const children = computed(() => (expanded.value && props.entry.type === 'folder' ? state.treeFolder(props.entry.path) : undefined));
const current = computed(() => (props.entry.type === 'folder' ? state.dir.value === props.entry.path && state.open.value === '' : state.open.value === props.entry.path));

function choose(): void {
  if (props.entry.type === 'folder') {
    expanded.value = !expanded.value || !current.value;
    state.goFolder(props.entry.path);
  } else {
    state.openFile(props.entry.path);
  }
}
</script>

<template>
  <li class="node">
    <button
      type="button" class="row" :class="{ current, folder: entry.type === 'folder' }" :style="{ paddingLeft: `${8 + depth * 14}px` }"
      :aria-expanded="entry.type === 'folder' ? expanded : undefined" :aria-current="current ? 'page' : undefined" @click="choose"
    >
      <span class="twist" aria-hidden="true">{{ entry.type === 'folder' ? (expanded ? '▾' : '▸') : '' }}</span>
      <span class="name">{{ entry.name }}</span>
      <span v-if="entry.comments > 0" class="count" :title="`${entry.comments} open ${entry.comments === 1 ? 'comment' : 'comments'}`">{{ entry.comments }}</span>
      <span v-if="entry.git" class="mark" :class="entry.git" :title="MARK_WORDS[entry.git].word">{{ MARK_WORDS[entry.git].letter }}</span>
    </button>
    <ul v-if="children" class="kids">
      <li v-if="children.loading.value && !children.value.value" class="note" :style="{ paddingLeft: `${22 + depth * 14}px` }">Loading…</li>
      <li v-else-if="children.problem.value" class="note bad" :style="{ paddingLeft: `${22 + depth * 14}px` }">{{ children.problem.value }}</li>
      <TreeNode v-for="kid in children.value.value?.entries ?? []" :key="kid.path" :entry="kid" :depth="depth + 1" />
    </ul>
  </li>
</template>

<style scoped>
.node, .kids { list-style: none; margin: 0; padding: 0; }
.row {
  display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; padding: 3px 8px; border: 0; border-radius: var(--radius-sm, 6px);
  background: transparent; color: var(--text); font: inherit; font-size: var(--text-sm); text-align: left; cursor: pointer;
}
.row:hover { background: var(--surface-2); }
.row.current { background: var(--accent-soft); color: var(--accent); }
.twist { width: 10px; flex: none; color: var(--text-dim); font-size: 10px; }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder .name { font-weight: 500; }
.count { flex: none; min-width: 18px; padding: 0 5px; border-radius: var(--radius-full); background: var(--accent); color: var(--on-accent, #fff); font-size: 11px; text-align: center; }
.mark { flex: none; width: 14px; font: 600 11px var(--mono); text-align: center; }
.mark.new, .mark.added { color: var(--ok); }
.mark.modified, .mark.renamed { color: var(--warn); }
.mark.deleted, .mark.conflict { color: var(--danger); }
.note { padding: 2px 8px; color: var(--text-dim); font-size: var(--text-xs); }
.note.bad { color: var(--danger); }
</style>
