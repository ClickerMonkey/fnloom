<script setup lang="ts">
/** Quick open (Ctrl+P): type a few letters of a file's name or path, pick with the arrows and Enter. */
import { computed, nextTick, ref, watch } from 'vue';
import { quickMatches } from './logic.ts';
import { Load, useFiles } from './state.ts';
import type { PathList } from '../../../shared/files-page.ts';

const open = defineModel<boolean>('open', { required: true });
const { api, ui, state } = useFiles();
const paths = new Load<PathList>();
const query = ref('');
const at = ref(0);
const field = ref<HTMLInputElement | null>(null);
const matches = computed(() => quickMatches(paths.value.value?.paths ?? [], query.value));

watch(open, async (now) => {
  if (!now) { return; }
  query.value = '';
  at.value = 0;
  if (paths.value.value === undefined && !paths.loading.value) { void paths.load(() => api.paths()); }
  await nextTick();
  field.value?.focus();
});
watch(query, () => { at.value = 0; });

function choose(path: string | undefined): void {
  if (path === undefined) { return; }
  open.value = false;
  state.openFile(path);
}
function keys(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') { event.preventDefault(); at.value = Math.min(matches.value.length - 1, at.value + 1); }
  if (event.key === 'ArrowUp') { event.preventDefault(); at.value = Math.max(0, at.value - 1); }
  if (event.key === 'Enter') { event.preventDefault(); choose(matches.value[at.value]); }
}
</script>

<template>
  <component :is="ui.Dialog" v-model:open="open" title="Open a file" width="min(640px, 96vw)">
    <div class="quick">
      <input ref="field" v-model="query" class="field" type="search" placeholder="Type part of a file's name or path" aria-label="File name" @keydown="keys" />
      <p v-if="paths.loading.value" class="note">Listing the files…</p>
      <p v-else-if="paths.problem.value" class="bad">{{ paths.problem.value }}</p>
      <ul class="list" role="listbox" aria-label="Files">
        <li v-for="(path, i) in matches" :key="path" role="option" :aria-selected="i === at">
          <button type="button" class="match" :class="{ at: i === at }" @click="choose(path)" @mousemove="at = i">
            <span class="name">{{ path.split('/').at(-1) }}</span><span class="where">{{ path }}</span>
          </button>
        </li>
      </ul>
      <p v-if="paths.value.value?.truncated" class="note">Only the first files are listed; a deeper search finds the rest.</p>
    </div>
  </component>
</template>

<style scoped>
.quick { display: grid; gap: var(--space-2); min-width: 0; }
.field { width: 100%; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); font: inherit; }
.field:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
.list { max-height: 50vh; overflow: auto; margin: 0; padding: 0; list-style: none; }
.match { display: grid; gap: 0; width: 100%; padding: 6px 10px; border: 0; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.match.at { background: var(--accent-soft); }
.name { font-size: var(--text-sm); font-weight: 500; }
.where { color: var(--text-dim); font: var(--text-xs) var(--mono); overflow-wrap: anywhere; }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
