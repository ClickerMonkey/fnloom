<script setup lang="ts">
/**
 * The Search tab: the context search and crawl tester and what it keeps. Ask a question (or name items to start a
 * context crawl from), choose whether the search decision judges the hits, whether to crawl and how far, and whether
 * Explain writes a reason for each decision (an extra cost, never used in real chats); an admin may test as another
 * person. The tree fills live as the hub works (`TraceView`). Below: the saved traces (tests, and agents' real searches
 * and crawls), two of them side by side to compare, the group's test questions, and the questions that found nothing
 * (the coverage map).
 */
import type { ContextScopeQuery, ContextTrace, ContextTraceId, QualifiedName } from '@fnloom/core';
import { computed, onMounted, ref, watch } from 'vue';
import LoadState from '../../../admin/components/LoadState.vue';
import { useStores } from '../../../state/stores.ts';
import { UiBadge, UiButton, UiInput, UiSwitch, UiTextarea } from '../../../ui/index.ts';
import { money } from '../../logic/insight.ts';
import TestQuestions from './TestQuestions.vue';
import TraceView from './TraceView.vue';

const props = defineProps<{ scope: ContextScopeQuery; admin: boolean; canAdd: boolean }>();
const { contextInsight: insight, toasts } = useStores();
insight.follow();

const question = ref('');
const starts = ref('');
const judge = ref(true);
const crawl = ref(true);
const explain = ref(false);
const depth = ref('3');
const decisions = ref('256');
const tokens = ref('4000');
const asPerson = ref('');

async function run(): Promise<void> {
  const start = starts.value.split(/[\s,]+/).map((name) => name.trim()).filter((name): name is QualifiedName => name.includes('/'));
  if (question.value.trim() === '' && start.length === 0) { toasts.error('Nothing to test', 'Write a question, or name items to start a context crawl from.'); return; }
  const result = await insight.test({
    ...props.scope, ...(question.value.trim() === '' ? {} : { text: question.value.trim() }), ...(start.length === 0 ? {} : { start }), judge: judge.value, hits: 10, fromHits: 3,
    ...(crawl.value ? { crawl: { maxDepth: Number(depth.value) || 3, maxDecisions: Number(decisions.value) || 256, maxTokens: Number(tokens.value) || 4000 } } : {}),
    explain: explain.value, ...(props.admin && asPerson.value.trim() !== '' ? { asPerson: asPerson.value.trim() } : {}),
  });
  if (!result.ok) { toasts.error("Couldn't run the test", result.problem); return; }
  void insight.loadTraces(props.scope, true);
}

const shown = computed<ContextTrace | undefined>(() => insight.trace.value);
watch(() => JSON.stringify(props.scope), () => { void insight.loadTraces(props.scope); void insight.loadHealth(props.scope); }, { immediate: true });

// ─── saved traces and comparing two ───
const left = ref<ContextTrace | undefined>(undefined);
const right = ref<ContextTrace | undefined>(undefined);
const comparing = computed(() => left.value !== undefined || right.value !== undefined);
async function pick(id: ContextTraceId, side: 'left' | 'right' | 'open'): Promise<void> {
  await insight.open(id);
  const trace = insight.opened.value.value;
  if (trace === undefined) { return; }
  if (side === 'open') { insight.trace.value = trace; return; }
  if (side === 'left') { left.value = trace; } else { right.value = trace; }
}
/** Run the same question again on the other side (after a change, or to compare). */
async function rerun(trace: ContextTrace): Promise<void> {
  if (trace.args === undefined) { return; }
  const result = await insight.test({ ...trace.args, label: `Again: ${trace.text ?? ''}`.slice(0, 200) });
  if (result.ok) { left.value = trace; right.value = result.value; void insight.loadTraces(props.scope, true); }
}
const found = (trace: ContextTrace | undefined): ReadonlySet<string> => new Set([...(trace?.search?.hits ?? []).filter((hit) => hit.kept).map((hit) => hit.hit.name), ...(trace?.nodes ?? []).filter((node) => node.loaded).map((node) => node.name)]);
const onlyLeft = computed(() => [...found(left.value)].filter((name) => !found(right.value).has(name)));
const onlyRight = computed(() => [...found(right.value)].filter((name) => !found(left.value).has(name)));
onMounted(() => { void insight.loadTests(props.scope); });
</script>

<template>
  <div class="search-tab" data-testid="context-search-tab">
    <form class="tester" data-testid="trace-form" @submit.prevent="run">
      <UiTextarea v-model="question" label="Question" placeholder="What would an agent ask? e.g. what's our overtime rate for holidays?" :rows="2" data-testid="trace-question" />
      <UiInput v-model="starts" label="Start the context crawl from (optional)" placeholder="Item names, separated by spaces; empty: the best search hits" data-testid="trace-starts" />
      <div class="switches">
        <UiSwitch v-model="judge" label="Judge with the search decision" description="The admin's search decision keeps or drops each hit, as in a chat." />
        <UiSwitch v-model="crawl" label="Context crawl" description="Follow the items' links, asking the Decisions model about each." data-testid="trace-crawl" />
        <UiSwitch v-model="explain" label="Explain" description="A chat model writes a reason for each decision. An extra cost; never used in real chats." data-testid="trace-explain" />
      </div>
      <div v-if="crawl" class="limits">
        <UiInput v-model="depth" label="Levels" inputmode="numeric" />
        <UiInput v-model="decisions" label="Questions" inputmode="numeric" />
        <UiInput v-model="tokens" label="Token budget" inputmode="numeric" />
        <UiInput v-if="admin" v-model="asPerson" label="As person (admins)" placeholder="act_…: what their agent would find" />
      </div>
      <div class="actions">
        <UiButton type="submit" variant="primary" icon="play" :loading="insight.tracing.busy.value" data-testid="trace-run">Run the test</UiButton>
        <span class="dim">A dry run: nothing is loaded into any chat. Its model calls are counted as tests under Costs.</span>
      </div>
    </form>

    <TraceView v-if="insight.tracing.busy.value || shown" :trace="shown" :live="insight.live.value" :running="insight.tracing.busy.value" />

    <section class="panel" data-testid="trace-saved">
      <h3 class="title">Saved traces</h3>
      <p class="dim">Your tests, and the searches and crawls agents ran in chats (kept for a while), newest first. Open one, or pick two to compare side by side.</p>
      <LoadState :loading="insight.traces.loading.value && !insight.traces.value.value" :problem="insight.traces.problem.value" :ready="insight.traces.value.value !== undefined" :empty="(insight.traces.value.value?.items.length ?? 0) === 0" empty-title="No traces yet" empty-body="Run a test above; agents' searches and crawls show here too." empty-icon="search" @retry="insight.loadTraces(scope)">
        <ul class="saved">
          <li v-for="one in insight.traces.value.value?.items ?? []" :key="one.id" class="saved-row" data-testid="trace-saved-row">
            <UiBadge :tone="one.kind === 'test' ? 'accent' : 'neutral'">{{ one.kind === 'test' ? 'Test' : one.kind === 'crawl' ? 'Crawl' : 'Search' }}</UiBadge>
            <span class="saved-text">{{ one.label ?? one.text ?? '(no question)' }}</span>
            <span class="dim">{{ one.kept }}/{{ one.hits }} kept · {{ one.loaded }} crawled · {{ money(one.cost) }} · {{ new Date(one.at).toLocaleString() }}</span>
            <span class="row-actions">
              <UiButton size="sm" variant="ghost" @click="pick(one.id, 'open')">Open</UiButton>
              <UiButton size="sm" variant="ghost" data-testid="trace-compare-left" @click="pick(one.id, 'left')">Left</UiButton>
              <UiButton size="sm" variant="ghost" data-testid="trace-compare-right" @click="pick(one.id, 'right')">Right</UiButton>
            </span>
          </li>
        </ul>
      </LoadState>
    </section>

    <section v-if="comparing" class="panel" data-testid="trace-compare">
      <div class="panel-head">
        <h3 class="title">Side by side</h3>
        <UiButton size="sm" variant="ghost" icon="x" @click="left = undefined; right = undefined">Close</UiButton>
      </div>
      <p class="dim">
        Only on the left: {{ onlyLeft.length === 0 ? 'nothing' : onlyLeft.join(', ') }}. Only on the right: {{ onlyRight.length === 0 ? 'nothing' : onlyRight.join(', ') }}.
      </p>
      <div class="compare">
        <div class="side"><TraceView v-if="left" :trace="left" /><UiButton v-if="left?.args" size="sm" variant="ghost" icon="refresh" @click="rerun(left)">Run it again on the right</UiButton><p v-if="!left" class="dim">Pick a trace for the left.</p></div>
        <div class="side"><TraceView v-if="right" :trace="right" /><p v-if="!right" class="dim">Pick a trace for the right.</p></div>
      </div>
    </section>

    <TestQuestions v-if="scope.group !== undefined" :scope="scope" :can-add="canAdd" />

    <section class="panel" data-testid="coverage-map">
      <h3 class="title">Questions that found nothing</h3>
      <p class="dim">Searches and crawls in the last 90 days that kept nothing, grouped by their main words: what context is missing.</p>
      <p v-if="(insight.health.value.value?.gaps.length ?? 0) === 0" class="dim">None: every question found something.</p>
      <ul v-else class="gaps">
        <li v-for="gap in insight.health.value.value?.gaps ?? []" :key="gap.topic" class="gap">
          <strong>{{ gap.topic }}</strong> <span class="dim">{{ gap.count }} times · last {{ new Date(gap.lastAt).toLocaleDateString() }}</span>
          <span class="dim">{{ gap.questions.join(' · ') }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.search-tab { display: grid; gap: var(--space-4); min-width: 0; }
.tester, .panel { display: grid; gap: var(--space-3); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.switches { display: grid; gap: var(--space-2); }
.limits { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: var(--space-2); }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.title { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-strong); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.saved, .gaps { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.saved-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-2); padding: var(--space-1); border-bottom: 1px solid var(--border); }
.saved-text { flex: 1; min-width: 160px; overflow-wrap: anywhere; }
.row-actions { display: inline-flex; gap: 2px; }
.compare { display: grid; gap: var(--space-3); }
@media (min-width: 1000px) { .compare { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
.side { display: grid; align-content: start; gap: var(--space-2); min-width: 0; }
.gap { display: grid; gap: 2px; padding: var(--space-1) 0; border-bottom: 1px solid var(--border); }
</style>
