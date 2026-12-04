<script setup lang="ts">
/**
 * The Vault's list, for each person (`/vault`) and in the admin area (`/admin/vault`): every entry the person may see
 * (an admin: every entry), those waiting for a value first, narrowed to those waiting or their own, and searched by
 * words; a count of what waits for them; and a New entry dialog that declares one (a secret's value is never typed
 * here: it is set on its entry's set form).
 */
import type { VaultEntryView, VaultPer } from '@fnloom/core';
import { computed, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { z } from 'zod';
import { links, ROUTES } from '../../app/routes.ts';
import { useRouteQuery } from '../../app/url.ts';
import LoadState from '../../admin/components/LoadState.vue';
import { useStores } from '../../state/stores.ts';
import { UiBanner, UiButton, UiChipInput, UiDialog, UiInput, UiSegmented, UiSwitch } from '../../ui/index.ts';
import { PER_WORDS } from '../logic.ts';
import VaultEntryList from './VaultEntryList.vue';

const props = withDefaults(defineProps<{ admin?: boolean }>(), { admin: false });
const { vault } = useStores();
const router = useRouter();
const query = useRouteQuery(ROUTES.vault);
const Filter = z.enum(['all', 'pending', 'mine']);
const filter = query.choice('filter', Filter, 'all');
const words = query.draft('q');

const entries = shallowRef<readonly VaultEntryView[]>([]);
const waitingCount = ref(0);
const loading = ref(false);
const problem = ref('');
async function load(): Promise<void> {
  loading.value = true;
  const listed = await vault.list({ ...(filter.value === 'all' ? {} : { filter: filter.value }), ...(words.value.value === '' ? {} : { text: words.value.value }) });
  loading.value = false;
  if (!listed.ok) { problem.value = listed.problem; return; }
  problem.value = '';
  entries.value = listed.value.entries;
  waitingCount.value = listed.value.waiting;
}
watch([filter, words.value], () => { void load(); }, { immediate: true });

const FILTERS = computed(() => [
  { value: 'all' as const, label: 'All' },
  { value: 'pending' as const, label: waitingCount.value > 0 ? `Waiting (${String(waitingCount.value)})` : 'Waiting' },
  { value: 'mine' as const, label: 'Mine' },
]);

// declaring an entry: its name, words, kind, whose value and hosts; never a secret's value
const declaring = ref(false);
const draft = ref<{ name: string; label: string; description: string; secret: boolean; per: VaultPer; hosts: string[] }>({ name: '', label: '', description: '', secret: true, per: 'shared', hosts: [] });
const declareProblem = ref('');
const declareBusy = ref(false);
const PER_OPTIONS = (['shared', 'either', 'person'] as const).map((value) => ({ value, label: PER_WORDS[value] }));
const readHost = (text: string): string | undefined => (/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(text.trim()) ? text.trim().toLowerCase() : undefined);
async function declare(): Promise<void> {
  declareBusy.value = true;
  const { name, label, description, secret, per, hosts } = draft.value;
  const made = await vault.declare({ name: name.trim(), secret, per, ...(label.trim() === '' ? {} : { label: label.trim() }), ...(description.trim() === '' ? {} : { description: description.trim() }), ...(secret ? { hosts } : {}) });
  declareBusy.value = false;
  if (!made.ok) { declareProblem.value = made.problem; return; }
  declaring.value = false;
  void router.push(props.admin ? links.adminVaultEntry(made.value.name, { set: 'shared' }) : links.vaultEntry(made.value.name, made.value.per === 'person' ? { set: 'mine' } : {}));
}
function openDeclare(): void {
  draft.value = { name: '', label: '', description: '', secret: true, per: 'shared', hosts: [] };
  declareProblem.value = '';
  declaring.value = true;
}
</script>

<template>
  <div class="vault-list" data-testid="vault-list">
    <div class="bar">
      <UiSegmented v-model="filter" :options="FILTERS" label="Which entries" />
      <UiInput v-model="words.draft.value" type="search" label="Search" hide-label placeholder="Search the vault" icon="search" size="sm" clearable />
      <UiButton variant="primary" icon="plus" size="sm" data-testid="vault-new" @click="openDeclare">New entry</UiButton>
    </div>
    <UiBanner v-if="waitingCount > 0 && filter !== 'pending'" tone="warn" icon="key" data-testid="vault-waiting-banner">
      {{ waitingCount === 1 ? 'One entry waits' : `${String(waitingCount)} entries wait` }} for a value from you.
    </UiBanner>
    <LoadState
      :loading="loading && entries.length === 0" :problem="problem" :ready="entries.length > 0" :empty="!loading && entries.length === 0" empty-icon="key"
      empty-title="Nothing in the vault yet" empty-body="Fns that need an API key or an account id add an entry here; you can add one too." @retry="load"
    >
      <VaultEntryList :entries="entries" :admin="admin" />
    </LoadState>
    <UiDialog v-model:open="declaring" title="New vault entry" description="A named value fns can need. A secret's value is set on its own form after this, and sealed." width="520px">
      <form class="declare" data-testid="vault-declare" @submit.prevent="declare">
        <UiInput v-model="draft.name" label="Name" placeholder="maps_api_key" hint="snake_case; code reads it as vault.<name>" autofocus data-testid="vault-declare-name" />
        <UiInput v-model="draft.label" label="Label" placeholder="Maps API key" />
        <UiInput v-model="draft.description" label="What it holds and where it comes from" placeholder="The key from the provider's account, Settings › API keys" />
        <UiSwitch v-model="draft.secret" label="Secret: sealed, and only ever passed as its placeholder" />
        <UiSegmented v-model="draft.per" :options="PER_OPTIONS" label="Whose value" />
        <UiChipInput v-if="draft.secret" v-model="draft.hosts" :read="readHost" label="Hosts it may be sent to" placeholder="api.example.com" refusal="Write a host like api.example.com, or *.example.com." testid="vault-declare-hosts" />
        <UiBanner v-if="declareProblem" tone="danger">{{ declareProblem }}</UiBanner>
      </form>
      <template #footer>
        <UiButton variant="ghost" @click="declaring = false">Cancel</UiButton>
        <UiButton variant="primary" :loading="declareBusy" data-testid="vault-declare-save" @click="declare">Add</UiButton>
      </template>
    </UiDialog>
  </div>
</template>

<style scoped>
.vault-list { display: grid; gap: var(--space-4); }
.bar { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); align-items: center; }
.bar > :nth-child(2) { flex: 1; min-width: 12rem; }
.declare { display: grid; gap: var(--space-3); }
</style>
