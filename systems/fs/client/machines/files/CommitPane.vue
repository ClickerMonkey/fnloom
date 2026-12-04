<script setup lang="ts">
/** One commit: its message, who and when, and the files in the root it changed, each opening its diff in the commit. */
import { onMounted, ref, watch } from 'vue';
import type { CommitView, FileDiff } from '../../../shared/files-page.ts';
import { MARK_WORDS } from './logic.ts';
import PatchView from './PatchView.vue';
import { useFiles } from './state.ts';

const props = defineProps<{ root: string; rev: string }>();
const { api, ui, host, state } = useFiles();
const view = ref<CommitView | undefined>(undefined);
const problem = ref('');
const open = ref<string | undefined>(undefined);
const diff = ref<FileDiff | undefined>(undefined);

async function load(): Promise<void> {
  view.value = undefined;
  problem.value = '';
  try { view.value = await api.commit(props.root, props.rev); } catch (error) { problem.value = error instanceof Error ? error.message : String(error); }
}
onMounted(load);
watch(() => [props.root, props.rev], load);

async function toggle(path: string, from: string | undefined): Promise<void> {
  open.value = open.value === path ? undefined : path;
  diff.value = undefined;
  if (open.value !== undefined) { diff.value = await api.diff(path, props.rev, from).catch(() => undefined); }
}
</script>

<template>
  <div class="commit-view">
    <p v-if="problem" class="bad">{{ problem }}</p>
    <component :is="ui.Skeleton" v-else-if="!view" shape="lines" :lines="3" />
    <template v-else>
      <header class="head">
        <h3 class="subject">{{ view.commit.subject }}</h3>
        <p class="meta"><code>{{ view.commit.short }}</code> · {{ view.commit.author }} · {{ host.format.fullTime(view.commit.time) }}<span v-if="view.commit.state === 'local'"> · only on this machine</span></p>
        <pre v-if="view.commit.body" class="body">{{ view.commit.body }}</pre>
      </header>
      <ul class="files">
        <li v-for="file in view.files" :key="file.path">
          <button type="button" class="file" :aria-expanded="open === file.path" @click="toggle(file.path, file.from)">
            <span class="mark" :class="file.state">{{ MARK_WORDS[file.state].letter }}</span>
            <span class="path">{{ file.path }}</span>
            <span class="n"><span class="plus">+{{ file.added ?? 0 }}</span> <span class="minus">−{{ file.removed ?? 0 }}</span></span>
          </button>
          <div v-if="open === file.path" class="diff">
            <PatchView v-if="diff" :diff="diff.diff" :binary="diff.binary" :truncated="diff.truncated" :label="`Changes to ${file.path}`" />
            <component :is="ui.Skeleton" v-else shape="lines" :lines="4" />
            <component :is="ui.Button" v-if="file.state !== 'deleted'" variant="ghost" size="sm" icon="file" @click="state.openFile(file.path)">Open the file</component>
          </div>
        </li>
      </ul>
      <p v-if="view.hidden > 0" class="note">{{ view.hidden }} sensitive {{ view.hidden === 1 ? 'file is' : 'files are' }} not shown.</p>
    </template>
  </div>
</template>

<style scoped>
.commit-view { display: grid; gap: var(--space-2); min-width: 0; }
.head { display: grid; gap: 4px; }
.subject { margin: 0; font-size: var(--text-md, 1rem); overflow-wrap: anywhere; }
.meta { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.body { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: var(--text-xs)/1.5 var(--mono); color: var(--text-dim); }
.files { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.file { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--space-2); align-items: center; width: 100%; padding: 6px var(--space-2); border: 0; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text); font: inherit; font-size: var(--text-sm); text-align: left; cursor: pointer; }
.file:hover, .file[aria-expanded='true'] { background: var(--surface-2); }
.path { min-width: 0; overflow-wrap: anywhere; font-family: var(--mono); font-size: var(--text-xs); }
.n { font: var(--text-xs) var(--mono); white-space: nowrap; }
.plus { color: var(--ok); }
.minus { color: var(--danger); }
.mark { width: 14px; font: 600 11px var(--mono); text-align: center; }
.mark.new, .mark.added { color: var(--ok); }
.mark.modified, .mark.renamed { color: var(--warn); }
.mark.deleted, .mark.conflict { color: var(--danger); }
.diff { display: grid; gap: var(--space-2); padding: var(--space-2) 0 var(--space-3) var(--space-3); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
