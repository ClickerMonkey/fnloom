<script setup lang="ts">
/**
 * Adding a remote service (an MCP server, an API service): its name (made from the label until edited) below the
 * service's own form (the default slot), in the app's dialog. The parent checks the draft and adds it on `save`.
 */
import { useParts } from './host.ts';
import InstanceNameField from './InstanceNameField.vue';

withDefaults(defineProps<{
  title: string;
  description: string;
  /** The label typed in the form, which the name follows. */
  label: string;
  nameHint: string;
  nameError?: string;
  busy?: boolean;
  problem?: string;
}>(), { nameError: '', busy: false, problem: '' });
const open = defineModel<boolean>('open', { required: true });
const instance = defineModel<string>('instance', { required: true });
const emit = defineEmits<{ save: [] }>();
const { Dialog, Banner, Button } = useParts();
</script>

<template>
  <component :is="Dialog" v-model:open="open" :title="title" :description="description" width="620px">
    <form class="form" novalidate data-testid="add-service" @submit.prevent="emit('save')">
      <slot />
      <InstanceNameField v-model="instance" :label="label" :hint="nameHint" :error="nameError" />
      <component :is="Banner" v-if="problem !== ''" tone="danger">{{ problem }}</component>
      <!-- Enter in a field submits the form; the visible button is in the footer, outside it -->
      <button type="submit" hidden />
    </form>
    <template #footer>
      <component :is="Button" variant="ghost" @click="open = false">Cancel</component>
      <component :is="Button" variant="primary" :loading="busy" data-testid="add-service-save" @click="emit('save')">Add</component>
    </template>
  </component>
</template>

<style scoped>
.form { display: grid; gap: var(--space-4); }
</style>
