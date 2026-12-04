<script setup lang="ts">
/**
 * The Context page's Review tab (everyone, scoped by the hub to what each person decides): the setting for what new
 * context starts as (admins), then the queue in four parts, each with its count and what is done there: possible duplicates, contradictions, items waiting for approval,
 * and items waiting for removal (`REVIEW_WORDS`); a contradiction pair, flagged on both items, shows once. A part with nothing in it is left out; with nothing at all it says
 * so. Merging opens `MergeDialog`; confirming a removal asks first. Every action is emitted for the page to do.
 */
import { CONTEXT_REVIEW_KINDS, type ContextMergeArgs, type ContextReviewEntry, type ContextReviewPage, type ContextStatusAction, type NewContextStatus, type NewContextStatusView, type QualifiedName } from '@fnloom/core';
import { computed, ref } from 'vue';
import ConfirmDialog from '../../admin/components/ConfirmDialog.vue';
import LoadState from '../../admin/components/LoadState.vue';
import { REVIEW_WORDS, uniqueEntries } from '../logic/review.ts';
import MergeDialog from './MergeDialog.vue';
import NewContextSetting from './NewContextSetting.vue';
import ReviewEntry from './ReviewEntry.vue';

const props = withDefaults(defineProps<{
  page: ContextReviewPage | undefined;
  loading: boolean;
  problem: string;
  setting: NewContextStatusView | undefined;
  settingBusy?: boolean;
  settingProblem?: string;
  now: number;
  /** The entry being acted on (`kind:name`), so only its buttons spin. */
  busyKey?: string;
  actProblem?: string;
  nameOf?: (actor: string) => string;
  /** Whether the hub's setting for new context shows (admins). */
  showSetting?: boolean;
}>(), { settingBusy: false, settingProblem: '', busyKey: '', actProblem: '', nameOf: (actor: string) => actor, showSetting: true });
const emit = defineEmits<{
  retry: [];
  setting: [value: NewContextStatus];
  status: [action: ContextStatusAction, name: QualifiedName, reason: string | undefined, key: string];
  merge: [args: ContextMergeArgs, key: string];
  notDuplicate: [entry: ContextReviewEntry, key: string];
}>();

const keyOf = (entry: ContextReviewEntry): string => `${entry.kind}:${entry.item.name}`;
const entries = computed(() => uniqueEntries(props.page?.items ?? []));
const sections = computed(() => CONTEXT_REVIEW_KINDS.map((kind) => ({
  kind, ...REVIEW_WORDS[kind], entries: entries.value.filter((entry) => entry.kind === kind),
  // a contradiction pair is one entry, though the hub counts it on both items
  count: kind === 'contradiction' ? entries.value.filter((entry) => entry.kind === kind).length : props.page?.counts[kind] ?? 0,
})).filter((section) => section.entries.length > 0));
const empty = computed(() => sections.value.length === 0);

const merging = ref<ContextReviewEntry | undefined>(undefined);
const mergeOpen = computed({ get: () => merging.value !== undefined, set: (open) => { if (!open) { merging.value = undefined; } } });
const removing = ref<ContextReviewEntry | undefined>(undefined);
const removeOpen = computed({ get: () => removing.value !== undefined, set: (open) => { if (!open) { removing.value = undefined; } } });

function status(entry: ContextReviewEntry, action: ContextStatusAction, name: QualifiedName, reason: string | undefined): void {
  if (action === 'confirm_removal' && removing.value === undefined) { removing.value = entry; return; }
  emit('status', action, name, reason, keyOf(entry));
}

function confirmRemoval(): void {
  const entry = removing.value;
  removing.value = undefined;
  if (entry !== undefined) { emit('status', 'confirm_removal', entry.item.name, undefined, keyOf(entry)); }
}

function merge(args: ContextMergeArgs): void {
  const entry = merging.value;
  merging.value = undefined;
  if (entry !== undefined) { emit('merge', args, keyOf(entry)); }
}

defineExpose({ closeDialogs: () => { merging.value = undefined; removing.value = undefined; } });
</script>

<template>
  <div class="review" data-testid="context-review">
    <NewContextSetting v-if="showSetting" :view="setting" :now="now" :busy="settingBusy" :problem="settingProblem" :name-of="nameOf" @change="emit('setting', $event)" />
    <p v-if="actProblem !== ''" class="problem" role="alert" data-testid="review-problem">{{ actProblem }}</p>
    <LoadState
      :loading="loading && page === undefined" :problem="problem" :ready="page !== undefined" :empty="empty" empty-icon="check"
      empty-title="Nothing to review" empty-body="No possible duplicates or contradictions, and nothing waiting for approval or removal." @retry="emit('retry')"
    >
      <section v-for="section in sections" :key="section.kind" class="section" :data-kind="section.kind" data-testid="review-section">
        <header class="head">
          <h2 class="title">{{ section.label }} <span class="count">{{ section.count.toLocaleString() }}</span></h2>
          <p class="about">{{ section.about }}</p>
        </header>
        <ul class="entries">
          <ReviewEntry
            v-for="entry in section.entries" :key="keyOf(entry)" :entry="entry" :now="now" :busy="busyKey === keyOf(entry)"
            @merge="merging = $event" @not-duplicate="emit('notDuplicate', $event, keyOf($event))" @status="(action, name, reason) => status(entry, action, name, reason)"
          />
        </ul>
      </section>
    </LoadState>
    <MergeDialog v-model:open="mergeOpen" :entry="merging" @merge="merge" />
    <ConfirmDialog
      v-model:open="removeOpen" title="Remove this item for good?" body="Its source dropped it. Removing it deletes its record, links and search entries; this can't be undone."
      confirm="Remove" @confirm="confirmRemoval"
    />
  </div>
</template>

<style scoped>
.review { display: grid; gap: var(--space-5); min-width: 0; }
.section { display: grid; gap: var(--space-3); min-width: 0; }
.head { display: grid; gap: 2px; }
.title { display: flex; align-items: baseline; gap: var(--space-2); margin: 0; font-size: var(--text-md); font-weight: var(--weight-strong); }
.count { color: var(--text-faint); font-size: var(--text-sm); font-weight: var(--weight-medium); font-variant-numeric: tabular-nums; }
.about { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.entries { display: grid; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
.entries > li + li { padding-top: var(--space-4); border-top: 1px solid var(--border); }
.problem { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
