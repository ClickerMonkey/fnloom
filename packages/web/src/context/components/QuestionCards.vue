<script setup lang="ts">
/**
 * An item's page, context as questions: three cards from its metadata view (`contextMetadata`).
 * - **Question:** the question it answers, when it applies, who asked, when its text last changed, and until when its
 *   answer holds (flagged once that has passed); a possible duplicate or contradiction, linked; and its split (the item
 *   it was split from, or the items it was split into), linked.
 * - **Metadata:** which model filled which fields and when, whether its text changed since (it is filled again in the
 *   background), and for an admin "Re-extract" to fill it again now.
 * - **Status:** its status and why, the actions the person may take, and every change, newest first: what it became,
 *   who changed it, why and when.
 */
import type { ContextMetadataView, ContextStatusAction } from '@fnloom/core';
import { computed, ref } from 'vue';
import { links } from '../../app/routes.ts';
import { fullTime, relativeTime, UiBadge, UiButton, UiCard, UiIcon, UiInput } from '../../ui/index.ts';
import { STATUS_WORDS } from '../logic/context.ts';
import { ASKED_WORDS, changeText, dayText, FIELD_WORDS, historyNewestFirst, pastDue, similarityText, STATUS_ABOUT, STATUS_TONES, type BulkAction } from '../logic/review.ts';

const props = withDefaults(defineProps<{
  view: ContextMetadataView;
  now: number;
  admin?: boolean;
  /** The status actions the person may take on this item. */
  actions?: readonly BulkAction[];
  busy?: boolean;
  reextracting?: boolean;
  nameOf?: (actor: string) => string;
}>(), { admin: false, actions: () => [], busy: false, reextracting: false, nameOf: (actor: string) => actor });
const emit = defineEmits<{ reextract: []; status: [action: ContextStatusAction, reason: string | undefined] }>();

const history = computed(() => historyNewestFirst(props.view.statusHistory));
const overdue = computed(() => pastDue(props.view.validUntil, props.now));
const splitInto = computed(() => props.view.split?.into ?? []);
const reason = ref('');

function act(action: ContextStatusAction): void {
  const why = reason.value.trim();
  emit('status', action, why === '' ? undefined : why);
  reason.value = '';
}
</script>

<template>
  <UiCard title="Question" subtitle="The one question this item answers, and when it applies." compact data-testid="context-question-card">
    <p v-if="view.question" class="question" data-testid="item-question">{{ view.question }}</p>
    <p v-else class="none">No question yet. {{ admin ? 'The metadata model writes one in the background, or re-extract it now.' : 'The metadata model writes one in the background.' }}</p>
    <dl class="facts">
      <div v-if="view.when" class="wide"><dt>When</dt><dd data-testid="item-when">{{ view.when }}</dd></div>
      <div><dt>Asked by</dt><dd data-testid="item-asked-by">{{ view.askedBy === undefined ? 'Not known' : ASKED_WORDS[view.askedBy] }}</dd></div>
      <div><dt>Last modified</dt><dd><time :datetime="new Date(view.lastModified).toISOString()" :title="fullTime(view.lastModified)" data-testid="item-last-modified">{{ relativeTime(view.lastModified, now) }}</time></dd></div>
      <div v-if="view.validUntil !== undefined">
        <dt>Valid until</dt>
        <dd data-testid="item-valid-until" :data-past="overdue ? 'true' : 'false'">
          <time :datetime="new Date(view.validUntil).toISOString()" :title="fullTime(view.validUntil)">{{ dayText(view.validUntil) }}</time>
          <UiBadge v-if="overdue" tone="warn">Past: look at it again</UiBadge>
        </dd>
      </div>
    </dl>
    <ul v-if="view.duplicate || view.contradiction || view.split" class="relations">
      <li v-if="view.duplicate" data-testid="item-duplicate">
        <UiIcon name="copy" :size="14" />
        <span>May say the same as <RouterLink :to="links.contextItem(view.duplicate.of)">{{ view.duplicate.of }}</RouterLink><template v-if="view.duplicate.similarity !== undefined"> ({{ similarityText(view.duplicate.similarity) }})</template>: {{ view.duplicate.reason }}</span>
      </li>
      <li v-if="view.contradiction" data-testid="item-contradiction">
        <UiIcon name="warning" :size="14" />
        <span>May disagree with <RouterLink :to="links.contextItem(view.contradiction.of)">{{ view.contradiction.of }}</RouterLink>: {{ view.contradiction.reason }}</span>
      </li>
      <li v-if="view.split?.from" data-testid="item-split-from">
        <UiIcon name="tree" :size="14" />
        <span>Split out of <RouterLink :to="links.contextItem(view.split.from)">{{ view.split.from }}</RouterLink>, which answered several questions.</span>
      </li>
      <li v-if="splitInto.length > 0" data-testid="item-split-into">
        <UiIcon name="tree" :size="14" />
        <span>Split into one item per question:
          <template v-for="(name, index) in splitInto" :key="name"><template v-if="index > 0">, </template><RouterLink :to="links.contextItem(name)">{{ name }}</RouterLink></template>.
        </span>
      </li>
    </ul>
  </UiCard>

  <UiCard title="Metadata" subtitle="Which model wrote the question and the rest, from which text." compact data-testid="context-metadata-card">
    <template v-if="admin" #actions>
      <UiButton size="sm" variant="ghost" icon="refresh" :loading="reextracting" data-testid="item-reextract" @click="emit('reextract')">Re-extract</UiButton>
    </template>
    <template v-if="view.metadata">
      <dl class="facts">
        <div class="wide"><dt>Model</dt><dd><code data-testid="item-metadata-model">{{ view.metadata.model }}</code></dd></div>
        <div><dt>Filled</dt><dd><time :datetime="new Date(view.metadata.at).toISOString()" :title="fullTime(view.metadata.at)">{{ relativeTime(view.metadata.at, now) }}</time></dd></div>
        <div>
          <dt>Text since</dt>
          <dd data-testid="item-metadata-stale" :data-stale="view.metadataStale ? 'true' : 'false'">
            <UiBadge v-if="view.metadataStale" tone="warn">Changed: filled again soon</UiBadge>
            <UiBadge v-else tone="ok">Unchanged</UiBadge>
          </dd>
        </div>
        <div class="wide">
          <dt>Fields it filled</dt>
          <dd class="chips" data-testid="item-metadata-fields">
            <UiBadge v-for="field in view.metadata.fields" :key="field">{{ FIELD_WORDS[field] }}</UiBadge>
            <span v-if="view.metadata.fields.length === 0" class="none">None: it split the item instead.</span>
          </dd>
        </div>
      </dl>
    </template>
    <p v-else class="none" data-testid="item-metadata-none">No metadata yet: no model has read this item. Hub items are filled in the background when a metadata model is set.</p>
  </UiCard>

  <UiCard title="Status" compact data-testid="context-status-card">
    <div class="status">
      <UiBadge :tone="STATUS_TONES[view.status]" data-testid="item-status">{{ STATUS_WORDS[view.status] }}</UiBadge>
      <span class="status-why" data-testid="item-status-reason">{{ view.statusReason ?? STATUS_ABOUT[view.status] }}</span>
    </div>
    <div v-if="actions.length > 0" class="act">
      <UiInput v-model="reason" label="Reason" hide-label size="sm" placeholder="Reason (optional)" class="act-reason" data-testid="item-status-reason-input" />
      <UiButton
        v-for="action in actions" :key="action.action" size="sm" :variant="action.danger ? 'danger' : 'secondary'" :icon="action.icon" :loading="busy"
        :data-action="action.action" data-testid="item-status-action" @click="act(action.action)"
      >
        {{ action.label }}
      </UiButton>
    </div>
    <h3 class="sub">History</h3>
    <ol v-if="history.length > 0" class="history" data-testid="item-history">
      <li v-for="change in history" :key="`${change.at}-${change.status}`" class="change" data-testid="item-history-entry">
        <span class="change-top">
          <span class="change-what">{{ changeText(change, STATUS_WORDS) }}</span>
          <time class="change-when" :datetime="new Date(change.at).toISOString()" :title="fullTime(change.at)">{{ relativeTime(change.at, now) }}</time>
        </span>
        <span class="change-who">by {{ nameOf(change.by) }}<template v-if="change.reason">: {{ change.reason }}</template></span>
      </li>
    </ol>
    <p v-else class="none">Its status has not changed since it was added.</p>
  </UiCard>
</template>

<style scoped>
.question { margin: 0 0 var(--space-3); font-size: var(--text-md); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.none { margin: 0; color: var(--text-faint); font-size: var(--text-sm); }
.facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 140px), 1fr)); gap: var(--space-3) var(--space-5); margin: 0; }
.facts > .wide { grid-column: 1 / -1; }
.facts > div { display: grid; align-content: start; gap: 2px; min-width: 0; }
.facts dt { color: var(--text-faint); font-size: var(--text-xs); }
.facts dd { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); margin: 0; font-size: var(--text-sm); overflow-wrap: anywhere; }
.facts code { overflow-wrap: anywhere; }
.relations { display: grid; gap: var(--space-2); margin: var(--space-3) 0 0; padding: 0; list-style: none; color: var(--text-dim); font-size: var(--text-sm); }
.relations li { display: flex; align-items: flex-start; gap: var(--space-2); overflow-wrap: anywhere; }
.relations li > :first-child { flex: none; margin-top: 3px; }
.status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.status-why { color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
.act { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin-top: var(--space-3); }
.act-reason { flex: 1 1 200px; min-width: 0; }
.sub { margin: var(--space-4) 0 var(--space-2); color: var(--text-faint); font-size: var(--text-xs); font-weight: var(--weight-medium); text-transform: uppercase; letter-spacing: 0.04em; }
.history { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.change { display: grid; gap: 2px; padding-left: var(--space-3); border-left: 2px solid var(--border); }
.change-top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
.change-what { font-size: var(--text-sm); font-weight: var(--weight-medium); }
.change-when { flex: none; color: var(--text-faint); font-size: var(--text-xs); white-space: nowrap; }
.change-who { color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
