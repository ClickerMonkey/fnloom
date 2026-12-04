<script setup lang="ts">
/**
 * A group's test questions: each a question and the items a good search (or crawl) finds for it. Run them after a
 * source syncs or a model changes; each shows passed or failed, what it missed, and whether it got better or worse
 * than the run before.
 */
import type { ContextScopeQuery, ContextTestRecord, QualifiedName } from '@fnloom/core';
import { computed, ref } from 'vue';
import { useStores } from '../../../state/stores.ts';
import { UiBadge, UiButton, UiIconButton, UiInput, UiSwitch } from '../../../ui/index.ts';
import { money } from '../../logic/insight.ts';

const props = defineProps<{ scope: ContextScopeQuery; canAdd: boolean }>();
const { contextInsight: insight, toasts } = useStores();
const question = ref('');
const expected = ref('');
const crawl = ref(false);
const tests = computed(() => insight.tests.value.value?.tests ?? []);

/** Better, worse or the same as the run before. */
function trend(test: ContextTestRecord): 'better' | 'worse' | 'same' | undefined {
  if (test.last === undefined || test.before === undefined) { return undefined; }
  const now = test.expected.length - test.last.missing.length;
  const was = test.expected.length - test.before.missing.length;
  return now > was ? 'better' : now < was ? 'worse' : 'same';
}

async function save(): Promise<void> {
  const names = expected.value.split(/[\s,]+/).map((name) => name.trim()).filter((name): name is QualifiedName => name.includes('/'));
  if (props.scope.group === undefined || question.value.trim() === '' || names.length === 0) { toasts.error('Not saved', 'A test needs a question and the items it should find (names like memory/lunch).'); return; }
  const result = await insight.saveTest({ group: props.scope.group, question: question.value.trim(), expected: names, crawl: crawl.value }, props.scope);
  if (result.ok) { question.value = ''; expected.value = ''; toasts.ok('Test question saved'); }
}

async function runAll(): Promise<void> {
  const result = await insight.runTests(props.scope);
  if (!result.ok) { toasts.error("Couldn't run them", result.problem); return; }
  const passed = result.value.tests.filter((test) => test.last?.passed === true).length;
  toasts.ok(`${String(passed)} of ${String(result.value.tests.length)} passed`);
}
</script>

<template>
  <section class="panel" data-testid="test-questions">
    <div class="panel-head">
      <h3 class="title">Test questions</h3>
      <UiButton v-if="tests.length > 0" size="sm" icon="play" :loading="insight.testing.busy.value" data-testid="tests-run" @click="runAll">Run all</UiButton>
    </div>
    <p class="dim">Saved questions with the items a good search finds. Run them after a sync or a model change to see what improved and what regressed.</p>
    <ul v-if="tests.length > 0" class="tests">
      <li v-for="test in tests" :key="test.id" class="test" data-testid="test-question">
        <div class="line">
          <UiBadge v-if="test.last" :tone="test.last.passed ? 'ok' : 'danger'">{{ test.last.passed ? 'Passed' : 'Failed' }}</UiBadge>
          <UiBadge v-else tone="neutral">Not run</UiBadge>
          <strong class="q">{{ test.question }}</strong>
          <UiBadge v-if="trend(test) === 'better'" tone="ok">Better</UiBadge>
          <UiBadge v-if="trend(test) === 'worse'" tone="danger">Worse</UiBadge>
          <UiIconButton size="sm" icon="trash" :label="`Remove ${test.question}`" @click="insight.removeTest(test.id, scope)" />
        </div>
        <span class="dim">Expects {{ test.expected.join(', ') }}<template v-if="test.crawl"> · with a crawl</template></span>
        <span v-if="test.last && test.last.missing.length > 0" class="miss">Missed: {{ test.last.missing.join(', ') }}</span>
        <span v-if="test.last" class="dim">Last run {{ new Date(test.last.at).toLocaleString() }} · {{ money(test.last.cost) }}</span>
      </li>
    </ul>
    <form v-if="canAdd" class="add" @submit.prevent="save">
      <UiInput v-model="question" label="Question" placeholder="When is the team lunch?" data-testid="test-question-text" />
      <UiInput v-model="expected" label="Items it should find" placeholder="memory/lunch-1a2b, shared/schedule" data-testid="test-question-expected" />
      <UiSwitch v-model="crawl" label="Crawl from the hits too" />
      <UiButton type="submit" icon="plus" :loading="insight.testing.busy.value" data-testid="test-question-save">Save test question</UiButton>
    </form>
  </section>
</template>

<style scoped>
.panel { display: grid; gap: var(--space-3); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.title { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-strong); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.tests { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.test { display: grid; gap: 2px; padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius); }
.line { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.q { flex: 1; min-width: 160px; }
.miss { color: var(--danger); font-size: var(--text-sm); }
.add { display: grid; gap: var(--space-2); }
</style>
