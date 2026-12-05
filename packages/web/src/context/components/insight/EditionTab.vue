<script setup lang="ts">
/**
 * A Context tab another edition (or an extension) fills: its component when one registered it (`addContextTab`),
 * else its locked panel (`pro/`). Contributors: fnloom Pro's measures of who adds context and how good it is.
 */
import type { ContextGroupView, ContextScopeQuery } from '@fnloom/core';
import { computed } from 'vue';
import { useExtensions } from '../../../extensions/index.ts';
import { inlineComponent } from '../../../extensions/registry.ts';
import { FEATURES } from '../../../pro/catalog.ts';
import ProPanel from '../../../pro/ProPanel.vue';

const props = defineProps<{ tab: 'contributors'; group: ContextGroupView | undefined; scope: ContextScopeQuery }>();
const extensions = useExtensions();
const added = computed(() => extensions.contextTabs(props.tab)[0]);
const component = computed(() => (added.value === undefined ? undefined : inlineComponent(added.value.item)));
const locked = FEATURES.find((feature) => feature.id === props.tab);
</script>

<template>
  <component :is="component" v-if="component" :group="group" :scope="scope" />
  <div v-else-if="locked" data-testid="contributors-placeholder"><ProPanel :feature="locked" /></div>
</template>
