<script setup lang="ts">
/**
 * The name of a service being added (an MCP server's instance, `linear`; an API service's key): made from its label
 * until the admin edits it. It names what the service adds (an MCP server's fns are `<instance>_<tool>`), so it can't
 * change later.
 */
import { ref, watch } from 'vue';
import { useParts } from './host.ts';
import { instanceNameOf } from './remote-config.ts';

const props = withDefaults(defineProps<{ label: string; hint?: string; error?: string }>(), { hint: '', error: '' });
const name = defineModel<string>({ required: true });
const edited = ref(name.value !== '');
const { Input } = useParts();

watch(() => props.label, (label) => { if (!edited.value) { name.value = instanceNameOf(label) ?? ''; } }, { immediate: true });

function type(text: string): void {
  edited.value = true;
  name.value = text;
}
</script>

<template>
  <component
    :is="Input" :model-value="name" label="Instance name" required :hint="hint" placeholder="linear"
    :error="error === '' ? '' : 'Lowercase letters, digits and dashes, starting with a letter.'" data-testid="instance-name" @update:model-value="type"
  />
</template>
