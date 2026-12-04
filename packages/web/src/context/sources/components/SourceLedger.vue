<script setup lang="ts">
/**
 * A source's file ledger: every file it has seen, imported or not, under its folder, with its decision, who or what
 * decided (you, a person, the Source file picker, an LLM, the file rules) and why, its import, and filters by
 * decision, who decided, type, folder, words and import. A manager selects files or whole folders (a folder decides
 * everything under it) and includes or excludes them: a person's decision is final, and excluding removes what was
 * imported for good, so it asks first. Files the personal-data check held can be let in or excluded.
 */
import type { ContextSourceView, SourceDecision, SourceFileRecord, SourceImport } from '@fnloom/core';
import { computed, ref, watch } from 'vue';
import { UiBadge, UiButton, UiDialog, UiInput, UiSelect } from '../../../ui/index.ts';
import LoadState from '../../../admin/components/LoadState.vue';
import { baseName, byFolder, decidedByText, DECISION_WORDS, filesText, formatBytes, IMPORT_WORDS } from '../logic/sources.ts';
import type { FilesFilter, SourcesStore } from '../state/sources.ts';

const props = withDefaults(defineProps<{ store: SourcesStore; view: ContextSourceView; me?: string | undefined }>(), { me: undefined });
const emit = defineEmits<{ done: [text: string, detail?: string]; failed: [text: string, detail: string] }>();

const page = computed(() => props.store.files.value.value);
const groups = computed(() => byFolder(page.value?.items ?? []));
const selected = ref<ReadonlySet<string>>(new Set());
const reason = ref('');
const confirming = ref(false);
const canManage = computed(() => props.view.canManage);

const decision = ref<SourceDecision | ''>('');
const by = ref<'' | 'user' | 'model' | 'llm' | 'rules'>('');
const importState = ref<SourceImport | ''>('');
const text = ref('');
const under = ref('');
const type = ref('');

/** The filter as the hub reads it. */
const filter = computed<FilesFilter>(() => ({
  ...(decision.value === '' ? {} : { decision: decision.value }), ...(by.value === '' ? {} : { by: by.value }), ...(importState.value === '' ? {} : { import: importState.value }),
  ...(text.value.trim() === '' ? {} : { text: text.value.trim() }), ...(under.value.trim() === '' ? {} : { under: under.value.trim().replace(/^\/+|\/+$/g, '') }),
  ...(type.value.trim() === '' ? {} : { type: type.value.trim().toLowerCase() }),
}));
let timer: ReturnType<typeof setTimeout> | undefined;
watch(() => JSON.stringify(filter.value), () => {
  clearTimeout(timer);
  timer = setTimeout(() => { selected.value = new Set(); void props.store.loadFiles(filter.value); }, 250);
});

const decisionOptions = [{ value: '' as const, label: 'Every decision' }, ...(['pending', 'included', 'excluded', 'ruled-out'] as const).map((value) => ({ value, label: DECISION_WORDS[value].label }))];
const byOptions = [{ value: '' as const, label: 'Anyone' }, { value: 'user' as const, label: 'A person' }, { value: 'model' as const, label: 'Source file picker' }, { value: 'llm' as const, label: 'LLM' }, { value: 'rules' as const, label: 'File rules' }];
const importOptions = [{ value: '' as const, label: 'Any import' }, ...(['wanted', 'uploaded', 'importing', 'imported', 'held', 'failed'] as const).map((value) => ({ value, label: IMPORT_WORDS[value] }))];

function toggle(path: string): void {
  const next = new Set(selected.value);
  if (next.has(path)) { next.delete(path); } else { next.add(path); }
  selected.value = next;
}

/** A row's detail: why, and how sure. */
function why(file: SourceFileRecord): string {
  const parts = [decidedByText(file.decidedBy, props.me)];
  if (file.reason !== undefined) { parts.push(file.reason); }
  if (file.probability !== undefined) { parts.push(`${String(Math.round(file.probability * 100))}% yes`); }
  return parts.filter((part) => part !== '').join(' · ');
}

async function decide(to: 'included' | 'excluded'): Promise<void> {
  confirming.value = false;
  const paths = [...selected.value];
  if (paths.length === 0) { return; }
  const result = await props.store.decide({ source: props.view.source.id, paths, decision: to, ...(reason.value.trim() === '' ? {} : { reason: reason.value.trim() }) });
  if (!result.ok) { emit('failed', to === 'included' ? "Couldn't include those" : "Couldn't exclude those", result.problem); return; }
  selected.value = new Set();
  reason.value = '';
  const { decided, removed } = result.value;
  emit('done', `${to === 'included' ? 'Included' : 'Excluded'} ${filesText(decided)}`, removed > 0 ? `${filesText(removed)} removed for good.` : undefined);
}

async function release(file: SourceFileRecord, letIn: boolean): Promise<void> {
  const result = await props.store.release(props.view.source.id, file.path, letIn);
  if (!result.ok) { emit('failed', "Couldn't change that file", result.problem); return; }
  emit('done', letIn ? 'Importing it' : 'Excluded', file.path);
}
</script>

<template>
  <div class="ledger" data-testid="source-ledger">
    <div class="filters">
      <UiInput v-model="text" type="search" label="Words" hide-label placeholder="Find files" size="sm" />
      <UiSelect v-model="decision" :options="decisionOptions" label="Decision" hide-label size="sm" />
      <UiSelect v-model="by" :options="byOptions" label="Decided by" hide-label size="sm" />
      <UiSelect v-model="importState" :options="importOptions" label="Import" hide-label size="sm" />
      <UiInput v-model="under" label="Folder" hide-label placeholder="Under folder" size="sm" />
      <UiInput v-model="type" label="Type" hide-label placeholder=".md" size="sm" />
    </div>
    <div v-if="selected.size > 0 && canManage" class="bulk" data-testid="source-bulk">
      <span>{{ filesText(selected.size, 'path') }} selected</span>
      <UiInput v-model="reason" label="Why" hide-label placeholder="Why (optional)" size="sm" />
      <UiButton size="sm" icon="check" :loading="store.deciding.busy.value" data-testid="source-include" @click="decide('included')">Include</UiButton>
      <UiButton size="sm" variant="danger" icon="trash" :loading="store.deciding.busy.value" data-testid="source-exclude" @click="confirming = true">Exclude</UiButton>
      <UiButton size="sm" variant="ghost" @click="selected = new Set()">Clear</UiButton>
    </div>
    <LoadState
      :loading="store.files.loading.value && page === undefined" :problem="store.files.problem.value" :ready="page !== undefined" :empty="(page?.items.length ?? 0) === 0"
      empty-title="No files" empty-body="Files show here once the source has been synced (or none match these filters)." empty-icon="file" @retry="store.loadFiles()"
    >
      <p class="total">{{ filesText(page?.total ?? 0) }}</p>
      <section v-for="group in groups" :key="group.folder" class="folder">
        <header>
          <label v-if="canManage && group.folder !== ''" class="check">
            <input type="checkbox" :checked="selected.has(group.folder)" :aria-label="`Select folder ${group.folder}`" data-testid="source-select-folder" @change="toggle(group.folder)" />
          </label>
          <strong>{{ group.folder === '' ? 'Top folder' : `${group.folder}/` }}</strong>
        </header>
        <ul>
          <li v-for="file in group.files" :key="file.path" :class="{ gone: file.goneAt !== undefined }" :data-path="file.path">
            <label v-if="canManage" class="check">
              <input type="checkbox" :checked="selected.has(file.path)" :aria-label="`Select ${file.path}`" data-testid="source-select" @change="toggle(file.path)" />
            </label>
            <span class="name" :title="file.path">{{ baseName(file.path) }}</span>
            <UiBadge :tone="DECISION_WORDS[file.decision].tone">{{ DECISION_WORDS[file.decision].label }}</UiBadge>
            <UiBadge v-if="file.import !== undefined" :tone="file.import === 'held' ? 'warn' : file.import === 'failed' ? 'danger' : 'neutral'">{{ IMPORT_WORDS[file.import] }}</UiBadge>
            <span class="why">{{ why(file) }}<template v-if="file.personal"> · {{ file.personal }}</template><template v-if="file.failure"> · {{ file.failure }}</template></span>
            <span class="size">{{ file.goneAt !== undefined ? 'Gone at the source' : formatBytes(file.size) }}</span>
            <span v-if="file.import === 'held' && canManage" class="actions">
              <UiButton size="sm" data-testid="source-let-in" @click="release(file, true)">Let it in</UiButton>
              <UiButton size="sm" variant="ghost" @click="release(file, false)">Exclude</UiButton>
            </span>
          </li>
        </ul>
      </section>
      <div v-if="page?.cursor !== undefined" class="more">
        <UiButton variant="ghost" :loading="store.loadingMore.value" @click="store.moreFiles()">Show more</UiButton>
      </div>
    </LoadState>
    <UiDialog v-model:open="confirming" role="alertdialog" title="Exclude for good?" :description="`${filesText(selected.size, 'path')} (and everything under a selected folder).`">
      <p>Excluding removes what was imported from them: their context items, search entries, links, history and stored content. It can’t be undone; a one-line note stays in the audit. No model will ever include them again.</p>
      <template #footer>
        <UiButton variant="ghost" @click="confirming = false">Cancel</UiButton>
        <UiButton variant="danger" icon="trash" data-testid="source-exclude-confirm" @click="decide('excluded')">Exclude and remove</UiButton>
      </template>
    </UiDialog>
  </div>
</template>

<style scoped>
.ledger { display: grid; gap: var(--space-3); min-width: 0; }
.filters { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.filters > * { flex: 1 1 140px; }
.bulk { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: color-mix(in oklab, var(--accent) 8%, var(--surface)); }
.total { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.folder { border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); overflow: hidden; }
.folder + .folder { margin-top: var(--space-2); }
.folder header { display: flex; gap: var(--space-2); align-items: center; padding: var(--space-2) var(--space-3); background: var(--surface-2, var(--surface)); font-size: var(--text-sm); }
.folder ul { margin: 0; padding: 0; list-style: none; }
.folder li { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; padding: var(--space-2) var(--space-3); border-top: 1px solid var(--border); font-size: var(--text-sm); }
.folder li.gone .name { text-decoration: line-through; color: var(--text-dim); }
.name { font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.why { flex: 1 1 200px; color: var(--text-dim); }
.size { color: var(--text-dim); font-size: var(--text-xs); }
.actions { display: inline-flex; gap: var(--space-1); }
.check input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.more { display: flex; justify-content: center; }
p { margin: 0; }
</style>
