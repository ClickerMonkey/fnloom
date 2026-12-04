<script setup lang="ts">
/**
 * The install and pairing step for a system's own store: "Where should <system> keep its data?" With the system
 * (preselected), on the hub, or in an external database, each with a line saying what it means. An external database
 * takes its engine (Postgres or SQL Server), its connection (a password field: the hub seals it and never shows it
 * back) and a schema. A store that keeps vectors says what the engine needs (pgvector, SQL Server 2025), and a
 * placement the store can't use is refused here with why.
 *
 * `decl` is the store as the system's contract declares it; absent when the hub hasn't seen the system yet (a package
 * or folder being installed), the step then asks only if it keeps data of its own. `tried` shows the field problems
 * (after the first submit). `exclude` leaves out the place a store already is (a move picks somewhere else), and
 * `question` replaces the question ("Move notes's data to…").
 */
import type { StoreDecl, StorePlacementKind } from '@fnloom/core';
import { computed, useId } from 'vue';
import { UiBanner, UiInput, UiSegmented, type SegmentOption } from '../../ui/index.ts';
import { ENGINE_CHOICES, PLACEMENT_CHOICES, placementInput, placementQuestion, placementRefusal, vectorNote, type PlacementDraft } from '../logic/stores.ts';

const props = withDefaults(defineProps<{
  /** The system's name, for the question; blank until it is known. */
  system?: string | undefined;
  decl?: StoreDecl | undefined;
  tried?: boolean;
  /** A placement not offered (where the store already is); an external database stays offered (another one). */
  exclude?: StorePlacementKind | undefined;
  question?: string | undefined;
}>(), { system: undefined, decl: undefined, tried: false, exclude: undefined, question: undefined });
const draft = defineModel<PlacementDraft>({ required: true });

const name = `store-placement-${useId()}`;
const choices = computed(() => PLACEMENT_CHOICES.filter((c) => c.value === 'external' || c.value !== props.exclude));
const asked = computed(() => props.question ?? placementQuestion(props.system));
const engines: SegmentOption<PlacementDraft['engine']>[] = ENGINE_CHOICES.map((e) => ({ value: e.value, label: e.label }));
const checked = computed(() => placementInput(draft.value, props.decl));
const problems = computed(() => (props.tried && !checked.value.ok ? checked.value.problems : {}));
const refusal = computed(() => placementRefusal(props.decl, draft.value));
const vectors = computed(() => (draft.value.placement === 'external' ? vectorNote(props.decl, draft.value.engine) : ''));
const example = computed(() => ENGINE_CHOICES.find((e) => e.value === draft.value.engine)?.example ?? '');

function set<K extends keyof PlacementDraft>(key: K, value: PlacementDraft[K]): void {
  draft.value = { ...draft.value, [key]: value };
}
</script>

<template>
  <fieldset class="placement" data-testid="store-placement">
    <legend class="question">{{ asked }}</legend>
    <p class="dim">
      <template v-if="decl">{{ decl.description }}</template>
      <template v-else>Only for a system that keeps data of its own; any other ignores this.</template>
    </p>
    <div class="choices" role="radiogroup" :aria-label="asked">
      <label v-for="choice in choices" :key="choice.value" class="choice" :class="{ on: draft.placement === choice.value }" :data-testid="`store-choice-${choice.value}`">
        <input
          type="radio" :name="name" :value="choice.value" :checked="draft.placement === choice.value"
          @change="set('placement', choice.value)"
        >
        <span class="words">
          <span class="label">{{ choice.label }}<span v-if="choice.value === 'system' && exclude === undefined" class="tag">Default</span></span>
          <span class="line">{{ choice.line }}</span>
        </span>
      </label>
    </div>
    <div v-if="draft.placement === 'external'" class="external" data-testid="store-external">
      <UiSegmented :model-value="draft.engine" :options="engines" label="Database engine" data-testid="store-engine" @update:model-value="set('engine', $event)" />
      <UiInput
        :model-value="draft.connection" type="password" label="Connection" :placeholder="example" autocomplete="new-password" required
        hint="Its URL with the user and password. The hub keeps it sealed and never shows it again."
        :error="problems.connection ?? ''" data-testid="store-connection" @update:model-value="set('connection', $event)"
      />
      <UiInput
        :model-value="draft.schema" label="Schema" placeholder="notes" required hint="The schema its tables go in; made if it isn’t there."
        :error="problems.schema ?? ''" data-testid="store-schema" @update:model-value="set('schema', $event)"
      />
      <p v-if="vectors !== ''" class="note" data-testid="store-vectors">{{ vectors }}</p>
    </div>
    <UiBanner v-if="refusal !== ''" tone="danger" data-testid="store-refused">{{ refusal }}</UiBanner>
  </fieldset>
</template>

<style scoped>
.placement { display: grid; gap: var(--space-3); min-width: 0; margin: 0; padding: 0; border: 0; }
.question { padding: 0; font-weight: var(--weight-strong); font-size: var(--text-md); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.choices { display: grid; gap: var(--space-2); }
.choice {
  display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--space-3); align-items: start; padding: var(--space-3);
  border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); cursor: pointer;
}
.choice:hover { border-color: var(--border-strong); }
.choice.on { border-color: var(--accent); background: var(--accent-soft); }
.choice:focus-within { box-shadow: var(--ring); }
.choice input { margin: 3px 0 0; accent-color: var(--accent); }
.words { display: grid; gap: 2px; min-width: 0; }
.label { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-weight: var(--weight-medium); }
.tag { padding: 0 var(--space-2); border-radius: var(--radius-full); background: var(--surface-3); color: var(--text-dim); font-size: var(--text-xs); font-weight: var(--weight-medium); }
.line { color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
.external { display: grid; gap: var(--space-3); min-width: 0; padding-left: var(--space-3); border-left: 2px solid var(--accent-soft-strong); }
.note { margin: 0; color: var(--warn); font-size: var(--text-sm); }
</style>
