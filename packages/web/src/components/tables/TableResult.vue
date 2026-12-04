<script setup lang="ts">
/**
 * A run's result that is rows, and the app's result view systems' renderers draw with (the SDK's `RESULT_VIEW`, props
 * `ResultViewProps`): a shown result (core's `ShownResult`, such as a widget's run) or a plain result table drawn in
 * the table view (every fitting visual, its rows' actions, read-only when a write returned it). A plain table's 3-dot
 * menu also lists what loaded systems add to it (`client({ resultItems })`: the widgets system's "Make a widget", which
 * asks the agent through the page's host). A proposal's preview draws as it is (its system's renderer adds its card
 * and Save). A system draws its own controls above the rows through the `controls` slot (the widgets system's chips).
 * Where the result can keep the look picked in Settings (`keepLook`: a saved widget), Settings offers it.
 */
import type { Json, QualifiedName } from '@fnloom/core';
import type { ResultControls, ResultItemEntry, ResultItemView, ResultLook } from '@fnloom/sdk';
import { computed, inject, ref } from 'vue';
import { useStoresIfAny } from '../../state/stores.ts';
import type { MenuAction } from '../../ui/index.ts';
import { isIconName } from '../results/visuals.ts';
import { frameOf } from './table-source.ts';
import TableView from './TableView.vue';
import { resultTableOf, shownResultOf, TABLE_HOST } from './tables.ts';

const props = withDefaults(defineProps<{
  value: Json;
  title: string;
  /** The fn that returned it; without one it draws only what it has (a preview). */
  fn?: QualifiedName | undefined;
  /** The args it ran with. */
  args?: Json | undefined;
  viewKey?: string;
  keepLook?: ((look: ResultLook) => Promise<boolean>) | undefined;
}>(), { fn: undefined, args: undefined, viewKey: '', keepLook: undefined });
defineSlots<{ controls?: (props: ResultControls) => unknown }>();

const host = inject(TABLE_HOST, undefined);
const stores = useStoresIfAny();
const frame = computed(() => frameOf(props.value, props.title));
const isShown = computed(() => shownResultOf(props.value) !== undefined);
const asking = ref(false);
/** What a plain table (not a shown result, not a write's rows) is offered by loaded systems, where there is an agent to ask. */
const offered = computed((): readonly ResultItemEntry[] => {
  const table = resultTableOf(props.value);
  if (props.fn === undefined || table === undefined || frame.value?.readOnly === true || host?.ask === undefined) { return []; }
  const view: ResultItemView = { fn: props.fn, args: props.args, table, readOnly: false };
  return stores?.chat.renderers.resultItems(view) ?? [];
});
const items = computed((): MenuAction<string>[] => offered.value.map((item, i) => ({
  value: `result-item-${String(i)}`, label: item.label, icon: isIconName(item.icon) ? item.icon : 'layers', disabled: asking.value,
})));

async function onItem(value: string): Promise<void> {
  const item = offered.value[Number(value.slice('result-item-'.length))];
  const table = resultTableOf(props.value);
  const ask = host?.ask;
  if (item === undefined || table === undefined || ask === undefined || props.fn === undefined || asking.value) { return; }
  asking.value = true;
  try { await item.run({ fn: props.fn, args: props.args, table, readOnly: false }, ask); } finally { asking.value = false; }
}
</script>

<template>
  <TableView
    v-if="frame" :key="viewKey" :frame="frame" :fn="isShown || frame.readOnly ? fn : undefined" :args="args" :view-key="viewKey" :show-title="frame.title !== title"
    :keep-look="keepLook" :items="items" @item="onItem"
  >
    <template v-if="$slots['controls']" #controls="controls"><slot name="controls" v-bind="controls" /></template>
  </TableView>
</template>
