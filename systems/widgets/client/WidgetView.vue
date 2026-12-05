<script setup lang="ts">
/**
 * A widget's result drawn: the app's result view (`RESULT_VIEW`: the rows and every chart, pager, drill, row actions,
 * exports, full screen and Settings) with the widget's own chip row above the rows, in the view's `controls` slot. The
 * chips read the latest run's output (`WidgetResult.controls`) and run the widget again through the slot (`run`), so a
 * chip set, a preset, a pager page and a chart's range all read the widget fn again. A proposal's preview draws
 * without `fn`: its chips show their values and run nothing.
 */
import { jsonOf, type Json, type QualifiedName } from '@fnloom/core';
import { RESULT_VIEW, type ResultControls, type ResultLook } from '@fnloom/sdk';
import { computed, inject } from 'vue';
import type { WidgetResult } from '../shared/spec.ts';
import ChipRow from './ChipRow.vue';

const props = withDefaults(defineProps<{
  result: WidgetResult;
  title: string;
  fn?: QualifiedName | undefined;
  args?: Json | undefined;
  viewKey?: string;
  keepLook?: ((look: ResultLook) => Promise<boolean>) | undefined;
}>(), { fn: undefined, args: undefined, viewKey: '', keepLook: undefined });

const ResultViewComponent = inject(RESULT_VIEW, undefined);
// as JSON: a parsed result (a proposal's preview, decoded by its type) can carry fields set to `undefined`
const value = computed(() => jsonOf(props.result));
</script>

<template>
  <component :is="ResultViewComponent" v-if="ResultViewComponent" :value="value" :fn="fn" :args="args" :title="title" :view-key="viewKey" :keep-look="keepLook">
    <template #controls="controls: ResultControls"><ChipRow :view="controls" /></template>
  </component>
</template>
