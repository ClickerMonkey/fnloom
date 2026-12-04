<script setup lang="ts">
/**
 * A saved widget's result (a run of a `widgets/widget` fn), drawn as the kind's result renderer: the app's result view
 * with the widget's chips (`WidgetView`), visuals, pager, drill and row actions, reading the widget fn again as the
 * chips change. Its Settings can keep the look picked there as the widget's own: that runs `make_widget` over the same
 * source, which proposes the change in the chat for the person to save. The app's fn page draws a saved widget's
 * latest run with this too.
 */
import { Json } from '@fnloom/core';
import { RESULT_VIEW, type ResultLook, type ResultView, type UntypedFn, type WithSystem } from '@fnloom/sdk';
import { computed, inject } from 'vue';
import { WidgetResult } from '../shared/spec.ts';
import type { WidgetsContract } from '../shared/index.ts';
import { lookArgs } from './proposal.ts';
import WidgetView from './WidgetView.vue';

const props = defineProps<ResultView<UntypedFn> & WithSystem<WidgetsContract['defs']>>();

const ResultViewComponent = inject(RESULT_VIEW, undefined);
/** What a run that isn't a widget's result still shows (the app's result view draws what it can). */
const raw = computed(() => { const parsed = Json.safeParse(props.result); return parsed.success ? parsed.data : null; });
const widget = computed(() => {
  const parsed = WidgetResult.safeParse(props.result);
  return parsed.success ? parsed.data : undefined;
});

async function keepLook(look: ResultLook): Promise<boolean> {
  const result = widget.value;
  if (result === undefined) { return false; }
  await props.system.run.make_widget(lookArgs(props.fn, result, look));
  return true;
}
</script>

<template>
  <WidgetView v-if="widget" :result="widget" :fn="fn" :args="args" :title="title" :view-key="run" :keep-look="keepLook" data-testid="saved-widget" />
  <component :is="ResultViewComponent" v-else-if="ResultViewComponent" :value="raw" :fn="fn" :args="args" :title="title" :view-key="run" data-testid="saved-widget" />
</template>
