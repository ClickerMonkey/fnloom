<script setup lang="ts">
/**
 * Moving a system instance's store to another place. First where to (the placement step, without the place it is
 * now; an external database can go to another one), then the move as it goes: its phase (draining, waiting, copying,
 * switching, done, failed), the copy's step, tables done of all and the one being copied, rows and bytes. While runs
 * are still going after the minute it gives them, it asks whether to cancel them or keep waiting. A move that failed
 * says why, and that the store is still live where it was.
 *
 * The dialog is opened on the move already going on, when there is one. The calls are the owner's (`move`, `answer`).
 */
import type { StoreMoveAnswer, StorePlacementInput, StoreView } from '@fnloom/core';
import { computed, ref, watch } from 'vue';
import { formatBytes } from '../../chat/logic/format.ts';
import { UiBadge, UiBanner, UiButton, UiDialog } from '../../ui/index.ts';
import { MOVE_PHASE_LOOK, MOVE_STEP_WORDS, moveDraft, moveWay, placementInput, placementWords, type PlacementDraft } from '../logic/stores.ts';
import { moving } from '../state/storage.ts';
import StorePlacementStep from './StorePlacementStep.vue';

const props = withDefaults(defineProps<{
  view: StoreView;
  /** Starting the move. */
  busy?: boolean;
  /** Answering the runs prompt. */
  answering?: boolean;
  /** Why the move couldn't start. */
  problem?: string;
}>(), { busy: false, answering: false, problem: '' });
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ move: [to: StorePlacementInput]; answer: [answer: StoreMoveAnswer] }>();

const draft = ref<PlacementDraft>(moveDraft(props.view.placement.placement));
const tried = ref(false);
/** The move started from this dialog (or going on when it opened): its progress shows instead of the choice. */
const following = ref(false);
/** The move shown before this one started (the last one, done or failed), so it isn't taken for the new one. */
const before = ref<string | undefined>(undefined);
watch(open, (isOpen) => {
  if (!isOpen) { return; }
  draft.value = moveDraft(props.view.placement.placement);
  tried.value = false;
  following.value = moving(props.view.move);
  before.value = undefined;
}, { immediate: true });

const move = computed(() => (following.value && props.view.move !== undefined && props.view.move.move !== before.value ? props.view.move : undefined));
const look = computed(() => (move.value === undefined ? undefined : MOVE_PHASE_LOOK[move.value.phase]));
const checked = computed(() => placementInput(draft.value, props.view.decl));
const finished = computed(() => move.value?.phase === 'done' || move.value?.phase === 'failed');
const share = computed(() => {
  const progress = move.value?.progress;
  if (progress === undefined) { return 0; }
  if (progress.bytes.total > 0) { return Math.min(1, progress.bytes.done / progress.bytes.total); }
  return progress.tables.total > 0 ? Math.min(1, progress.tables.done / progress.tables.total) : 0;
});
const runs = computed(() => move.value?.running.length ?? 0);

function start(): void {
  tried.value = true;
  if (!checked.value.ok) { return; }
  following.value = true;
  before.value = props.view.move?.move;
  emit('move', checked.value.value);
}
// a move that couldn't start goes back to the choice, with the reason
watch(() => props.problem, (problem) => { if (problem !== '' && !moving(props.view.move)) { following.value = false; } });
</script>

<template>
  <UiDialog v-model:open="open" :title="`Move ${view.system}’s data`" :description="`${view.system}@${view.instance}: calls wait while it moves, then go on as before.`" width="560px">
    <div v-if="move === undefined" class="body" data-testid="move-pick">
      <StorePlacementStep v-model="draft" :system="view.system" :decl="view.decl" :tried="tried" :exclude="view.placement.placement" question="Move it to…" />
      <UiBanner v-if="problem !== ''" tone="danger" data-testid="move-problem">{{ problem }}</UiBanner>
    </div>
    <div v-else class="body" data-testid="move-progress" :data-phase="move.phase">
      <div class="head">
        <span class="way">{{ moveWay(move) }}</span>
        <UiBadge v-if="look" :tone="look.tone" dot :live="!finished" data-testid="move-phase">{{ look.label }}</UiBadge>
      </div>
      <p class="dim">{{ look?.line }}</p>
      <div v-if="runs > 0 && move.asking !== undefined" class="ask" role="alertdialog" aria-label="Runs are still going" data-testid="move-ask">
        <p class="ask-text"><strong>{{ runs }} {{ runs === 1 ? 'run is' : 'runs are' }} still going.</strong> The move can cancel them now, or keep waiting until they finish.</p>
        <div class="ask-actions">
          <UiButton variant="danger" :loading="answering" data-testid="move-cancel-runs" @click="emit('answer', 'cancel')">Cancel them</UiButton>
          <UiButton :disabled="answering" data-testid="move-keep-waiting" @click="emit('answer', 'wait')">Keep waiting</UiButton>
        </div>
      </div>
      <p v-else-if="move.phase === 'draining' && runs > 0" class="dim">{{ runs }} {{ runs === 1 ? 'run' : 'runs' }} still going.</p>
      <template v-if="move.phase === 'copying' || move.phase === 'switching'">
        <div class="bar" role="progressbar" :aria-valuenow="Math.round(share * 100)" aria-valuemin="0" aria-valuemax="100" aria-label="Copied">
          <span class="fill" :style="{ transform: `scaleX(${share})` }" />
        </div>
        <dl class="facts" data-testid="move-facts">
          <div v-if="move.progress.step"><dt>Step</dt><dd>{{ MOVE_STEP_WORDS[move.progress.step] }}</dd></div>
          <div v-if="move.progress.tables.total > 0">
            <dt>Tables</dt>
            <dd>{{ move.progress.tables.done }} of {{ move.progress.tables.total }}<span v-if="move.progress.table" class="dim"> · <code>{{ move.progress.table }}</code></span></dd>
          </div>
          <div><dt>Rows</dt><dd>{{ move.progress.rows.toLocaleString() }}</dd></div>
          <div v-if="move.progress.bytes.total > 0"><dt>Bytes</dt><dd>{{ formatBytes(move.progress.bytes.done) }} of {{ formatBytes(move.progress.bytes.total) }}</dd></div>
        </dl>
      </template>
      <UiBanner v-if="move.phase === 'failed'" tone="danger" data-testid="move-error">
        <strong>The move failed:</strong> {{ move.error ?? 'it gave no reason.' }} The store is still live in its old place ({{ placementWords(move.from).where }}).
      </UiBanner>
      <UiBanner v-if="move.phase === 'done'" tone="ok" data-testid="move-done">It moved. The old copy is under Backups until you delete it.</UiBanner>
    </div>
    <template #footer>
      <template v-if="move === undefined">
        <UiButton variant="ghost" @click="open = false">Cancel</UiButton>
        <UiButton variant="primary" :loading="busy" data-testid="move-start" @click="start">Move</UiButton>
      </template>
      <UiButton v-else :variant="finished ? 'primary' : 'ghost'" data-testid="move-close" @click="open = false">{{ finished ? 'Close' : 'Hide (it keeps going)' }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.body { display: grid; gap: var(--space-3); min-width: 0; }
.head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
.way { font-weight: var(--weight-strong); overflow-wrap: anywhere; }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.ask { display: grid; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-radius: var(--radius); background: var(--warn-soft); }
.ask-text { margin: 0; font-size: var(--text-sm); }
.ask-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); }
.bar { height: 8px; overflow: hidden; border-radius: var(--radius-full); background: var(--surface-3); }
.fill { display: block; height: 100%; background: var(--accent); transform-origin: left; transition: transform var(--medium) var(--ease); }
.facts { display: grid; gap: var(--space-2); margin: 0; }
.facts > div { display: grid; grid-template-columns: minmax(72px, 30%) minmax(0, 1fr); gap: var(--space-3); }
dt { color: var(--text-dim); font-size: var(--text-sm); }
dd { margin: 0; min-width: 0; overflow-wrap: anywhere; font-size: var(--text-sm); }
</style>
