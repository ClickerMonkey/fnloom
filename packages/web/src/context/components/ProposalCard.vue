<script setup lang="ts">
/**
 * One proposal in Review: why it was made and the decision
 * model's evidence; every change as before and after per field, each with a tick (only the fields this person may
 * apply can be ticked), so it can be applied whole or in part; a merge's two texts with the combined one, editable
 * before it is applied; a split's parts, each ticked and editable. Accept sends what is ticked and edited; Reject takes
 * an optional note. A proposal the person made but doesn't decide shows read-only.
 */
import type { ContextDecideArgs, ContextProposalPart, ContextProposalView } from '@fnloom/core';
import { computed, ref, watch } from 'vue';
import { UiBadge, UiButton, UiInput, UiTextarea, relativeTime } from '../../ui/index.ts';
import { acceptArgs, allTicked, evidenceText, fieldKey, fieldRows, FIELD_WORDS, KIND_WORDS, mergeTexts, rejectArgs } from '../logic/proposals.ts';

const props = withDefaults(defineProps<{
  proposal: ContextProposalView;
  now: number;
  busy?: boolean;
  nameOf?: (actor: string) => string;
}>(), { busy: false, nameOf: (actor: string) => actor });
const emit = defineEmits<{ decide: [args: ContextDecideArgs] }>();

const rows = computed(() => fieldRows(props.proposal, props.nameOf));
const merge = computed(() => mergeTexts(props.proposal));
const ticked = ref<Set<string>>(new Set());
const combined = ref('');
const parts = ref<ContextProposalPart[]>([]);
const keptParts = ref<Set<number>>(new Set());
const note = ref('');

watch(() => props.proposal, (proposal) => {
  ticked.value = allTicked(fieldRows(proposal));
  combined.value = mergeTexts(proposal)?.combined ?? '';
  parts.value = (proposal.parts ?? []).map((part) => ({ ...part }));
  keptParts.value = new Set(parts.value.map((_part, index) => index));
  note.value = '';
}, { immediate: true });

const titleOf = (name: string): string => props.proposal.details.find((one) => one.name === name)?.title ?? name;
const evidence = computed(() => evidenceText(props.proposal));
const nothingTicked = computed(() => ticked.value.size === 0 && keptParts.value.size === 0);

function tick(key: string): void {
  const next = new Set(ticked.value);
  if (next.has(key)) { next.delete(key); } else { next.add(key); }
  ticked.value = next;
}

function keepPart(index: number): void {
  const next = new Set(keptParts.value);
  if (next.has(index)) { next.delete(index); } else { next.add(index); }
  keptParts.value = next;
}

function setPart(index: number, field: 'title' | 'text', value: string): void {
  parts.value = parts.value.map((part, at) => (at === index ? { ...part, [field]: value } : part));
}

function accept(): void {
  emit('decide', acceptArgs(props.proposal, {
    ticked: ticked.value, ...(merge.value === undefined ? {} : { combined: combined.value }),
    ...(parts.value.length === 0 ? {} : { parts: parts.value, keptParts: keptParts.value }), note: note.value,
  }));
}
</script>

<template>
  <article class="proposal" data-testid="proposal" :data-kind="proposal.kind" :data-proposal="proposal.id">
    <header class="top">
      <UiBadge tone="accent">{{ KIND_WORDS[proposal.kind].one }}</UiBadge>
      <span class="items">{{ proposal.items.map(titleOf).join(' · ') }}</span>
      <span class="when">{{ proposal.sweep ? 'the sweep' : nameOf(proposal.by) }}, {{ relativeTime(proposal.createdAt, now) }}</span>
    </header>
    <p class="reason">{{ proposal.reason }}</p>
    <p v-if="evidence !== ''" class="evidence" data-testid="proposal-evidence">{{ evidence }}</p>

    <div v-if="merge" class="merge" data-testid="proposal-merge">
      <div class="text"><span class="label">{{ titleOf(proposal.merge?.drop ?? '') }} (older, hidden)</span><pre>{{ merge.drop }}</pre></div>
      <div class="text"><span class="label">{{ titleOf(proposal.merge?.keep ?? '') }} (kept)</span><pre>{{ merge.keep }}</pre></div>
      <UiTextarea v-if="proposal.mayDecide" v-model="combined" label="Combined text" :rows="4" data-testid="proposal-combined" />
      <div v-else class="text"><span class="label">Combined text</span><pre>{{ merge.combined }}</pre></div>
    </div>

    <table v-if="rows.length > 0" class="fields" data-testid="proposal-fields">
      <thead><tr><th v-if="proposal.mayDecide" class="tick-col"><span class="sr">Apply</span></th><th>Item</th><th>Field</th><th>Now</th><th>Proposed</th></tr></thead>
      <tbody>
        <tr v-for="row in rows" :key="fieldKey(row.name, row.field)" data-testid="proposal-field" :data-field="row.field">
          <td v-if="proposal.mayDecide" class="tick-col">
            <input
              type="checkbox" :checked="ticked.has(fieldKey(row.name, row.field))" :disabled="!row.allowed" :title="row.allowed ? 'Apply this' : 'You may not change this'"
              :aria-label="`Apply ${FIELD_WORDS[row.field]} of ${titleOf(row.name)}`" data-testid="proposal-tick" @change="tick(fieldKey(row.name, row.field))"
            />
          </td>
          <td class="item">{{ titleOf(row.name) }}</td>
          <td>{{ FIELD_WORDS[row.field] }}</td>
          <td class="value before">{{ row.before || '—' }}</td>
          <td class="value after">{{ row.field === 'text' && merge && row.name === proposal.merge?.keep ? 'the combined text above' : row.after }}</td>
        </tr>
      </tbody>
    </table>

    <ul v-if="parts.length > 0" class="parts" data-testid="proposal-parts">
      <li v-for="(part, index) in parts" :key="index" class="part" data-testid="proposal-part">
        <label v-if="proposal.mayDecide" class="keep"><input type="checkbox" :checked="keptParts.has(index)" data-testid="proposal-part-keep" @change="keepPart(index)" />Make this item</label>
        <UiInput v-if="proposal.mayDecide" :model-value="part.title" label="Title" @update:model-value="setPart(index, 'title', $event)" />
        <UiTextarea v-if="proposal.mayDecide" :model-value="part.text" label="Text" :rows="2" @update:model-value="setPart(index, 'text', $event)" />
        <template v-else><strong>{{ part.title }}</strong><pre>{{ part.text }}</pre></template>
      </li>
    </ul>

    <footer v-if="proposal.mayDecide && proposal.status === 'open'" class="actions">
      <UiInput v-model="note" label="Note" hide-label placeholder="A note (optional)" size="sm" class="note" />
      <UiButton size="sm" variant="ghost" icon="x" :loading="busy" data-testid="proposal-reject" @click="emit('decide', rejectArgs(proposal, note))">Reject</UiButton>
      <UiButton size="sm" variant="primary" icon="check" :loading="busy" :disabled="nothingTicked" data-testid="proposal-accept" @click="accept">Accept</UiButton>
    </footer>
    <p v-else-if="proposal.status === 'open'" class="waits">Waits for its owner or a manager of its group.</p>
  </article>
</template>

<style scoped>
.proposal { display: grid; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.top { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.items { flex: 1; min-width: 0; font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.when, .evidence, .waits { color: var(--text-faint); font-size: var(--text-xs); }
.reason, .evidence, .waits { margin: 0; }
.reason { font-size: var(--text-sm); }
.merge { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--space-2); }
.merge > :last-child { grid-column: 1 / -1; }
.text { display: grid; gap: 2px; min-width: 0; }
.label { color: var(--text-dim); font-size: var(--text-xs); }
pre { margin: 0; padding: var(--space-2); border-radius: var(--radius); background: var(--surface-2); font-family: inherit; font-size: var(--text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.fields { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
.fields th { color: var(--text-faint); font-size: var(--text-xs); font-weight: var(--weight-medium); text-align: left; }
.fields td, .fields th { padding: 4px var(--space-2) 4px 0; vertical-align: top; }
.fields tr + tr td { border-top: 1px solid var(--border); }
.tick-col { width: 24px; }
.tick-col input, .keep input { accent-color: var(--accent); }
.value { overflow-wrap: anywhere; white-space: pre-wrap; }
.before { color: var(--text-dim); }
.parts { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.part { display: grid; gap: var(--space-1); padding: var(--space-2); border: 1px dashed var(--border); border-radius: var(--radius); }
.keep { display: inline-flex; align-items: center; gap: 6px; font-size: var(--text-sm); }
.actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--space-2); }
.note { flex: 1; min-width: 10rem; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
</style>
