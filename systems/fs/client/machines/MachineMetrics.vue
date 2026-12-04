<script setup lang="ts">
/**
 * The Machines page's Metrics tab, for one fs instance (a machine): live tiles from its latest sample, a range picker
 * (1h · 6h · 1d · 7d · 30d · 1y, kept in `?range=`), and cards for CPU (average as an area, the busiest moment as a
 * line), each core as a heatmap, memory, GPU use, GPU temperature and power, network per adapter, disk, the drives'
 * space, and the busiest processes (admins only, sortable).
 *
 * Everything is a quiet read of fs's metrics fns on that instance (`readFn` with `on`): the charts every 30 seconds,
 * the latest sample every 2 seconds with `watch` (so the machine samples every second while the page is open), and on
 * the last hour the seconds since the last stored point are drawn as they come. A machine that doesn't record says so,
 * with a link to its config for admins.
 */
import { InstanceName, QualifiedName, type Json } from '@fnloom/core';
import type { PageHost } from '@fnloom/sdk';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import CoreHeatmap from './CoreHeatmap.vue';
import TimeChart, { type ChartLine } from './TimeChart.vue';
import {
  CHART_METRICS, METRIC_FNS, MachineNowJson, MetricsListJson, MetricsReadJson, RANGES, RANGE_WORDS, TopProcessesJson, adaptersOf, coresOf, fmt, gpusOf, heatCells,
  keepLive, pointsOf, problemText, rangeMs, rangeOf, shortAdapter, sortedProcesses, withLive, type ProcessSort, type RangeName, type SampleJson,
} from './metrics.ts';
import { usePalette } from './palette.ts';

/** How often the charts are read again, the latest sample, and the processes (ms). */
const CHARTS_EVERY = 30_000;
const NOW_EVERY = 2_000;
const PROCESSES_EVERY = 5_000;
/** How many columns the per-core heatmap has. */
const HEAT_COLUMNS = 48;

const props = defineProps<{ host: PageHost; instance: string; online: boolean }>();
const { Banner, Button, Empty, LoadState } = props.host.components;
const palette = usePalette();
const admin = computed(() => props.host.user.role === 'admin');
const readFn = props.host.hub.caller('readFn');
const range = computed((): RangeName => rangeOf(props.host.query.get('range')));

const list = shallowRef<MetricsListJson>();
const read = shallowRef<MetricsReadJson>();
const now = shallowRef<MachineNowJson>();
const live = shallowRef<readonly SampleJson[]>([]);
const top = shallowRef<TopProcessesJson>();
const loading = ref(true);
const problem = ref('');
const processProblem = ref('');
const sort = ref<ProcessSort>({ by: 'cpu', down: true });
const clock = ref(Date.now());

/** A quiet read of one of fs's metrics fns on this machine. */
async function quiet(fn: string, args: Readonly<Record<string, Json>>): Promise<Json> {
  return readFn.call({ fn: QualifiedName.parse(fn), args, on: InstanceName.parse(props.instance) });
}

async function loadList(): Promise<void> {
  list.value = MetricsListJson.parse(await quiet(METRIC_FNS.list, {}));
}

async function loadCharts(): Promise<void> {
  read.value = MetricsReadJson.parse(await quiet(METRIC_FNS.read, { metrics: CHART_METRICS, last: range.value }));
  clock.value = Date.now();
}

async function loadNow(): Promise<void> {
  const since = live.value.at(-1)?.at ?? now.value?.sample?.at;
  const answer = MachineNowJson.parse(await quiet(METRIC_FNS.now, { watch: true, ...(since === undefined ? {} : { since: new Date(since).toISOString() }) }));
  now.value = answer;
  clock.value = Date.now();
  if (range.value === '1h') { live.value = keepLive(live.value, answer.recent, clock.value, rangeMs('1h')); }
}

async function loadProcesses(): Promise<void> {
  if (!admin.value || list.value?.recording !== true) { return; }
  try {
    top.value = TopProcessesJson.parse(await quiet(METRIC_FNS.processes, {}));
    processProblem.value = '';
  } catch (error) {
    processProblem.value = problemText(error, 'The processes could not be read.');
  }
}

/** Read everything again from the start (a new machine or range). */
async function load(): Promise<void> {
  loading.value = true;
  problem.value = '';
  try {
    await loadList();
    await Promise.all([loadCharts(), list.value?.recording === true ? loadNow() : Promise.resolve(), loadProcesses()]);
  } catch (error) {
    problem.value = problemText(error, `${props.instance} could not be read.`);
  } finally {
    loading.value = false;
  }
}

const timers: ReturnType<typeof setInterval>[] = [];
/** Run `work` every `ms` while the page is in view and nothing failed, its errors kept quiet (the next one tries again). */
function every(ms: number, work: () => Promise<void>): void {
  timers.push(setInterval(() => {
    if (document.visibilityState !== 'visible' || loading.value || problem.value !== '' || list.value?.recording !== true) { return; }
    void work().catch(() => undefined);
  }, ms));
}
onMounted(() => {
  void load();
  every(CHARTS_EVERY, async () => { await Promise.all([loadList(), loadCharts()]); });
  every(NOW_EVERY, loadNow);
  every(PROCESSES_EVERY, loadProcesses);
});
onBeforeUnmount(() => { for (const timer of timers) { clearInterval(timer); } });
watch(() => props.instance, () => { live.value = []; top.value = undefined; void load(); });
watch(range, () => { live.value = []; void loadCharts().catch((error: unknown) => { problem.value = problemText(error, 'The charts could not be read.'); }); });

/** The range shown, ending now. */
const span = computed(() => ({ from: clock.value - rangeMs(range.value), to: clock.value }));
/** A metric's averages (or maximums), with the live seconds on the last hour. */
const pts = (name: string, key: 'avg' | 'max' = 'avg') => (range.value === '1h' && key === 'avg' ? withLive(pointsOf(read.value, name, key), live.value, name) : pointsOf(read.value, name, key));

const sample = computed(() => now.value?.sample ?? undefined);
const machine = computed(() => list.value?.machine ?? now.value?.machine);
const recording = computed(() => list.value?.recording === true);
const hasData = computed(() => Object.values(read.value?.series ?? {}).some((series) => series.avg.some((value) => value !== null)));
const cores = computed(() => coresOf(Object.keys(read.value?.series ?? {})));
const gpus = computed(() => gpusOf(read.value));
const adapters = computed(() => adaptersOf(read.value));
const gpuHeat = computed(() => gpus.value.some((i) => pointsOf(read.value, `gpu.${String(i)}.temp`).some((p) => p[1] !== null)));
const gpuPower = computed(() => gpus.value.some((i) => pointsOf(read.value, `gpu.${String(i)}.power`).some((p) => p[1] !== null)));
const hasDisk = computed(() => pointsOf(read.value, 'disk.read').some((p) => p[1] !== null));
const configHref = computed(() => `/admin/systems/fs/instances/${encodeURIComponent(props.instance)}/config`);

const cpuLines = computed((): ChartLine[] => [
  { name: 'Average', points: pts('cpu'), area: true, color: 0 },
  // on the last hour a slot is 5 seconds: its busiest moment is its average
  ...(range.value === '1h' ? [] : [{ name: 'Busiest moment', points: pts('cpu', 'max'), color: 1 }]),
]);
const memoryLines = computed((): ChartLine[] => [{ name: 'In use', points: pts('memory'), area: true, color: 2 }]);
const gpuLines = computed((): ChartLine[] => gpus.value.map((i, k) => ({ name: gpus.value.length > 1 ? gpuName(i) : 'Use', points: pts(`gpu.${String(i)}.use`), area: true, color: k })));
const tempLines = computed((): ChartLine[] => gpus.value.map((i, k) => ({ name: gpus.value.length > 1 ? `${gpuName(i)} temperature` : 'Temperature', points: pts(`gpu.${String(i)}.temp`), color: (k + 1) % 8 })));
const powerLines = computed((): ChartLine[] => gpus.value.map((i, k) => ({ name: gpus.value.length > 1 ? `${gpuName(i)} power` : 'Power', points: pts(`gpu.${String(i)}.power`), color: (k + 3) % 8 })));
const netLines = computed((): ChartLine[] => adapters.value.flatMap((a, k) => [
  { name: `${shortAdapter(a)} ↓`, points: pts(`net.${a}.rx`), color: (2 * k) % 8 },
  { name: `${shortAdapter(a)} ↑`, points: pts(`net.${a}.tx`), color: (2 * k + 1) % 8, dashed: true },
]));
const diskLines = computed((): ChartLine[] => [{ name: 'Read', points: pts('disk.read'), color: 4 }, { name: 'Write', points: pts('disk.write'), color: 1 }]);
const heat = computed(() => heatCells(read.value, cores.value, span.value.from, span.value.to, HEAT_COLUMNS));
const processes = computed(() => sortedProcesses(top.value, sort.value));

/** A GPU's name from the latest sample, else its number. */
function gpuName(index: number): string {
  return sample.value?.gpus.find((g) => g.index === index)?.name ?? `GPU ${String(index)}`;
}

/** The tiles: what the machine is doing now. */
const tiles = computed(() => {
  const s = sample.value;
  if (s === undefined) { return []; }
  const net = s.network.reduce((sum, n) => ({ rx: sum.rx + n.rx, tx: sum.tx + n.tx }), { rx: 0, tx: 0 });
  const busy = s.cpu.cores.filter((c) => c > 50).length;
  return [
    { key: 'cpu', label: 'CPU', value: fmt.pct(s.cpu.total), sub: `${String(busy)} of ${String(s.cpu.cores.length)} cores over half busy`, meter: s.cpu.total },
    { key: 'memory', label: 'Memory', value: fmt.bytes(s.memory.used), sub: `of ${fmt.bytes(s.memory.total)} · ${fmt.pct((s.memory.used / Math.max(1, s.memory.total)) * 100)}`, meter: (s.memory.used / Math.max(1, s.memory.total)) * 100 },
    ...s.gpus.map((g) => ({
      key: `gpu${String(g.index)}`, label: s.gpus.length > 1 ? `GPU ${String(g.index)}` : 'GPU', value: fmt.pct(g.use), title: g.name,
      sub: [g.memTotal === null ? `${fmt.bytes(g.memUsed)} in use` : `${fmt.bytes(g.memUsed)} of ${fmt.bytes(g.memTotal)}`, g.temp === null ? '' : fmt.temp(g.temp), g.power === null ? '' : fmt.watts(g.power)].filter((part) => part !== '').join(' · '),
      meter: g.use,
    })),
    ...(s.network.length > 0 ? [{ key: 'net', label: 'Network', value: `↓ ${fmt.rate(net.rx)}`, sub: `↑ ${fmt.rate(net.tx)}` }] : []),
    ...(s.disk === null ? [] : [{ key: 'disk', label: 'Disk', value: fmt.rate(s.disk.read + s.disk.write), sub: `read ${fmt.rate(s.disk.read)} · write ${fmt.rate(s.disk.write)}` }]),
    ...(s.processes === null ? [] : [{ key: 'procs', label: 'Processes', value: fmt.num(s.processes), sub: 'running' }]),
  ];
});

/** Sort the processes by a column; again on the same column turns the order around. */
function sortBy(by: ProcessSort['by']): void {
  sort.value = sort.value.by === by ? { by, down: !sort.value.down } : { by, down: by !== 'name' };
}
const sortState = (by: ProcessSort['by']) => (sort.value.by === by ? (sort.value.down ? 'descending' : 'ascending') : 'none');
const level = (used: number, total: number) => { const p = total > 0 ? (used / total) * 100 : 0; return p > 92 ? 'danger' : p > 80 ? 'warn' : ''; };
</script>

<template>
  <div class="metrics" data-testid="machine-metrics">
    <LoadState :loading="loading" :problem="problem" :ready="list !== undefined" :empty="false" @retry="load">
      <Banner v-if="list && !recording" tone="neutral" icon="info" data-testid="metrics-off">
        {{ machine?.hostname ?? instance }} doesn't record its metrics.
        <template v-if="admin">Turn on <b>metrics → record</b> in <a :href="configHref" data-testid="metrics-config">its config</a> to see its CPU, memory, drives, network, disk and GPU here.</template>
        <template v-else>An admin can turn it on in its config.</template>
        <template v-if="hasData"> What it recorded before is shown below.</template>
      </Banner>
      <Banner v-else-if="!online" tone="warn" icon="alert">{{ instance }} is offline: the charts show what it recorded until it went.</Banner>

      <p v-if="machine" class="machine-line">
        {{ machine.hostname }} · {{ machine.cpuModel || machine.platform }} · {{ machine.cores }} cores · {{ fmt.bytes(machine.memory) }} memory · up {{ fmt.uptime(machine.uptime) }}
      </p>

      <section v-if="tiles.length > 0" class="tiles" aria-label="Now" data-testid="metrics-tiles">
        <div v-for="tile in tiles" :key="tile.key" class="tile" :title="'title' in tile ? tile.title : undefined">
          <span class="tile-label">{{ tile.label }}</span>
          <b class="tile-value">{{ tile.value }}</b>
          <span class="tile-sub">{{ tile.sub }}</span>
          <span v-if="'meter' in tile && tile.meter !== undefined" class="tile-meter" aria-hidden="true"><span :style="{ width: `${Math.min(100, Math.max(0, tile.meter)).toFixed(1)}%` }" /></span>
        </div>
      </section>

      <div class="range-row">
        <div class="ranges" role="group" aria-label="Time range" data-testid="metrics-ranges">
          <button v-for="r in RANGES" :key="r" type="button" class="range" :aria-pressed="r === range" @click="host.query.set({ range: r === '1d' ? undefined : r })">{{ r }}</button>
        </div>
        <span class="over">over the last {{ RANGE_WORDS[range] }}<template v-if="range === '1h' && recording"> · live</template></span>
      </div>

      <Empty v-if="!hasData" icon="chart" title="Nothing recorded yet" :body="recording ? 'The first samples are a few seconds away; the charts fill in as they come.' : 'Once recording is on, the charts fill in here.'" />

      <div v-else class="grid">
        <section class="card" data-testid="card-cpu">
          <header><h3>CPU</h3><span>All cores: average{{ range === '1h' ? '' : ' and busiest moment' }}</span></header>
          <TimeChart :lines="cpuLines" :from="span.from" :to="span.to" unit="percent" :y-max="100" :palette="palette" label="CPU use over time" />
        </section>
        <section v-if="cores.length > 0" class="card" data-testid="card-cores">
          <header><h3>CPU per core</h3><span>The stronger the colour, the busier</span></header>
          <CoreHeatmap :cells="heat" :cores="cores" :columns="HEAT_COLUMNS" :from="span.from" :to="span.to" :palette="palette" />
        </section>
        <section class="card" data-testid="card-memory">
          <header><h3>Memory</h3><span>In use{{ machine ? `, of ${fmt.bytes(machine.memory)}` : '' }}</span></header>
          <TimeChart :lines="memoryLines" :from="span.from" :to="span.to" unit="bytes" :y-max="machine?.memory" :palette="palette" label="Memory in use over time" />
        </section>
        <section v-if="gpus.length > 0" class="card" data-testid="card-gpu">
          <header><h3>GPU</h3><span>{{ gpus.length > 1 ? 'Use of each GPU' : gpuName(gpus[0] ?? 0) }}</span></header>
          <TimeChart :lines="gpuLines" :from="span.from" :to="span.to" unit="percent" :y-max="100" :palette="palette" label="GPU use over time" />
        </section>
        <section v-if="gpuHeat || gpuPower" class="card" data-testid="card-gpu-heat">
          <header><h3>GPU temperature and power</h3></header>
          <TimeChart v-if="gpuHeat" :lines="tempLines" :from="span.from" :to="span.to" unit="celsius" :palette="palette" :height="gpuPower ? 130 : 180" label="GPU temperature over time" />
          <TimeChart v-if="gpuPower" :lines="powerLines" :from="span.from" :to="span.to" unit="watts" :palette="palette" :height="gpuHeat ? 130 : 180" label="GPU power over time" />
        </section>
        <section v-if="adapters.length > 0" class="card" data-testid="card-net">
          <header><h3>Network</h3><span>Down and up, per adapter</span></header>
          <TimeChart :lines="netLines" :from="span.from" :to="span.to" unit="bytes/s" :palette="palette" label="Network traffic over time" />
        </section>
        <section v-if="hasDisk" class="card" data-testid="card-disk">
          <header><h3>Disk</h3><span>Read and write, all disks</span></header>
          <TimeChart :lines="diskLines" :from="span.from" :to="span.to" unit="bytes/s" :palette="palette" label="Disk activity over time" />
        </section>
        <section v-if="(sample?.drives.length ?? 0) > 0" class="card" data-testid="card-drives">
          <header><h3>Drives</h3><span>Space used</span></header>
          <ul class="drives">
            <li v-for="drive in sample?.drives ?? []" :key="drive.name">
              <div class="drive-top"><b>{{ drive.name }}</b><span>{{ fmt.bytes(drive.total - drive.free) }} of {{ fmt.bytes(drive.total) }} · {{ fmt.bytes(drive.free) }} free</span></div>
              <span class="meter" :class="level(drive.total - drive.free, drive.total)" role="meter" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(((drive.total - drive.free) / Math.max(1, drive.total)) * 100)" :aria-label="`${drive.name} used`">
                <span :style="{ width: `${(((drive.total - drive.free) / Math.max(1, drive.total)) * 100).toFixed(1)}%` }" />
              </span>
            </li>
          </ul>
        </section>
        <section v-if="admin && recording" class="card wide" data-testid="card-processes">
          <header><h3>Busiest processes</h3><span>{{ top ? `${fmt.num(top.count)} running · CPU is % of one core` : '' }}</span></header>
          <p v-if="processProblem" class="note">{{ processProblem }}</p>
          <p v-else-if="!top" class="note">Counting them…</p>
          <div v-else class="table-box">
            <table class="procs">
              <thead>
                <tr>
                  <th :aria-sort="sortState('name')"><button type="button" @click="sortBy('name')">Process</button></th>
                  <th class="n" :aria-sort="sortState('pid')"><button type="button" @click="sortBy('pid')">PID</button></th>
                  <th class="n" :aria-sort="sortState('cpu')"><button type="button" data-testid="sort-cpu" @click="sortBy('cpu')">CPU</button></th>
                  <th class="n" :aria-sort="sortState('memory')"><button type="button" data-testid="sort-memory" @click="sortBy('memory')">Memory</button></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in processes" :key="p.pid">
                  <td class="name">{{ p.name }}</td><td class="n dim">{{ p.pid }}</td><td class="n">{{ fmt.pct(p.cpu) }}</td><td class="n">{{ fmt.bytes(p.memory) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <div v-if="hasData" class="foot"><Button variant="ghost" size="sm" icon="refresh" @click="load">Refresh</Button></div>
    </LoadState>
  </div>
</template>

<style scoped>
.metrics { display: grid; gap: var(--space-4); min-width: 0; }
.metrics :deep(a) { color: var(--accent); }
.machine-line { margin: 0; color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--space-2); }
.tile {
  display: grid; gap: 2px; min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--surface);
}
.tile-label { color: var(--text-dim); font-size: var(--text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
.tile-value { font-size: var(--text-xl); font-weight: var(--weight-strong); font-variant-numeric: tabular-nums; }
.tile-sub { color: var(--text-dim); font-size: var(--text-xs); overflow-wrap: anywhere; }
.tile-meter, .meter { display: block; height: 6px; border-radius: var(--radius-full); background: var(--surface-3); overflow: hidden; }
.tile-meter { margin-top: var(--space-1); }
.tile-meter > span, .meter > span { display: block; height: 100%; border-radius: inherit; background: var(--accent); }
.meter.warn > span { background: var(--warn); }
.meter.danger > span { background: var(--danger); }
.range-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.ranges { display: inline-flex; padding: 2px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-2); }
.range {
  min-width: 40px; min-height: var(--control-sm); padding: 0 var(--space-2); border: 0; border-radius: calc(var(--radius-sm) - 2px);
  background: transparent; color: var(--text-dim); font: inherit; font-size: var(--text-sm); cursor: pointer;
}
.range[aria-pressed='true'] { background: var(--surface); color: var(--text); font-weight: var(--weight-medium); box-shadow: var(--shadow-sm); }
.range:focus-visible { outline: none; box-shadow: var(--ring); }
.over { color: var(--text-dim); font-size: var(--text-sm); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: var(--space-3); }
.card { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: var(--space-2); min-width: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.card.wide { grid-column: 1 / -1; }
.card header { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1) var(--space-2); }
.card h3 { margin: 0; font-size: var(--text-md); font-weight: var(--weight-strong); }
.card header span { color: var(--text-dim); font-size: var(--text-xs); }
.drives { display: grid; gap: var(--space-3); margin: 0; padding: 0; list-style: none; }
.drive-top { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-1) var(--space-2); margin-bottom: var(--space-1); font-size: var(--text-sm); }
.drive-top span { color: var(--text-dim); font-size: var(--text-xs); }
.note { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
/* a wide table keeps its columns and scrolls sideways inside its card, never the page */
.table-box { min-width: 0; max-width: 100%; overflow-x: auto; overscroll-behavior-x: contain; }
.procs { width: 100%; min-width: 440px; border-collapse: collapse; font-size: var(--text-sm); font-variant-numeric: tabular-nums; }
.procs th, .procs td { padding: var(--space-1) var(--space-2); border-bottom: 1px solid var(--border); text-align: left; }
.procs th button { padding: 0; border: 0; background: none; color: var(--text-dim); font: inherit; font-size: var(--text-xs); font-weight: var(--weight-medium); cursor: pointer; }
.procs th[aria-sort='ascending'] button::after { content: ' ↑'; }
.procs th[aria-sort='descending'] button::after { content: ' ↓'; }
.procs th[aria-sort='ascending'] button, .procs th[aria-sort='descending'] button { color: var(--text); }
.procs .n { text-align: right; }
.procs .dim { color: var(--text-dim); }
.procs .name { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.foot { display: flex; justify-content: center; }
</style>
