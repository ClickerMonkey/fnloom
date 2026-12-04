<script setup lang="ts">
/**
 * The work tree's changes, per root in git (hitl's `changes.js`): the branch, how far it is ahead of or behind its
 * upstream, and each changed file (untracked ones too) with its lines added and removed. Opening one shows its diff;
 * a changed picture shows its before and after.
 */
import { onMounted, ref } from 'vue';
import type { FileDiff, GitStatusView } from '../../../shared/files-page.ts';
import ComparePane from './ComparePane.vue';
import { MARK_WORDS } from './logic.ts';
import PatchView from './PatchView.vue';
import { Load, useFiles } from './state.ts';

const { api, ui, state } = useFiles();
const status = new Load<GitStatusView>();
const open = ref<string | undefined>(undefined);
const diff = ref<FileDiff | undefined>(undefined);
const pictureUrl = ref<string | undefined>(undefined);
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;

onMounted(() => status.load(() => api.status()));

async function toggle(path: string, deleted: boolean): Promise<void> {
  open.value = open.value === path ? undefined : path;
  diff.value = undefined;
  pictureUrl.value = undefined;
  if (open.value === undefined) { return; }
  if (PICTURE.test(path)) {
    const now = deleted ? undefined : await api.file(path).then((f) => api.download(f.uri)).catch(() => undefined);
    pictureUrl.value = now?.url;
    return;
  }
  diff.value = await api.diff(path).catch(() => undefined);
}
</script>

<template>
  <section class="changes" aria-label="Changes">
    <component :is="ui.LoadState" :loading="status.loading.value && !status.value.value" :problem="status.problem.value" :ready="status.value.value !== undefined" :empty="(status.value.value?.repos.length ?? 0) === 0" empty-title="No git repositories" empty-body="None of this machine's roots is in a git repository." empty-icon="code" @retry="status.load(() => api.status())">
      <article v-for="repo in status.value.value?.repos ?? []" :key="repo.root" class="repo">
        <header class="head">
          <h3 class="root">{{ repo.root }}</h3>
          <code class="branch">{{ repo.branch }}</code>
          <span v-if="repo.upstream" class="track">{{ repo.upstream }}<template v-if="repo.ahead"> · {{ repo.ahead }} to push</template><template v-if="repo.behind"> · {{ repo.behind }} to pull</template></span>
          <span class="count">{{ repo.changes.length === 0 ? 'No changes' : `${repo.changes.length} changed` }}</span>
        </header>
        <ul class="files">
          <li v-for="change in repo.changes" :key="change.path">
            <button type="button" class="file" :aria-expanded="open === change.path" @click="toggle(change.path, change.state === 'deleted')">
              <span class="mark" :class="change.state" :title="MARK_WORDS[change.state].word">{{ MARK_WORDS[change.state].letter }}</span>
              <span class="path">{{ change.path.slice(repo.root.length + 1) }}<span v-if="change.from" class="from"> ← {{ change.from.slice(repo.root.length + 1) }}</span></span>
              <span class="n"><span class="plus">+{{ change.added ?? 0 }}</span> <span class="minus">−{{ change.removed ?? 0 }}</span></span>
            </button>
            <div v-if="open === change.path" class="diff">
              <ComparePane v-if="PICTURE.test(change.path)" :path="change.path" :current="pictureUrl" />
              <PatchView v-else-if="diff" :diff="diff.diff" :binary="diff.binary" :truncated="diff.truncated" :label="`Changes to ${change.path}`" />
              <component :is="ui.Skeleton" v-else shape="lines" :lines="5" />
              <component :is="ui.Button" v-if="change.state !== 'deleted'" variant="ghost" size="sm" icon="file" @click="state.openFile(change.path)">Open the file</component>
            </div>
          </li>
        </ul>
        <p v-if="repo.hidden > 0" class="note">{{ repo.hidden }} sensitive changed {{ repo.hidden === 1 ? 'file is' : 'files are' }} not shown.</p>
      </article>
    </component>
  </section>
</template>

<style scoped>
.changes { display: grid; gap: var(--space-3); min-width: 0; }
.repo { display: grid; gap: var(--space-2); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); }
.root { margin: 0; font-size: var(--text-sm); }
.branch { padding: 0 6px; border-radius: var(--radius-sm, 6px); background: var(--surface-2); font-size: var(--text-xs); }
.track, .count { color: var(--text-dim); font-size: var(--text-xs); }
.count { margin-left: auto; }
.files { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.file { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--space-2); align-items: center; width: 100%; padding: 6px var(--space-2); border: 0; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.file:hover, .file[aria-expanded='true'] { background: var(--surface-2); }
.path { min-width: 0; overflow-wrap: anywhere; font: var(--text-xs)/1.5 var(--mono); }
.from { color: var(--text-dim); }
.n { font: var(--text-xs) var(--mono); white-space: nowrap; }
.plus { color: var(--ok); }
.minus { color: var(--danger); }
.mark { width: 14px; font: 600 11px var(--mono); text-align: center; }
.mark.new, .mark.added { color: var(--ok); }
.mark.modified, .mark.renamed { color: var(--warn); }
.mark.deleted, .mark.conflict { color: var(--danger); }
.diff { display: grid; gap: var(--space-2); padding: var(--space-2) 0 var(--space-2) var(--space-3); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
</style>
