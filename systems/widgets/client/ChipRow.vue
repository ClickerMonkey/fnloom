<script setup lang="ts">
/**
 * The widget's chip row as the result view's `controls` slot draws it: the chips and presets of the level shown (read
 * from its output, so a drill level, a plain table, has none), staged and applied through the view (`ChipState`).
 */
import type { ResultControls } from '@fnloom/sdk';
import { computed } from 'vue';
import { WidgetResult } from '../shared/spec.ts';
import { ChipState } from './chips.ts';
import WidgetChips from './WidgetChips.vue';

const props = defineProps<{ view: ResultControls }>();
const chips = new ChipState(() => props.view);
const presets = computed(() => { const parsed = WidgetResult.safeParse(props.view.value); return parsed.success ? parsed.data.presets : []; });
</script>

<template>
  <WidgetChips
    :controls="chips.controls.value" :presets="presets" :current-of="(arg) => chips.value(arg)" :dirty="chips.dirty.value" :busy="view.busy" :editable="view.editable"
    @stage="(arg, value) => chips.stage(arg, value)" @apply="chips.apply()" @discard="chips.discard()" @preset="chips.preset($event)"
  />
</template>
