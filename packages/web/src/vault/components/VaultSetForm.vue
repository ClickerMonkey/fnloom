<script setup lang="ts">
/**
 * The set form: the only place a value comes into the vault. A secret text is typed into a masked field; anything else
 * as JSON of the entry's type. Saving sends it to the hub once (`vaultSet`), which checks it against the type, seals a
 * secret and keeps it as a new version; the form then empties, and what comes back is only that it is set (and its last
 * four). The value is never kept here, shown again, or put in the address bar.
 */
import type { VaultEntryView } from '@fnloom/core';
import { computed, ref } from 'vue';
import { useStores } from '../../state/stores.ts';
import { UiBanner, UiButton, UiInput, UiTextarea } from '../../ui/index.ts';
import { isTextType, readValue, typeWords } from '../logic.ts';

const props = defineProps<{ entry: VaultEntryView; target: 'shared' | 'mine' }>();
const emit = defineEmits<{ saved: [entry: VaultEntryView]; cancel: [] }>();
const { vault } = useStores();

const text = ref('');
const busy = ref(false);
const problem = ref('');
const plainText = computed(() => isTextType(props.entry.type));
const whose = computed(() => (props.target === 'mine' ? 'your own value' : 'the shared value'));
const replacing = computed(() => (props.target === 'mine' ? props.entry.mine?.set === true : props.entry.shared.set));

async function save(): Promise<void> {
  const read = readValue(props.entry.type, text.value);
  if (!read.ok) { problem.value = read.problem; return; }
  busy.value = true;
  problem.value = '';
  const done = await vault.set(props.entry.name, props.target, read.value);
  busy.value = false;
  // the value goes once; nothing of it is kept here
  text.value = '';
  if (!done.ok) { problem.value = done.problem; return; }
  emit('saved', done.value);
}
</script>

<template>
  <form class="set-form" data-testid="vault-set-form" autocomplete="off" @submit.prevent="save">
    <p class="lead">{{ replacing ? 'Replace' : 'Set' }} {{ whose }} of <code>{{ entry.name }}</code> ({{ typeWords(entry.type) }}).</p>
    <UiInput
      v-if="plainText" v-model="text" :type="entry.secret ? 'password' : 'text'" :label="entry.secret ? 'Secret value' : 'Value'" autocomplete="new-password" autofocus
      :hint="entry.secret ? 'Sealed when saved. Nobody sees it again; runs use it without seeing it.' : ''" data-testid="vault-set-value"
    />
    <UiTextarea
      v-else v-model="text" :label="`Value as JSON (${typeWords(entry.type)})`" :rows="5"
      :hint="entry.secret ? 'Sealed when saved. Nobody sees it again; runs use it without seeing it.' : ''" data-testid="vault-set-value"
    />
    <UiBanner v-if="entry.secret && entry.hosts.length > 0" tone="neutral" icon="shield">It is only ever sent to {{ entry.hosts.join(', ') }}.</UiBanner>
    <UiBanner v-if="problem" tone="danger" data-testid="vault-set-problem">{{ problem }}</UiBanner>
    <div class="actions">
      <UiButton variant="ghost" data-testid="vault-set-cancel" @click="emit('cancel')">Cancel</UiButton>
      <UiButton variant="primary" type="submit" :loading="busy" icon="key" data-testid="vault-set-save">{{ entry.secret ? 'Seal and save' : 'Save' }}</UiButton>
    </div>
  </form>
</template>

<style scoped>
.set-form { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.lead { margin: 0; color: var(--text-dim); }
.actions { display: flex; flex-wrap: wrap; gap: var(--space-2); justify-content: flex-end; }
</style>
