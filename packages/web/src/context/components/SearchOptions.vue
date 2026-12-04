<script setup lang="ts">
/**
 * The Context list's advanced search options (`ContextSearchOptions`, kept in the URL by the page): match by words,
 * meaning or both; what meaning compares the text with (questions or content); only memories of some scopes; the
 * niches the search is about (so that material isn't ranked down); only some items by name (a context picker); and
 * rows per page. Match, meaning, scopes and niches shape a search by words, which the panel says; names and rows per
 * page apply to the list either way. "Judge with the search decision" (offered only when the admin set a context search
 * decision; the panel says when none is) has that decision judge the search, which calls a model each time; off by
 * default. "Reset" puts every option back to its default.
 */
import type { MemoryScope, Niche, SearchMatch, SemanticOver } from '@fnloom/core';
import { computed } from 'vue';
import HubPicker from '../../components/pickers/HubPicker.vue';
import { UiButton, UiField, UiIcon, UiSegmented, UiSelect, UiSwitch, type SegmentOption, type SelectOption } from '../../ui/index.ts';
import {
  JUDGE_WORDS, MATCH_WORDS, NICHE_LIST, NICHE_WORDS, OVER_WORDS, PER_PAGE, SCOPE_WORDS, SCOPES, namesOf, optionCount, perOf, withOptions, type ContextSearchOptions,
} from '../logic/search-options.ts';

const props = withDefaults(defineProps<{
  /** Whether the list is searched by words now (the text-only options say they wait for words otherwise). */
  searching?: boolean;
  /** Whether a search model is up (meaning can be searched). */
  meaning?: boolean;
  /** Who the admin's context search decision is, when one is set (the judging switch shows only then). */
  decision?: 'decision' | 'llm' | undefined;
}>(), { searching: false, meaning: true, decision: undefined });
const model = defineModel<ContextSearchOptions>({ required: true });

const matchOptions: SegmentOption<SearchMatch>[] = (['hybrid', 'text', 'semantic'] as const).map((value) => ({ value, label: MATCH_WORDS[value].label }));
const overOptions: SegmentOption<SemanticOver>[] = (['question', 'content'] as const).map((value) => ({ value, label: OVER_WORDS[value].label }));
/** The page's default size first (left out of the URL), then the others. */
const perOptions: SelectOption<string>[] = [{ value: '', label: 'Default (50)' }, ...PER_PAGE.filter((n) => n !== 50).map((n) => ({ value: String(n), label: String(n) }))];

/** Some options changed, the rest kept; defaults and empty lists are left out (`withOptions`). */
function set(patch: ContextSearchOptions): void {
  model.value = withOptions(model.value, patch);
}

const match = computed<SearchMatch>({ get: () => model.value.match ?? 'hybrid', set: (value) => { set({ match: value }); } });
const over = computed<SemanticOver>({ get: () => model.value.semanticOver ?? 'question', set: (value) => { set({ semanticOver: value }); } });
const per = computed<string>({ get: () => (model.value.per === undefined ? '' : String(model.value.per)), set: (value) => { set({ per: perOf(value) }); } });
const judge = computed<boolean>({ get: () => model.value.decide === true, set: (value) => { set({ decide: value ? true : undefined }); } });
const judgeAbout = computed(() => (props.decision === undefined ? '' : `Has ${JUDGE_WORDS[props.decision]} keep only the matches that fit, and say why it left the rest out. It calls a model on each search.`));
const names = computed<readonly string[]>({ get: () => model.value.names ?? [], set: (value) => { set({ names: namesOf(value) }); } });

/** Toggle one value of a multi-choice option. */
function toggle<V extends string>(list: readonly V[] | undefined, value: V): V[] {
  const now = list ?? [];
  return now.includes(value) ? now.filter((item) => item !== value) : [...now, value];
}
const toggleScope = (scope: MemoryScope['to']): void => { set({ scopes: toggle(model.value.scopes, scope) }); };
const toggleNiche = (niche: Niche): void => { set({ niches: toggle(model.value.niches, niche) }); };
const count = computed(() => optionCount(model.value));
const overAbout = computed(() => OVER_WORDS[over.value].about);
const matchAbout = computed(() => MATCH_WORDS[match.value].about);
</script>

<template>
  <section class="options" aria-label="Advanced search options" data-testid="context-search-options">
    <p v-if="!props.searching" class="note" data-testid="context-options-note"><UiIcon name="info" :size="14" />Match, meaning, scopes, niches and judging shape a search by words: type something to use them.</p>
    <div class="grid">
      <UiField label="Match" :hint="matchAbout">
        <UiSegmented v-model="match" :options="matchOptions" label="Match" data-testid="context-option-match" />
      </UiField>
      <UiField label="Meaning compares with" :hint="props.meaning ? overAbout : 'No search model is up, so meaning isn’t searched.'">
        <UiSegmented v-model="over" :options="overOptions" label="Meaning compares with" data-testid="context-option-over" />
      </UiField>
      <fieldset class="checks" data-testid="context-option-scopes">
        <legend>Only memories for</legend>
        <label v-for="scope in SCOPES" :key="scope"><input type="checkbox" :checked="model.scopes?.includes(scope) ?? false" :data-scope="scope" @change="toggleScope(scope)" />{{ SCOPE_WORDS[scope] }}</label>
      </fieldset>
      <fieldset class="checks" data-testid="context-option-niches">
        <legend>About (not ranked down)</legend>
        <label v-for="niche in NICHE_LIST" :key="niche"><input type="checkbox" :checked="model.niches?.includes(niche) ?? false" :data-niche="niche" @change="toggleNiche(niche)" />{{ NICHE_WORDS[niche] }}</label>
      </fieldset>
      <div class="wide">
        <HubPicker v-model="names" source="context" label="Only these items" placeholder="Pick context items" hint="Narrows the list with or without words." testid="context-option-names" />
      </div>
      <div class="wide" data-testid="context-option-judge">
        <UiSwitch v-if="props.decision !== undefined" v-model="judge" label="Judge with the search decision" :description="judgeAbout" data-testid="context-option-decide" />
        <p v-else class="note" data-testid="context-option-no-decision"><UiIcon name="info" :size="14" />No context search decision is set, so the search is never judged by a model. An admin sets one under Admin › Models.</p>
      </div>
      <UiSelect v-model="per" :options="perOptions" label="Rows per page" size="sm" data-testid="context-option-per" />
    </div>
    <div class="actions">
      <UiButton variant="ghost" size="sm" icon="x" :disabled="count === 0" data-testid="context-options-reset" @click="model = {}">Reset</UiButton>
    </div>
  </section>
</template>

<style scoped>
.options { display: grid; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); min-width: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: var(--space-3); min-width: 0; }
.wide { grid-column: 1 / -1; min-width: 0; }
.note { display: flex; align-items: center; gap: var(--space-1); margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.checks { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); margin: 0; padding: 0; border: 0; min-width: 0; }
.checks legend { width: 100%; margin-bottom: var(--space-1); padding: 0; color: var(--text); font-size: var(--text-sm); font-weight: var(--weight-medium); }
.checks label { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--text-dim); font-size: var(--text-sm); cursor: pointer; }
.checks input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.actions { display: flex; justify-content: flex-end; }
</style>
