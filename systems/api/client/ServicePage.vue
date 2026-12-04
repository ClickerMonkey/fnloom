<script setup lang="ts">
/**
 * One API service (`services/<service>/<tab>`), a record of the one `api` instance, its tab in the URL: the overview
 * (its base URL, sign-in, OpenAPI document and limits, a link to the API sign-ins page when it signs in, and the api fns
 * sent to it, made in the chat with `api/make_api`) and its settings (saved as the record; its name never changes, and
 * it holds no secret). Removing it removes the record: its fns stop working.
 */
import type { ConnectKey } from '@fnloom/core';
import type { FactItem, TabChoice } from '@fnloom/sdk';
import { authSummary, plainClick, useAppParts, usePageHost, useParts, type PathProblems } from '@fnloom/sdk/client-ui';
import { computed, ref, watch } from 'vue';
import ApiServiceForm from './ApiServiceForm.vue';
import { API, apiServiceDraft, apiServiceValue, servicePath, ServiceTab } from './logic.ts';
import type { ApiServicesStore } from './state.ts';

const props = defineProps<{ store: ApiServicesStore; name: ConnectKey; tab: ServiceTab }>();
const host = usePageHost();
const app = useAppParts();
const { Frame, Button, Card, Icon, Tabs, LoadState, Facts, FnList, Confirm } = useParts();

const row = computed(() => props.store.service.value.value);
const service = computed(() => row.value?.service);
const title = computed(() => service.value?.label ?? props.name);
const fns = computed(() => props.store.fns.value.value ?? []);

const tabs: readonly TabChoice[] = [{ value: 'overview', label: 'Overview' }, { value: 'settings', label: 'Settings' }];
const tab = computed({
  get: (): string => props.tab,
  set: (next: string) => { const read = ServiceTab.safeParse(next); if (read.success) { host.go({ path: servicePath(props.name, read.data) }); } },
});

const facts = computed<readonly FactItem[]>(() => {
  const s = service.value;
  if (s === undefined) { return []; }
  return [
    { label: 'Base URL', value: s.baseUrl, code: true },
    { label: 'Sign-in', value: authSummary(s.auth) },
    ...(s.openapi === undefined ? [] : [{ label: 'OpenAPI', value: s.openapi, code: true }]),
    ...(s.headers === undefined ? [] : [{ label: 'Headers', value: Object.keys(s.headers).join(', ') }]),
    { label: 'Limits', value: `${String(s.timeout / 1000)} s a request, bodies up to ${app.bytes(s.maxBody)}` },
    { label: 'Name', value: s.name, code: true },
    ...(s.allowPrivate ? [{ label: 'Private addresses', value: 'Allowed' }] : []),
    ...(s.privateTo === undefined ? [] : [{ label: 'Seen by', value: 'Only the person whose agent added it, until you share it in Settings' }]),
  ];
});

const draft = ref(apiServiceDraft());
const problems = ref<PathProblems>({});
const removing = ref(false);
watch(() => row.value?.version, () => { draft.value = apiServiceDraft(service.value); problems.value = {}; }, { immediate: true });
void props.store.show(props.name);

const back = (event: MouseEvent): void => { if (plainClick(event)) { host.go({ path: [] }); } };
const signIns = (event: MouseEvent): void => { if (plainClick(event)) { app.go({ connect: API }); } };

async function save(): Promise<void> {
  const current = row.value;
  if (current === undefined) { return; }
  // the name is the service's key: fns and connections name it, so it is the one it has
  const checked = apiServiceValue({ ...draft.value, name: current.service.name });
  problems.value = checked.ok ? {} : checked.problems;
  if (!checked.ok) { return; }
  const saved = await props.store.save(checked.service, current);
  if (saved.ok) {
    const moved = saved.value.service.baseUrl !== current.service.baseUrl && current.service.auth.kind !== 'none';
    host.notify.ok('Settings saved', moved ? 'Its base URL changed: its sign-ins are set again on the API sign-ins page.' : undefined);
  }
}

async function remove(): Promise<void> {
  const current = row.value;
  if (current === undefined) { return; }
  const ok = await props.store.remove(current);
  removing.value = false;
  if (!ok) { host.notify.error(props.store.removing.problem.value || `Couldn't remove ${title.value}.`); return; }
  host.notify.ok(`Removed ${title.value}`);
  host.go({ path: [] });
}
</script>

<template>
  <component :is="Frame" :title="title" :description="service?.description ?? ''" keep-title>
    <template #crumb>
      <a :href="host.href({ path: [] })" class="crumb" data-testid="back-to-services" @click="back"><component :is="Icon" name="chevron-left" :size="14" />API services</a>
    </template>
    <template #actions>
      <component :is="Button" icon="refresh" variant="ghost" :loading="store.service.loading.value" data-testid="service-refresh" @click="store.show(name)">Refresh</component>
      <component :is="Button" v-if="row" icon="trash" variant="ghost" data-testid="service-remove" @click="removing = true">Remove</component>
    </template>
    <component
      :is="LoadState" :loading="store.service.loading.value" :problem="store.service.problem.value" :ready="store.service.value.value !== undefined || !store.service.loading.value" :empty="service === undefined"
      empty-icon="globe" empty-title="No such API service" empty-body="It may have been removed." :lines="8" @retry="store.show(name)"
    >
      <template v-if="service">
        <component :is="Tabs" v-model="tab" :tabs="tabs" label="API service" />

        <template v-if="tab === 'overview'">
          <component :is="Card" compact>
            <component :is="Facts" :facts="facts" testid="service-facts" />
          </component>
          <div v-if="service.auth.kind !== 'none'" class="links">
            <a :href="app.href({ connect: API })" data-testid="service-connections" @click="signIns">
              <component :is="Icon" name="key" :size="14" />{{ service.auth.per === 'shared' ? 'Set its shared sign-in' : 'Sign-ins' }}
            </a>
          </div>
          <component
            :is="LoadState" :loading="store.fns.loading.value" :problem="store.fns.problem.value" :ready="store.fns.value.value !== undefined" :empty="fns.length === 0"
            empty-icon="fn" empty-title="No fns yet" :empty-body="`Ask in the chat for a fn that calls ${title}; the authoring agent reads its OpenAPI document and tests GETs.`"
            @retry="store.show(name)"
          >
            <component :is="FnList" :fns="fns" />
          </component>
        </template>

        <form v-else class="settings" novalidate data-testid="service-settings" @submit.prevent="save">
          <component :is="Card" compact>
            <ApiServiceForm v-model="draft" :problems="problems" />
          </component>
          <div class="save">
            <component :is="Button" variant="ghost" @click="draft = apiServiceDraft(service)">Revert</component>
            <component :is="Button" type="submit" variant="primary" :loading="store.saving.busy.value" data-testid="service-save">Save</component>
          </div>
          <p v-if="store.saving.problem.value !== ''" class="problem" role="alert">{{ store.saving.problem.value }}</p>
        </form>
      </template>
    </component>
    <component
      :is="Confirm" v-model:open="removing" :title="`Remove ${title}?`" body="Its fns stop working until a service of the same name is added again. People's sign-ins to it stay until they remove them."
      confirm="Remove" :busy="store.removing.busy.value" @confirm="remove"
    />
  </component>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 2px; margin-left: -2px; color: var(--text-dim); font-weight: var(--weight-medium); text-decoration: none; }
.crumb:hover { color: var(--accent); }
.links { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--text-sm); }
.links a { display: inline-flex; align-items: center; gap: var(--space-1); }
.settings { display: grid; gap: var(--space-4); max-width: 48rem; }
.save { display: flex; justify-content: flex-end; gap: var(--space-2); }
.problem { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
