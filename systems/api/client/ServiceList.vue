<script setup lang="ts">
/**
 * The web API services api fns are sent to: records of the one `api` instance, searched by words in the hub's database
 * (`?q=`), each row its label, base URL, name and sign-in, opening its page. "Add API service" (`?add=1`) adds one as a
 * record; the authoring agent adds them too, from the chat (`api/make_api`). A service holds no secret: a shared token
 * is set on the API sign-ins page.
 */
import { AddServiceDialog, authSummary, ServiceRows, useAppParts, usePageHost, type PathProblems, type ServiceRow } from '@fnloom/sdk/client-ui';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import ApiServiceForm from './ApiServiceForm.vue';
import { API, apiServiceDraft, apiServiceValue, servicePath } from './logic.ts';
import type { ApiServicesStore } from './state.ts';

const props = defineProps<{ store: ApiServicesStore }>();
const host = usePageHost();
const app = useAppParts();
const { Frame, Button, Empty, Input, LoadState } = host.components;
const adding = computed({ get: () => host.query.get('add') === '1', set: (isOpen) => { host.query.set({ add: isOpen ? '1' : undefined }, { push: true }); } });

// the search box: typed words reach the URL (and the list) after a pause
const words = ref(host.query.get('q') ?? '');
const searched = computed(() => host.query.get('q') ?? '');
let pause: ReturnType<typeof setTimeout> | undefined;
watch(words, (text) => {
  clearTimeout(pause);
  pause = setTimeout(() => { host.query.set({ q: text.trim() === '' ? undefined : text }); }, 250);
});
watch(searched, (text) => { if (text !== words.value) { words.value = text; } void props.store.load(text, props.store.list.value.value !== undefined); });
onBeforeUnmount(() => { clearTimeout(pause); });

const draft = ref(apiServiceDraft());
const name = ref('');
const problems = ref<PathProblems>({});
watch(adding, (isOpen) => { if (isOpen) { draft.value = apiServiceDraft(); name.value = ''; problems.value = {}; } });

/** Services have no state of their own: a row says how people sign in. */
const LOOK = { none: { tone: 'ok', word: 'Open', live: false }, shared: { tone: 'accent', word: 'Shared sign-in', live: false }, person: { tone: 'neutral', word: 'Each person signs in', live: false } } as const;

const rows = computed(() => (props.store.list.value.value ?? []).map(({ service }): ServiceRow => ({
  key: service.name, to: { path: servicePath(service.name) }, label: service.label, where: service.baseUrl,
  look: LOOK[service.auth.kind === 'none' ? 'none' : service.auth.per],
  detail: [service.name, authSummary(service.auth), service.openapi === undefined ? '' : 'OpenAPI'].filter((part) => part !== '').join(' · '),
})));
const searching = computed(() => searched.value.trim() !== '');

onMounted(() => { void props.store.load(searched.value, props.store.list.value.value !== undefined); });

async function save(): Promise<void> {
  const checked = apiServiceValue({ ...draft.value, name: name.value });
  problems.value = checked.ok ? {} : checked.problems;
  if (!checked.ok) { return; }
  const added = await props.store.save(checked.service);
  if (!added.ok) { return; }
  const signIn = checked.service.auth.kind === 'none' ? 'Ask in the chat for fns that call it.' : 'Its sign-in is set on the API sign-ins page; then ask in the chat for fns that call it.';
  host.notify.ok(`Added ${checked.service.label}`, signIn);
  host.go({ path: servicePath(added.value.service.name), query: {} }, { replace: true });
}
</script>

<template>
  <component :is="Frame" title="API services" description="The web APIs api fns call: each a base URL and how it signs in. Fns never see a credential; people's tokens are their connections.">
    <template #actions>
      <component :is="Button" variant="ghost" icon="key" data-testid="api-sign-ins" @click="app.go({ connect: API })">Sign-ins</component>
      <component :is="Button" variant="primary" icon="plus" data-testid="add-api-service" @click="adding = true">Add API service</component>
    </template>
    <div class="page">
      <component :is="Input" v-model="words" type="search" icon="search" label="Search API services" hide-label placeholder="Search names, base URLs and descriptions" clearable data-testid="api-services-search" />
      <component :is="LoadState" :loading="store.list.loading.value" :problem="store.list.problem.value" :ready="store.list.value.value !== undefined" :empty="rows.length === 0" @retry="store.load()">
        <template #empty>
          <component :is="Empty" v-if="searching" icon="search" title="No API services match" body="Try other words." />
          <component :is="Empty" v-else icon="globe" title="No API services yet" body="Add one by its base URL and sign-in, or ask in the chat for a fn that calls a web API: the authoring agent adds its service.">
            <template #actions><component :is="Button" variant="primary" icon="plus" @click="adding = true">Add API service</component></template>
          </component>
        </template>
        <ServiceRows :rows="rows" icon="globe" testid="api-services" />
      </component>
    </div>
    <AddServiceDialog
      v-model:open="adding" v-model:instance="name" title="Add API service" description="A web API that api fns call through the hub."
      :label="draft.label" name-hint="Its fns and sign-ins name it; it can't change later." :name-error="problems['name'] ?? ''"
      :busy="store.saving.busy.value" :problem="store.saving.problem.value" @save="save"
    >
      <ApiServiceForm v-model="draft" :problems="problems" />
    </AddServiceDialog>
  </component>
</template>

<style scoped>
.page { display: grid; gap: var(--space-4); min-width: 0; }
</style>
