<script setup lang="ts">
/**
 * A folder: its crumbs, a filter, its entries as a list or as thumbnails (pictures shown small), how many sensitive
 * entries were left out, a zip of it to download, and its README below. On the machine's own page it lists the roots.
 */
import { computed, ref, shallowRef, watch } from 'vue';
import type { FolderEntry } from '../../../shared/files-page.ts';
import { crumbsOf, formatSize, fromBase64, MARK_WORDS } from './logic.ts';
import { useFiles } from './state.ts';

const { api, ui, host, state } = useFiles();
const filter = ref('');
const layout = ref<'list' | 'grid'>('list');
const zipping = ref(false);
/** Thumbnail URLs of pictures, by path. */
const thumbs = shallowRef(new Map<string, string>());
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
/** Pictures shown small at most, so a folder of thousands doesn't fetch them all. */
const THUMBS_MAX = 60;

const view = computed(() => state.folder.value.value);
const entries = computed(() => {
  const words = filter.value.trim().toLowerCase();
  const all = view.value?.entries ?? [];
  return words === '' ? all : all.filter((entry) => entry.name.toLowerCase().includes(words));
});
const crumbs = computed(() => crumbsOf(state.dir.value));

watch([layout, entries], async ([shape, list]) => {
  if (shape !== 'grid') { return; }
  const want = list.filter((e) => e.type === 'file' && IMAGE.test(e.name) && !thumbs.value.has(e.path)).slice(0, THUMBS_MAX);
  for (const entry of want) {
    const got = await api.download(entry.uri).catch(() => undefined);
    if (got !== undefined) { thumbs.value = new Map([...thumbs.value, [entry.path, got.url]]); }
  }
});

function open(entry: FolderEntry): void {
  if (entry.type === 'folder') { state.goFolder(entry.path); } else { state.openFile(entry.path); }
}

async function zip(): Promise<void> {
  zipping.value = true;
  try {
    const made = await api.zip(state.dir.value);
    const url = URL.createObjectURL(new Blob([fromBase64(made.data)], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = made.name;
    link.click();
    setTimeout(() => { URL.revokeObjectURL(url); }, 10_000);
  } catch (error) {
    host.notify.error('Couldn\'t zip this folder', error instanceof Error ? error.message : String(error));
  } finally {
    zipping.value = false;
  }
}

const when = (at: number) => host.format.relativeTime(at, Date.now());
</script>

<template>
  <section class="folder" aria-label="Folder">
    <nav class="crumbs" aria-label="Where">
      <button type="button" class="crumb" @click="state.goFolder('')">Roots</button>
      <template v-for="crumb in crumbs" :key="crumb.path">
        <span class="sep" aria-hidden="true">/</span>
        <button type="button" class="crumb" :aria-current="crumb.path === state.dir.value ? 'page' : undefined" @click="state.goFolder(crumb.path)">{{ crumb.name }}</button>
      </template>
    </nav>
    <div class="bar">
      <component :is="ui.Input" v-model="filter" class="filter" type="search" label="Filter" hide-label placeholder="Filter this folder" icon="filter" size="sm" clearable />
      <div class="shape" role="group" aria-label="Show as">
        <button type="button" class="seg" :aria-pressed="layout === 'list'" title="List" @click="layout = 'list'"><component :is="ui.Icon" name="list" :size="16" label="List" /></button>
        <button type="button" class="seg" :aria-pressed="layout === 'grid'" title="Thumbnails" @click="layout = 'grid'"><component :is="ui.Icon" name="grid" :size="16" label="Thumbnails" /></button>
      </div>
      <component :is="ui.Button" v-if="state.dir.value !== ''" variant="secondary" size="sm" icon="download" :loading="zipping" @click="zip">Zip</component>
    </div>
    <component :is="ui.LoadState" :loading="state.folder.loading.value && !view" :problem="state.folder.problem.value" :ready="view !== undefined" :empty="view !== undefined && view.entries.length === 0" empty-title="Nothing here" empty-body="This folder is empty, or holds only files the Files tab keeps hidden." empty-icon="folder" @retry="state.loadFolder()">
      <ul v-if="layout === 'list'" class="list">
        <li v-for="entry in entries" :key="entry.path">
          <button type="button" class="entry" @click="open(entry)">
            <component :is="ui.Icon" :name="entry.type === 'folder' ? 'folder' : IMAGE.test(entry.name) ? 'image' : 'file'" :size="16" />
            <span class="name">{{ entry.name }}</span>
            <span v-if="entry.comments > 0" class="count" :title="`${entry.comments} open comments`">{{ entry.comments }}</span>
            <span v-if="entry.git" class="mark" :class="entry.git" :title="MARK_WORDS[entry.git].word">{{ MARK_WORDS[entry.git].letter }}</span>
            <span class="meta">{{ entry.type === 'folder' ? '' : formatSize(entry.size) }}</span>
            <span class="meta when">{{ entry.modifiedAt > 0 ? when(entry.modifiedAt) : '' }}</span>
          </button>
        </li>
      </ul>
      <ul v-else class="grid">
        <li v-for="entry in entries" :key="entry.path">
          <!-- a picture is the app's (opened large with its actions); its name opens the file -->
          <div class="tile">
            <span v-if="thumbs.get(entry.path)" class="thumb">
              <component :is="ui.Image" class="thumb-image" :src="thumbs.get(entry.path) ?? ''" :uri="entry.uri" :name="entry.name" :alt="entry.name" where="page" size="thumb" />
            </span>
            <button v-else type="button" class="thumb" :aria-label="`Open ${entry.name}`" @click="open(entry)">
              <component :is="ui.Icon" :name="entry.type === 'folder' ? 'folder' : 'file'" :size="28" />
            </button>
            <button type="button" class="tile-name" @click="open(entry)">{{ entry.name }}</button>
            <span v-if="entry.comments > 0" class="count tile-count">{{ entry.comments }}</span>
          </div>
        </li>
      </ul>
      <p v-if="(view?.hidden ?? 0) > 0" class="hidden">{{ view?.hidden }} sensitive {{ view?.hidden === 1 ? 'entry is' : 'entries are' }} not shown (gitignored, env files, keys or credentials).</p>
      <p v-if="view?.truncated" class="hidden">This folder has more entries than are shown.</p>
    </component>
    <article v-if="view?.readme" class="readme">
      <header class="readme-head"><component :is="ui.Icon" name="book-open" :size="14" /> {{ view.readme.path.split('/').at(-1) }}</header>
      <component :is="ui.Markdown" :source="view.readme.text" />
    </article>
  </section>
</template>

<style scoped>
.folder { display: grid; gap: var(--space-3); min-width: 0; }
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; min-width: 0; font-size: var(--text-sm); }
.crumb { padding: 2px 6px; border: 0; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--accent); font: inherit; cursor: pointer; overflow-wrap: anywhere; }
.crumb[aria-current='page'] { color: var(--text); font-weight: 600; }
.crumb:hover { background: var(--surface-2); }
.sep { color: var(--text-dim); }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.filter { flex: 1 1 180px; min-width: 0; }
.shape { display: inline-flex; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.seg { display: grid; place-items: center; width: 34px; height: 32px; border: 0; background: var(--surface); color: var(--text-dim); cursor: pointer; }
.seg[aria-pressed='true'] { background: var(--accent-soft); color: var(--accent); }
.list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; background: var(--surface); }
.list li + li { border-top: 1px solid var(--border); }
.entry {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto auto auto; align-items: center; gap: var(--space-2);
  width: 100%; padding: var(--space-2) var(--space-3); border: 0; background: transparent; color: var(--text); font: inherit; font-size: var(--text-sm); text-align: left; cursor: pointer;
}
.entry:hover { background: var(--surface-2); }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { color: var(--text-dim); font-size: var(--text-xs); white-space: nowrap; font-variant-numeric: tabular-nums; }
.count { min-width: 18px; padding: 0 5px; border-radius: var(--radius-full); background: var(--accent); color: var(--on-accent, #fff); font-size: 11px; text-align: center; }
.mark { width: 14px; font: 600 11px var(--mono); text-align: center; }
.mark.new, .mark.added { color: var(--ok); }
.mark.modified, .mark.renamed { color: var(--warn); }
.mark.deleted, .mark.conflict { color: var(--danger); }
.grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: var(--space-2); }
.tile { position: relative; display: grid; gap: 6px; width: 100%; padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); font: inherit; }
.tile:hover { border-color: var(--accent); }
.thumb { display: grid; place-items: center; width: 100%; aspect-ratio: 4 / 3; padding: 0; overflow: hidden; border: 0; border-radius: var(--radius-sm, 6px); background: var(--surface-2); color: var(--text-dim); font: inherit; cursor: pointer; }
.thumb-image, .thumb-image :deep(.opener), .thumb-image :deep(.frame) { display: block; width: 100%; height: 100%; }
.thumb-image :deep(.frame) { border: 0; border-radius: 0; }
.tile-name { overflow: hidden; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-xs); text-align: center; cursor: pointer; }
.tile-name:hover { color: var(--accent); }
.tile-count { position: absolute; top: 6px; right: 6px; }
.hidden { margin: var(--space-2) 0 0; color: var(--text-dim); font-size: var(--text-xs); }
.readme { min-width: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.readme-head { display: flex; align-items: center; gap: 6px; margin-bottom: var(--space-2); color: var(--text-dim); font-size: var(--text-xs); font-weight: 600; }
@media (max-width: 560px) {
  .entry { grid-template-columns: auto minmax(0, 1fr) auto auto auto; }
  .when { display: none; }
}
</style>
