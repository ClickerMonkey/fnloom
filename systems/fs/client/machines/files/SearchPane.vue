<script setup lang="ts">
/**
 * Search (hitl's `search.js`): words or a regular expression, matching case or not, whole words, files named like a
 * glob, under the open folder or everywhere. Matches are grouped by file; each opens the file.
 */
import { computed, ref } from 'vue';
import type { SearchHits } from '../../../shared/files-page.ts';
import { QUERY, useFiles } from './state.ts';

const { api, ui, host, state } = useFiles();
const query = ref(host.query.get(QUERY.search) ?? '');
const regex = ref(false);
const caseSensitive = ref(false);
const word = ref(false);
const include = ref('');
const here = ref(state.dir.value !== '');
const hits = ref<SearchHits | undefined>(undefined);
const busy = ref(false);
const problem = ref('');

const groups = computed(() => {
  const out = new Map<string, Array<{ line: number; text: string }>>();
  for (const m of hits.value?.matches ?? []) { out.set(m.path, [...(out.get(m.path) ?? []), { line: m.line, text: m.text }]); }
  return [...out];
});

async function run(): Promise<void> {
  const q = query.value.trim();
  if (q === '') { return; }
  host.query.set({ [QUERY.search]: q });
  busy.value = true;
  problem.value = '';
  try {
    hits.value = await api.search({ query: q, regex: regex.value, caseSensitive: caseSensitive.value, word: word.value, include: include.value.trim() || undefined, path: here.value ? state.dir.value : undefined });
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="search" aria-label="Search">
    <form class="form" @submit.prevent="run">
      <component :is="ui.Input" v-model="query" class="q" type="search" label="Search for" hide-label placeholder="Search the files' text" icon="search" />
      <div class="toggles">
        <button type="button" class="toggle" :aria-pressed="caseSensitive" title="Match case" @click="caseSensitive = !caseSensitive">Aa</button>
        <button type="button" class="toggle" :aria-pressed="word" title="Whole words" @click="word = !word"><u>ab</u></button>
        <button type="button" class="toggle" :aria-pressed="regex" title="Regular expression" @click="regex = !regex">.*</button>
      </div>
      <component :is="ui.Input" v-model="include" class="inc" label="Files to include" hide-label placeholder="Files to include, like *.ts or src/**" size="sm" />
      <label v-if="state.dir.value !== ''" class="here"><input v-model="here" type="checkbox" /> Only in {{ state.dir.value }}</label>
      <component :is="ui.Button" variant="primary" size="sm" type="submit" :loading="busy" :disabled="query.trim() === ''">Search</component>
    </form>
    <p v-if="problem" class="bad">{{ problem }}</p>
    <template v-if="hits">
      <p class="note">{{ hits.matches.length }} {{ hits.matches.length === 1 ? 'match' : 'matches' }} in {{ groups.length }} {{ groups.length === 1 ? 'file' : 'files' }}<template v-if="hits.truncated">, and more</template><template v-if="hits.hidden"> · {{ hits.hidden }} in sensitive files not shown</template></p>
      <article v-for="[path, lines] in groups" :key="path" class="group">
        <button type="button" class="path" @click="state.openFile(path)">{{ path }}</button>
        <ul class="lines">
          <li v-for="m in lines" :key="m.line"><button type="button" class="line" @click="state.openFile(path)"><span class="n">{{ m.line }}</span><code class="text">{{ m.text }}</code></button></li>
        </ul>
      </article>
    </template>
  </section>
</template>

<style scoped>
.search { display: grid; gap: var(--space-3); min-width: 0; }
.form { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.q { flex: 1 1 240px; min-width: 0; }
.inc { flex: 1 1 200px; min-width: 0; }
.toggles { display: inline-flex; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.toggle { width: 36px; height: 34px; border: 0; background: var(--surface); color: var(--text-dim); font: 600 var(--text-xs) var(--mono); cursor: pointer; }
.toggle[aria-pressed='true'] { background: var(--accent-soft); color: var(--accent); }
.here { display: inline-flex; align-items: center; gap: 6px; color: var(--text-dim); font-size: var(--text-xs); overflow-wrap: anywhere; }
.group { display: grid; gap: 2px; min-width: 0; }
.path { justify-self: start; padding: 2px 0; border: 0; background: none; color: var(--accent); font: 600 var(--text-sm) var(--mono); text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.lines { margin: 0; padding: 0; list-style: none; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); overflow: hidden; }
.line { display: grid; grid-template-columns: 3.5em minmax(0, 1fr); width: 100%; padding: 2px var(--space-2); border: 0; background: transparent; color: var(--text); text-align: left; cursor: pointer; }
.line:hover { background: var(--surface-2); }
.n { color: var(--text-dim); font: var(--text-xs) var(--mono); text-align: right; padding-right: var(--space-2); }
.text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--text-xs); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
