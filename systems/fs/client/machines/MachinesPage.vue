<script setup lang="ts">
/**
 * The Machines page (`/s/fs/machines`): every connected fs instance is a machine. A picker on top lists them (the
 * hub's `systemInstances`, so it follows what the person may see) with whether each is online and records metrics
 * (its `fs/metrics_list`, read quietly on each online one); then a Metrics tab and a Files tab for the one picked.
 * The machine, the tab and the range are in the URL (`?on=`, `?tab=`, `?range=`), so a refresh or a shared link
 * shows the same view.
 */
import { InstanceName, QualifiedName, SystemName, type PageInstance } from '@fnloom/core';
import type { PageViewOf, SelectChoice } from '@fnloom/sdk';
import { computed, onMounted, ref, shallowRef } from 'vue';
import { fs, type FsContract } from '../../shared/index.ts';
import MachineFiles from './MachineFiles.vue';
import MachineMetrics from './MachineMetrics.vue';
import { METRIC_FNS, MetricsListJson, problemText } from './metrics.ts';

/** The page's tabs. */
const TABS = [{ id: 'metrics', label: 'Metrics' }, { id: 'files', label: 'Files' }] as const;
type TabId = (typeof TABS)[number]['id'];

const view = defineProps<PageViewOf<FsContract>>();
const host = view.host;
const { Frame, Select, Badge, LoadState, Empty } = host.components;

const instances = shallowRef<readonly PageInstance[]>([]);
/** Whether each online instance records metrics, once its list was read; its hostname too. */
const recording = ref<Record<string, { recording: boolean; hostname: string } | undefined>>({});
const loading = ref(true);
const problem = ref('');

const on = host.query.bind('on');
const current = computed((): PageInstance | undefined => instances.value.find((i) => i.instance === on.value) ?? instances.value.find((i) => i.online) ?? instances.value[0]);
const tab = computed((): TabId => (host.query.get('tab') === 'files' ? 'files' : 'metrics'));

/** A machine's state in words, for the picker. */
function stateOf(instance: PageInstance): string {
  const records = recording.value[instance.instance];
  const parts = [instance.online ? 'online' : 'offline', records === undefined ? '' : records.recording ? 'recording' : 'not recording'];
  return parts.filter((part) => part !== '').join(', ');
}
const choices = computed((): SelectChoice[] => instances.value.map((i) => ({ value: i.instance, label: `${i.instance} (${stateOf(i)})` })));

async function load(): Promise<void> {
  loading.value = true;
  problem.value = '';
  try {
    instances.value = await host.hub.caller('systemInstances').call({ system: SystemName.parse(fs.name) });
  } catch (error) {
    problem.value = problemText(error, 'The machines could not be read.');
  } finally {
    loading.value = false;
  }
  // whether each records is read after the list shows, one machine at a time not holding up the others
  const readFn = host.hub.caller('readFn');
  await Promise.all(instances.value.filter((i) => i.online).map(async (i) => {
    try {
      const list = MetricsListJson.parse(await readFn.call({ fn: QualifiedName.parse(METRIC_FNS.list), args: {}, on: InstanceName.parse(i.instance) }));
      recording.value = { ...recording.value, [i.instance]: { recording: list.recording, hostname: list.machine.hostname } };
    } catch {
      // an older fs without the metrics fns, or one that just went: its state stays unsaid
    }
  }));
}
onMounted(() => { void load(); });

function pick(tabId: TabId): void {
  host.query.set({ tab: tabId === 'metrics' ? undefined : tabId });
}
</script>

<template>
  <Frame title="Machines" description="Each connected machine: what it is doing now and over time, and its files." width="wide" keep-title>
    <LoadState :loading="loading" :problem="problem" :ready="instances.length > 0" :empty="!loading && problem === '' && instances.length === 0" @retry="load">
      <template #empty>
        <Empty icon="monitor" title="No machines yet" body="Each machine running the files system (fs) shows here once it is paired with the hub." />
      </template>
      <div class="picker" data-testid="machines-picker">
        <Select v-if="current" :model-value="current.instance" :options="choices" label="Machine" hide-label data-testid="machines-select" @update:model-value="(value: string) => { on.value = value; }" />
        <div v-if="current" class="state">
          <Badge :tone="current.online ? 'ok' : 'neutral'" dot>{{ current.online ? 'Online' : 'Offline' }}</Badge>
          <Badge v-if="recording[current.instance]" :tone="recording[current.instance]?.recording ? 'accent' : 'neutral'" :live="recording[current.instance]?.recording === true">
            {{ recording[current.instance]?.recording ? 'Recording' : 'Not recording' }}
          </Badge>
          <span v-if="current.description" class="desc">{{ current.description }}</span>
        </div>
      </div>

      <div class="tabs" role="tablist" aria-label="Machine" data-testid="machines-tabs">
        <button
          v-for="t in TABS" :id="`machines-tab-${t.id}`" :key="t.id" type="button" role="tab" class="tab" :aria-selected="tab === t.id"
          :aria-controls="`machines-panel-${t.id}`" :tabindex="tab === t.id ? 0 : -1" @click="pick(t.id)"
        >
          {{ t.label }}
        </button>
      </div>

      <div v-if="current" :id="`machines-panel-${tab}`" role="tabpanel" :aria-labelledby="`machines-tab-${tab}`" class="panel">
        <MachineMetrics v-if="tab === 'metrics'" :key="`m-${current.instance}`" :host="host" :instance="current.instance" :online="current.online" />
        <MachineFiles v-else :key="`f-${current.instance}`" :host="host" :instance="current.instance" :online="current.online" />
      </div>
    </LoadState>
  </Frame>
</template>

<style scoped>
.picker { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); margin-bottom: var(--space-3); }
.picker > :first-child { flex: 0 1 320px; min-width: 0; }
.state { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
.desc { color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
.tabs { display: flex; gap: var(--space-1); margin-bottom: var(--space-4); border-bottom: 1px solid var(--border); }
.tab {
  min-height: var(--control); padding: 0 var(--space-3); border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px;
  background: none; color: var(--text-dim); font: inherit; font-size: var(--text-md); cursor: pointer;
}
.tab[aria-selected='true'] { border-bottom-color: var(--accent); color: var(--text); font-weight: var(--weight-medium); }
.tab:focus-visible { outline: none; box-shadow: var(--ring); border-radius: var(--radius-sm) var(--radius-sm) 0 0; }
.panel { min-width: 0; }
@media (max-width: 559.98px) { .picker > :first-child { flex: 1 1 100%; } }
</style>
