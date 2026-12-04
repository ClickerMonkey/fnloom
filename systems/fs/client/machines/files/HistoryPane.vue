<script setup lang="ts">
/**
 * A root's repository history (hitl's history view): the upstream's commits not pulled yet first, then the commits
 * newest first, each pushed or only on this machine, a page at a time, with a search over their messages (or the
 * start of a hash). Choosing one shows the commit and its files.
 */
import { computed, onMounted, ref, watch } from 'vue';
import type { CommitLine, RepoHistory } from '../../../shared/files-page.ts';
import CommitPane from './CommitPane.vue';
import { QUERY, useFiles } from './state.ts';

const { api, ui, host, state } = useFiles();
const PAGE = 50;
const roots = ref<string[]>([]);
const root = ref('');
const search = ref('');
const history = ref<RepoHistory | undefined>(undefined);
const loading = ref(false);
const problem = ref('');
const chosen = computed(() => host.query.get(QUERY.commit) ?? '');

onMounted(async () => {
  const status = await api.status().catch(() => undefined);
  roots.value = status?.repos.map((r) => r.root) ?? [];
  const wanted = state.dir.value.split('/')[0] ?? '';
  root.value = roots.value.includes(wanted) ? wanted : roots.value[0] ?? '';
});

async function load(reset: boolean): Promise<void> {
  if (root.value === '') { return; }
  loading.value = true;
  problem.value = '';
  try {
    const got = await api.history(root.value, reset ? 0 : history.value?.commits.length ?? 0, PAGE, search.value.trim());
    history.value = reset || history.value === undefined ? got : { ...history.value, commits: [...history.value.commits, ...got.commits], more: got.more };
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}
watch(root, () => load(true));
let timer: ReturnType<typeof setTimeout> | undefined;
watch(search, () => { clearTimeout(timer); timer = setTimeout(() => { void load(true); }, 300); });

function choose(commit: CommitLine): void {
  host.query.set({ [QUERY.commit]: chosen.value === commit.hash ? undefined : commit.hash });
}
const STATE_WORDS = { pushed: 'pushed', local: 'local', incoming: 'to pull', unknown: '' } as const;
</script>

<template>
  <section class="history" aria-label="History">
    <div class="bar">
      <component :is="ui.Select" v-if="roots.length > 1" v-model="root" label="Repository" hide-label size="sm" :options="roots.map((r) => ({ value: r, label: r }))" />
      <component :is="ui.Input" v-model="search" class="search" type="search" label="Search commits" hide-label placeholder="Search messages or a hash" icon="search" size="sm" clearable />
    </div>
    <p v-if="roots.length === 0 && !loading" class="note">None of this machine's roots is in a git repository.</p>
    <p v-if="problem" class="bad">{{ problem }}</p>
    <template v-if="history">
      <p v-if="history.localTotal && history.localTotal !== '0'" class="note">{{ history.localTotal }} {{ history.localTotal === '1' ? 'commit is' : 'commits are' }} only on this machine (not pushed).</p>
      <p v-if="!history.remotes" class="note">This repository has no remotes, so nothing is pushed or pulled.</p>
      <ol class="commits">
        <li v-for="commit in [...history.incoming, ...history.commits]" :key="`${commit.state}:${commit.hash}`">
          <button type="button" class="commit" :class="commit.state" :aria-expanded="chosen === commit.hash" @click="choose(commit)">
            <span class="dot" aria-hidden="true" />
            <code class="hash">{{ commit.short }}</code>
            <span class="subject">{{ commit.subject }}</span>
            <span class="meta">{{ commit.author }} · {{ host.format.relativeTime(commit.time, Date.now()) }}</span>
            <span v-if="STATE_WORDS[commit.state]" class="state">{{ STATE_WORDS[commit.state] }}</span>
          </button>
          <div v-if="chosen === commit.hash" class="shown"><CommitPane :root="root" :rev="commit.hash" /></div>
        </li>
      </ol>
      <p v-if="history.incomingTotal > history.incoming.length" class="note">And {{ history.incomingTotal - history.incoming.length }} more to pull.</p>
      <component :is="ui.Button" v-if="history.more" variant="secondary" size="sm" :loading="loading" @click="load(false)">Show more</component>
    </template>
    <component :is="ui.Skeleton" v-else-if="loading" shape="lines" :lines="8" />
  </section>
</template>

<style scoped>
.history { display: grid; gap: var(--space-3); min-width: 0; }
.bar { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.search { flex: 1 1 220px; min-width: 0; }
.commits { display: grid; margin: 0; padding: 0; list-style: none; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); overflow: hidden; }
.commits li + li { border-top: 1px solid var(--border); }
.commit {
  display: grid; grid-template-columns: auto auto minmax(0, 1fr) auto; grid-template-areas: 'dot hash subject state' 'dot hash meta state'; align-items: center; gap: 0 var(--space-2);
  width: 100%; padding: var(--space-2) var(--space-3); border: 0; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer;
}
.commit:hover, .commit[aria-expanded='true'] { background: var(--surface-2); }
.dot { grid-area: dot; width: 8px; height: 8px; border-radius: 50%; background: var(--text-dim); }
.pushed .dot { background: var(--ok); }
.local .dot { background: var(--warn); }
.incoming .dot { background: var(--accent); }
.hash { grid-area: hash; color: var(--accent); font-size: var(--text-xs); }
.subject { grid-area: subject; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-sm); }
.meta { grid-area: meta; color: var(--text-dim); font-size: var(--text-xs); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.state { grid-area: state; padding: 0 6px; border-radius: var(--radius-full); background: var(--surface-2); color: var(--text-dim); font-size: 11px; }
.local .state { color: var(--warn); }
.incoming .state { color: var(--accent); }
.shown { padding: var(--space-2) var(--space-3) var(--space-3); background: var(--surface-2); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
