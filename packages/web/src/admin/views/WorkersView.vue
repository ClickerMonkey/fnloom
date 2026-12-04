<script setup lang="ts">
/**
 * Admin › Workers: the hub's heavy work (converting files people add, the pictures of scanned PDF pages, packing
 * system zips) runs in worker processes the launcher keeps beside the hub, so one big file never holds every chat.
 * The page has the switch, the workers connected now, the work queue, and how responsive the hub has been (the delay
 * of its event loop, and the longest times something held it). It reloads every few seconds while open.
 */
import type { WorkerView } from '@fnloom/core';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import AppPage from '../../app/AppPage.vue';
import { useStores } from '../../state/stores.ts';
import { UiBadge, UiBanner, UiSwitch, fullTime, relativeTime, type Tone } from '../../ui/index.ts';
import { useNow } from '../../ui/now.ts';
import LoadState from '../components/LoadState.vue';

const { admin, toasts } = useStores();
const store = admin.workers;
const view = computed(() => store.view.value.value);
const now = useNow(5_000);
const RELOAD = 4_000;
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  void store.load(view.value !== undefined);
  timer = setInterval(() => { void store.load(true); }, RELOAD);
});
onBeforeUnmount(() => { clearInterval(timer); });

const enabled = computed(() => view.value?.value.enabled === true);
const off = computed(() => view.value?.mode === 'off');

async function setEnabled(on: boolean): Promise<void> {
  const result = await store.save({ enabled: on });
  if (result.ok) { toasts.ok(on ? 'Heavy work goes to workers' : 'The hub does heavy work itself'); }
}

const STATE: Record<WorkerView['state'], { readonly words: string; readonly tone: Tone }> = {
  idle: { words: 'Waiting', tone: 'neutral' },
  busy: { words: 'Working', tone: 'accent' },
  stopping: { words: 'Stopping', tone: 'warn' },
};

/** Milliseconds as people read them. */
function ms(value: number): string {
  return value >= 1_000 ? `${(value / 1_000).toFixed(1)} s` : `${Math.round(value)} ms`;
}

/** How the hub has been, in a word: a delay people feel is 100 ms and up. */
const health = computed<{ readonly words: string; readonly tone: Tone } | undefined>(() => {
  const loop = view.value?.loop;
  if (loop === undefined) { return undefined; }
  if (loop.minute.max >= 1_000) { return { words: 'Stalled in the last minute', tone: 'danger' }; }
  if (loop.minute.p99 >= 100) { return { words: 'Slow at times', tone: 'warn' }; }
  return { words: 'Responsive', tone: 'ok' };
});
</script>

<template>
  <AppPage title="Workers" description="Converting files people add, reading scanned pages and packing systems run in worker processes beside the hub, so one big file never holds everyone else.">
    <LoadState
      :loading="store.view.loading.value" :problem="store.view.problem.value" :ready="view !== undefined" :empty="false" @retry="store.load()"
    >
      <template v-if="view !== undefined">
        <section class="card" data-testid="workers-switch">
          <UiSwitch
            :model-value="enabled" :disabled="store.saving.busy.value || off" label="Hand heavy work to workers"
            description="On: the launcher's workers do the hub's heavy work, and the hub does it itself whenever no worker answers. Off: the hub does it all itself, as before."
            data-testid="workers-enabled" @update:model-value="setEnabled"
          />
          <UiBanner v-if="off" tone="neutral" data-testid="workers-off">
            This hub was started with FNLOOM_WORKERS=off, so it has no workers and does all its work itself.
          </UiBanner>
        </section>

        <section class="card" aria-labelledby="workers-loop" data-testid="workers-loop">
          <header class="head">
            <h2 id="workers-loop" class="title">How responsive the hub is</h2>
            <UiBadge v-if="health !== undefined" :tone="health.tone" dot>{{ health.words }}</UiBadge>
          </header>
          <p class="note">While something holds the hub's event loop, every chat, page and socket waits for it. The delay is how late the loop ran its work.</p>
          <dl class="facts">
            <div><dt>Last minute</dt><dd>typical {{ ms(view.loop.minute.p50) }}, 99% under {{ ms(view.loop.minute.p99) }}, longest {{ ms(view.loop.minute.max) }}</dd></div>
            <div><dt>Last hour</dt><dd>typical {{ ms(view.loop.hour.p50) }}, 99% under {{ ms(view.loop.hour.p99) }}, longest {{ ms(view.loop.hour.max) }}</dd></div>
          </dl>
          <h3 class="subtitle">Held for over {{ ms(view.loop.threshold) }}</h3>
          <ul v-if="view.loop.held.length > 0" class="rows" data-testid="workers-held">
            <li v-for="hold in view.loop.held" :key="hold.at" class="row">
              <span class="what">{{ hold.during.length > 0 ? hold.during.join(', ') : 'Something the hub doesn’t name' }}</span>
              <strong>{{ ms(hold.ms) }}</strong>
              <time :title="fullTime(hold.at)">{{ relativeTime(hold.at, now) }}</time>
            </li>
          </ul>
          <p v-else class="note">Nothing has held the hub that long recently.</p>
        </section>

        <section class="card" aria-labelledby="workers-list" data-testid="workers-list">
          <header class="head">
            <h2 id="workers-list" class="title">Workers</h2>
            <UiBadge>{{ view.workers.length }} of {{ view.local }} connected</UiBadge>
          </header>
          <ul v-if="view.workers.length > 0" class="rows">
            <li v-for="worker in view.workers" :key="`${worker.id}-${worker.pid}`" class="row" :data-testid="`worker-${worker.id}`">
              <span class="what"><strong>{{ worker.id }}</strong> <span class="dim">process {{ worker.pid }}</span></span>
              <UiBadge :tone="STATE[worker.state].tone" dot :live="worker.state === 'busy'">{{ STATE[worker.state].words }}{{ worker.task === undefined ? '' : `: ${worker.task}` }}</UiBadge>
              <UiBadge v-if="!worker.current" tone="warn">Runs {{ worker.version }}; gets no work until it restarts</UiBadge>
              <span class="dim">{{ worker.done }} done, {{ worker.failed }} failed, {{ worker.memoryMb }} MB</span>
            </li>
          </ul>
          <p v-else class="note">{{ off ? 'No workers: this hub does its work itself.' : 'No worker is connected now. The launcher starts them with the hub; until one connects, the hub does the work itself.' }}</p>
        </section>

        <section class="card" aria-labelledby="workers-queue" data-testid="workers-queue">
          <h2 id="workers-queue" class="title">Work</h2>
          <dl class="facts">
            <div><dt>Waiting</dt><dd>{{ view.tasks.queued }}</dd></div>
            <div><dt>Running now</dt><dd>{{ view.tasks.running }}</dd></div>
            <div><dt>Done by workers</dt><dd>{{ view.tasks.onWorkers }}</dd></div>
            <div><dt>Done by the hub</dt><dd>{{ view.tasks.inHub }}</dd></div>
            <div><dt>Tried again</dt><dd>{{ view.tasks.retried }}</dd></div>
            <div><dt>Failed</dt><dd>{{ view.tasks.failed }}</dd></div>
            <div><dt>Cancelled</dt><dd>{{ view.tasks.cancelled }}</dd></div>
            <div><dt>Late results refused</dt><dd>{{ view.tasks.refused }}</dd></div>
          </dl>
          <p class="note">Counted since the hub started.</p>
        </section>
      </template>
    </LoadState>
  </AppPage>
</template>

<style scoped>
.card { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.head { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; justify-content: space-between; }
.title { margin: 0; font-size: var(--text-md); font-weight: var(--weight-strong); }
.subtitle { margin: 0; color: var(--text-dim); font-size: var(--text-sm); font-weight: var(--weight-strong); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: var(--space-2) var(--space-4); margin: 0; }
.facts dt { color: var(--text-dim); font-size: var(--text-sm); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.rows { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.row { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.what { flex: 1 1 12rem; min-width: 0; overflow-wrap: anywhere; }
.dim { color: var(--text-dim); font-size: var(--text-sm); }
</style>
