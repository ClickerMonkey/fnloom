<script setup lang="ts">
/**
 * The app's icon-only button as a system page draws it (`SharedComponents.IconButton`): the icon it names when the app
 * has it, else a generic one.
 */
import { computed } from 'vue';
import { UiIconButton } from '../ui/index.ts';
import { pageIcon } from './logic.ts';

const props = withDefaults(defineProps<{ icon: string; label: string; size?: 'sm' | 'md'; disabled?: boolean }>(), { size: 'md', disabled: false });
defineEmits<{ click: [event: MouseEvent] }>();
const shown = computed(() => pageIcon(props.icon));
</script>

<template>
  <UiIconButton :icon="shown" :label="label" :size="size" :disabled="disabled" @click="$emit('click', $event)" />
</template>
