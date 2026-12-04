<script setup lang="ts">
/**
 * A plan, opened from its chat card or the Context page's Plans tab (`v-model:open`): what it is for and its counts,
 * then two views. Outline: every question indented under the option that raised it, its options as chips to pick (one
 * or more), a text area for the person's own detail, ruled-out questions greyed with why (the reason can be edited),
 * and a link to each question's context item. Graph: the same plan as boxes and edges. Answers save at once and the
 * plan redraws with what the hub answered (what they ruled out, what came back, where planning deeper would help).
 * "Plan deeper" (the whole plan, or "here" on one question) and the markdown export are in the footer.
 */
import type { PlanAnswer, PlanReason, QualifiedName, RunId } from '@fnloom/core';
import { computed, nextTick, ref, watch } from 'vue';
import LoadState from '../../../admin/components/LoadState.vue';
import { useStores } from '../../../state/stores.ts';
import { copyText, UiButton, UiDialog, UiSegmented } from '../../../ui/index.ts';
import { exportName, outlineRows, planLine } from '../../logic/plans.ts';
import PlanGraph from './PlanGraph.vue';
import PlanQuestionRow from './PlanQuestionRow.vue';

const props = withDefaults(defineProps<{ run: RunId; canDeepen?: boolean }>(), { canDeepen: true });
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ deeper: [under: QualifiedName | undefined] }>();

const { context, toasts } = useStores();
const plans = context.plans;
const view = ref<'outline' | 'graph'>('outline');
const VIEWS = [{ value: 'outline', label: 'Outline', icon: 'list' }, { value: 'graph', label: 'Graph', icon: 'graph' }] as const;

watch([open, () => props.run], ([isOpen]) => { if (isOpen) void plans.show(props.run); }, { immediate: true });
context.follow();

const plan = computed(() => (plans.open.value.value?.run === props.run ? plans.open.value.value.plan : undefined));
const rows = computed(() => (plan.value === undefined ? [] : outlineRows(plan.value)));
const deeper = computed(() => new Set(plans.deeper.value));

async function answer(change: { answer?: PlanAnswer; reason?: PlanReason }): Promise<void> {
  const outcome = await plans.answer(props.run, change);
  if (!outcome.ok) { toasts.error("Couldn't save that", outcome.problem); return; }
  const [skipped] = outcome.value.skipped;
  if (skipped !== undefined) toasts.error("Part of that wasn't saved", skipped.reason);
}

/** Show a question in the outline (from the graph, or a "shown above" row). */
async function jump(name: QualifiedName): Promise<void> {
  view.value = 'outline';
  await nextTick();
  document.querySelector(`[data-testid="plan-question"][data-question="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

async function download(): Promise<void> {
  const markdown = await plans.markdown(props.run);
  if (markdown === undefined) { toasts.error("Couldn't export the plan"); return; }
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = exportName(plan.value?.description ?? 'plan');
  link.click();
  URL.revokeObjectURL(url);
}

async function copy(): Promise<void> {
  const markdown = await plans.markdown(props.run);
  if (markdown === undefined || !(await copyText(markdown))) { toasts.error("Couldn't copy the plan"); return; }
  toasts.ok('Copied the plan as markdown');
}
</script>

<template>
  <UiDialog v-model:open="open" title="Plan" :description="plan?.description ?? ''" width="min(920px, 100vw)" data-testid="plan-dialog">
    <LoadState :loading="plans.open.loading.value && plan === undefined" :problem="plans.open.problem.value" :ready="plan !== undefined" :empty="false" @retry="plans.show(run)">
      <div v-if="plan" class="plan">
        <div class="top">
          <p class="line" data-testid="plan-dialog-counts">{{ planLine(plan) }}</p>
          <UiSegmented v-model="view" :options="VIEWS" label="Plan view" data-testid="plan-view" />
        </div>
        <ul v-if="view === 'outline'" class="outline" data-testid="plan-outline">
          <PlanQuestionRow
            v-for="(row, index) in rows" :key="`${row.question.name}-${index}`" :row="row" :busy="plans.busyQuestion.value === row.question.name"
            :deeper="deeper.has(row.question.name)" :can-deepen="canDeepen"
            @answer="answer({ answer: $event })" @reason="answer({ reason: $event })" @deeper="emit('deeper', $event)" @jump="jump"
          />
        </ul>
        <PlanGraph v-else :plan="plan" @pick="jump" />
      </div>
    </LoadState>
    <template #footer>
      <UiButton variant="ghost" icon="copy" data-testid="plan-copy" @click="copy">Copy markdown</UiButton>
      <UiButton variant="ghost" icon="download" data-testid="plan-export" @click="download">Export</UiButton>
      <UiButton v-if="canDeepen" icon="tree" data-testid="plan-deeper" @click="emit('deeper', undefined)">Plan deeper</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.plan { display: grid; gap: var(--space-3); min-width: 0; }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
.line { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.outline { display: grid; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); list-style: none; overflow: hidden; }
</style>
