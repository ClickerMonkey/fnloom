<script setup lang="ts">
/**
 * A named place in a page where extensions draw their components (`api.addToSlot`), each given the slot's props
 * (`bind`), in order. With nothing registered it draws nothing at all: no wrapper, so the page's layout is as before.
 */
import { computed } from 'vue';
import type { SlotName } from './api.ts';
import { useExtensions } from './inject.ts';

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ name: SlotName; bind?: Readonly<Record<string, unknown>> }>(), { bind: () => ({}) });
const extensions = useExtensions();
const entries = computed(() => extensions.slot(props.name));
</script>

<template>
  <component :is="entry.item.component" v-for="entry in entries" :key="`${entry.extension}:${entry.item.id}`" v-bind="bind" />
</template>
