<script setup lang="ts">
/**
 * A file's or folder's history: the commits that changed it (following a file's renames), a page at a time with
 * "Show more", each pushed or only on this machine. Choosing one shows what it did: the file's diff in that commit,
 * or for a picture its before and after; for a folder, the commit's files.
 */
import { onMounted, ref, watch } from 'vue';
import type { CommitLine, FileDiff } from '../../../shared/files-page.ts';
import ComparePane from './ComparePane.vue';
import CommitPane from './CommitPane.vue';
import PatchView from './PatchView.vue';
import { useFiles } from './state.ts';

const props = defineProps<{ path: string; picture?: boolean; folder?: boolean }>();
const { api, ui, host } = useFiles();
const PAGE = 30;
const commits = ref<CommitLine[]>([]);
const more = ref(false);
const loading = ref(false);
const problem = ref('');
const chosen = ref<string | undefined>(undefined);
const diff = ref<FileDiff | undefined>(undefined);

async function page(reset: boolean): Promise<void> {
  loading.value = true;
  problem.value = '';
  try {
    const got = await api.log(props.path, reset ? 0 : commits.value.length, PAGE);
    commits.value = reset ? got.commits : [...commits.value, ...got.commits];
    more.value = got.more;
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}
onMounted(() => page(true));
watch(() => props.path, () => { chosen.value = undefined; void page(true); });

async function choose(commit: CommitLine): Promise<void> {
  chosen.value = chosen.value === commit.hash ? undefined : commit.hash;
  diff.value = undefined;
  if (chosen.value === undefined || props.picture || props.folder) { return; }
  diff.value = await api.diff(props.path, commit.hash).catch(() => undefined);
}
const root = () => props.path.split('/')[0] ?? props.path;
</script>

<template>
  <div class="history">
    <p v-if="problem" class="bad">{{ problem }}</p>
    <ol class="commits">
      <li v-for="commit in commits" :key="commit.hash">
        <button type="button" class="commit" :aria-expanded="chosen === commit.hash" @click="choose(commit)">
          <code class="hash">{{ commit.short }}</code>
          <span class="subject">{{ commit.subject }}</span>
          <span class="meta">{{ commit.author }} · {{ host.format.relativeTime(commit.time, Date.now()) }}</span>
          <span v-if="commit.state === 'local'" class="state local" title="Only on this machine: not pushed yet">local</span>
        </button>
        <div v-if="chosen === commit.hash" class="shown">
          <ComparePane v-if="picture" :path="path" :rev="commit.hash" />
          <CommitPane v-else-if="folder" :root="root()" :rev="commit.hash" />
          <PatchView v-else-if="diff" :diff="diff.diff" :binary="diff.binary" :truncated="diff.truncated" :label="`Changes to ${path} in ${commit.short}`" />
          <component :is="ui.Skeleton" v-else shape="lines" :lines="4" />
        </div>
      </li>
    </ol>
    <p v-if="!loading && commits.length === 0 && !problem" class="note">No commits have changed this yet.</p>
    <component :is="ui.Button" v-if="more" variant="secondary" size="sm" :loading="loading" @click="page(false)">Show more</component>
  </div>
</template>

<style scoped>
.history { display: grid; gap: var(--space-2); min-width: 0; }
.commits { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.commit {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: 'hash subject state' 'hash meta state'; align-items: center; gap: 0 var(--space-2);
  width: 100%; padding: var(--space-2); border: 0; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer;
}
.commit:hover, .commit[aria-expanded='true'] { background: var(--surface-2); }
.hash { grid-area: hash; color: var(--accent); font-size: var(--text-xs); }
.subject { grid-area: subject; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-sm); }
.meta { grid-area: meta; color: var(--text-dim); font-size: var(--text-xs); }
.state { grid-area: state; padding: 0 6px; border-radius: var(--radius-full); font-size: 11px; }
.state.local { background: var(--warn-soft, var(--surface-2)); color: var(--warn); }
.shown { padding: var(--space-2) 0 var(--space-3) var(--space-3); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
