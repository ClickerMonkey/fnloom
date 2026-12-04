/**
 * The Machines page's metrics logic, kept out of the components so it is tested on its own: what the metrics fns
 * answer (read back at the boundary with zod, as JSON comes from the hub), the ranges, points for a chart, the live
 * seconds after the last stored point, the per-core heatmap's cells, the series a machine has, the top processes
 * sorted, and numbers in words.
 */
import { z } from 'zod';
import { lastSpan } from '../../shared/metrics.ts';

/** A time as JSON gives it (ISO text), as ms. */
const Time = z.string().transform((text, ctx) => {
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) { ctx.addIssue({ code: 'custom', message: `"${text}" is not a time` }); return z.NEVER; }
  return ms;
});
const Unit = z.enum(['percent', 'bytes', 'bytes/s', 'celsius', 'watts', 'count']);

export const MachineJson = z.object({ hostname: z.string(), platform: z.string(), cpuModel: z.string(), cores: z.number(), memory: z.number(), uptime: z.number() });
export type MachineJson = z.infer<typeof MachineJson>;

/** `fs/metrics_list`'s answer. */
export const MetricsListJson = z.object({
  recording: z.boolean(),
  machine: MachineJson,
  syncEvery: z.number(),
  metrics: z.array(z.object({ name: z.string(), label: z.string(), unit: Unit, from: Time.nullable(), to: Time.nullable() })),
});
export type MetricsListJson = z.infer<typeof MetricsListJson>;

/** One metric's points as `fs/metrics_read` gives them. */
export const PointsJson = z.object({ unit: Unit, start: Time, avg: z.array(z.number().nullable()), max: z.array(z.number().nullable()) });
export type PointsJson = z.infer<typeof PointsJson>;

/** `fs/metrics_read`'s answer. */
export const MetricsReadJson = z.object({ step: z.number(), from: Time, to: Time, series: z.record(z.string(), PointsJson), missing: z.array(z.string()).optional() });
export type MetricsReadJson = z.infer<typeof MetricsReadJson>;

const GpuJson = z.object({ index: z.number(), name: z.string(), source: z.enum(['nvidia', 'windows', 'apple']), use: z.number(), memUsed: z.number(), memTotal: z.number().nullable(), temp: z.number().nullable(), power: z.number().nullable() });
export const SampleJson = z.object({
  at: Time,
  cpu: z.object({ total: z.number(), cores: z.array(z.number()) }),
  memory: z.object({ used: z.number(), total: z.number() }),
  drives: z.array(z.object({ name: z.string(), total: z.number(), free: z.number() })),
  network: z.array(z.object({ adapter: z.string(), rx: z.number(), tx: z.number() })),
  disk: z.object({ read: z.number(), write: z.number() }).nullable(),
  gpus: z.array(GpuJson),
  processes: z.number().nullable(),
});
export type SampleJson = z.infer<typeof SampleJson>;

/** `fs/machine_now`'s answer. */
export const MachineNowJson = z.object({ recording: z.boolean(), machine: MachineJson, sample: SampleJson.nullable(), recent: z.array(SampleJson) });
export type MachineNowJson = z.infer<typeof MachineNowJson>;

const ProcessJson = z.object({ pid: z.number(), name: z.string(), cpu: z.number(), memory: z.number() });
export type ProcessJson = z.infer<typeof ProcessJson>;
/** `fs/processes`' answer. */
export const TopProcessesJson = z.object({ at: Time, count: z.number(), byCpu: z.array(ProcessJson), byMemory: z.array(ProcessJson) });
export type TopProcessesJson = z.infer<typeof TopProcessesJson>;

/** The fns the page reads, quietly, on the machine picked. */
export const METRIC_FNS = { list: 'fs/metrics_list', read: 'fs/metrics_read', now: 'fs/machine_now', processes: 'fs/processes' } as const;

/** The ranges the page offers, as `last` timeframes. */
export const RANGES = ['1h', '6h', '1d', '7d', '30d', '1y'] as const;
export type RangeName = (typeof RANGES)[number];
/** A range in words, for "over the last …". */
export const RANGE_WORDS: Readonly<Record<RangeName, string>> = { '1h': 'hour', '6h': '6 hours', '1d': 'day', '7d': 'week', '30d': '30 days', '1y': 'year' };

/** The range in the URL, or a day. */
export function rangeOf(value: string | undefined): RangeName {
  return RANGES.find((range) => range === value) ?? '1d';
}

/** A range's length in ms. */
export function rangeMs(range: RangeName): number {
  return lastSpan(range);
}

/** The metrics the page reads for its charts (the tiles read `fs/machine_now`). */
export const CHART_METRICS = ['cpu', 'cpu.*', 'memory', 'net.*', 'disk.*', 'gpu.*', 'drive.*'];

/** A chart point: its time (ms) and value, or null for a gap. */
export type Point = readonly [number, number | null];

/** A metric's points from a read, its averages or its maximums. */
export function pointsOf(read: MetricsReadJson | undefined, name: string, key: 'avg' | 'max' = 'avg'): Point[] {
  const series = read?.series[name];
  if (series === undefined) { return []; }
  const step = (read?.step ?? 1) * 1000;
  return series[key].map((value, i): Point => [series.start + i * step, value]);
}

/** A sample's value for a metric name, as `metricValues` names them on the server. */
export function sampleValue(sample: SampleJson, name: string): number | undefined {
  if (name === 'cpu') { return sample.cpu.total; }
  if (name === 'memory') { return sample.memory.used; }
  if (name === 'disk.read') { return sample.disk?.read; }
  if (name === 'disk.write') { return sample.disk?.write; }
  const core = /^cpu\.(\d+)$/.exec(name);
  if (core !== null) { return sample.cpu.cores[Number(core[1])]; }
  const net = /^net\.(.+)\.(rx|tx)$/.exec(name);
  if (net !== null) { const adapter = sample.network.find((n) => n.adapter === net[1]); return adapter === undefined ? undefined : net[2] === 'rx' ? adapter.rx : adapter.tx; }
  const gpu = /^gpu\.(\d+)\.(use|memory|temp|power)$/.exec(name);
  if (gpu !== null) {
    const g = sample.gpus.find((one) => one.index === Number(gpu[1]));
    if (g === undefined) { return undefined; }
    const value = gpu[2] === 'use' ? g.use : gpu[2] === 'memory' ? g.memUsed : gpu[2] === 'temp' ? g.temp : g.power;
    return value ?? undefined;
  }
  return undefined;
}

/** A metric's stored points with the live samples after the last stored point added (the last hour, a second each). */
export function withLive(points: readonly Point[], live: readonly SampleJson[], name: string): Point[] {
  const last = points.filter((p) => p[1] !== null).at(-1)?.[0] ?? -Infinity;
  const extra = live.flatMap((sample): Point[] => {
    const value = sampleValue(sample, name);
    return sample.at > last && value !== undefined ? [[sample.at, value]] : [];
  });
  return extra.length === 0 ? [...points] : [...points.filter((p) => p[0] <= last), ...extra];
}

/** The live samples kept for a chart: those within the last `span` ms of `now`, oldest first, each once. */
export function keepLive(kept: readonly SampleJson[], incoming: readonly SampleJson[], now: number, span: number): SampleJson[] {
  const byTime = new Map<number, SampleJson>();
  for (const sample of [...kept, ...incoming]) { if (sample.at >= now - span) { byTime.set(sample.at, sample); } }
  return [...byTime.values()].sort((a, b) => a.at - b.at);
}

/** The cores in a read (`cpu.0`, `cpu.1`, …), in order. */
export function coresOf(names: readonly string[]): number[] {
  return names.flatMap((name) => { const m = /^cpu\.(\d+)$/.exec(name); return m === null ? [] : [Number(m[1])]; }).sort((a, b) => a - b);
}

/** The adapters in a read that carried anything in it. */
export function adaptersOf(read: MetricsReadJson | undefined): string[] {
  const names = Object.keys(read?.series ?? {});
  const adapters = new Set(names.flatMap((name) => { const m = /^net\.(.+)\.(rx|tx)$/.exec(name); return m?.[1] === undefined ? [] : [m[1]]; }));
  return [...adapters].filter((a) => [...pointsOf(read, `net.${a}.rx`), ...pointsOf(read, `net.${a}.tx`)].some((p) => (p[1] ?? 0) > 0)).sort();
}

/** The GPUs in a read, by index. */
export function gpusOf(read: MetricsReadJson | undefined): number[] {
  const out = new Set(Object.keys(read?.series ?? {}).flatMap((name) => { const m = /^gpu\.(\d+)\.use$/.exec(name); return m === null ? [] : [Number(m[1])]; }));
  return [...out].sort((a, b) => a - b);
}

/** One heatmap cell: its column, its row (a core) and the core's average use there, or null when nothing was recorded. */
export type HeatCell = readonly [number, number, number | null];

/** The per-core heatmap: `columns` buckets from `from` to `to`, each core's average use in each. */
export function heatCells(read: MetricsReadJson | undefined, cores: readonly number[], from: number, to: number, columns: number): HeatCell[] {
  const width = Math.max(1, (to - from) / columns);
  return cores.flatMap((core, row) => {
    const sums = Array.from({ length: columns }, () => ({ sum: 0, n: 0 }));
    for (const [t, value] of pointsOf(read, `cpu.${String(core)}`)) {
      const col = Math.floor((t - from) / width);
      const bucket = sums[col];
      if (value === null || bucket === undefined) { continue; }
      bucket.sum += value;
      bucket.n += 1;
    }
    return sums.map(({ sum, n }, col): HeatCell => [col, row, n > 0 ? sum / n : null]);
  });
}

/** How the top processes are sorted. */
export type ProcessSort = { readonly by: 'name' | 'pid' | 'cpu' | 'memory'; readonly down: boolean };

/** The top processes to show: the CPU list or the memory list (by what it is sorted on), sorted. */
export function sortedProcesses(top: TopProcessesJson | undefined, sort: ProcessSort): ProcessJson[] {
  if (top === undefined) { return []; }
  const base = sort.by === 'memory' ? top.byMemory : top.byCpu;
  const sign = sort.down ? -1 : 1;
  return [...base].sort((a, b) => {
    const order = sort.by === 'name' ? a.name.localeCompare(b.name) : a[sort.by] - b[sort.by];
    return order * sign || a.pid - b.pid;
  });
}

/** Numbers in words. */
export const fmt = {
  num: (n: number | null | undefined): string => {
    if (n === null || n === undefined || !Number.isFinite(n)) { return '–'; }
    const a = Math.abs(n);
    if (a >= 1e9) { return `${(n / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`; }
    if (a >= 1e6) { return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`; }
    if (a >= 1e4) { return `${(n / 1e3).toFixed(0)}K`; }
    return a >= 100 || Number.isInteger(n) ? Math.round(n).toLocaleString('en') : n.toFixed(1);
  },
  bytes: (n: number | null | undefined): string => {
    if (n === null || n === undefined || !Number.isFinite(n)) { return '–'; }
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let value = n;
    let i = 0;
    while (Math.abs(value) >= 1024 && i < units.length - 1) { value /= 1024; i++; }
    return `${i > 0 && Math.abs(value) < 10 ? value.toFixed(1) : String(Math.round(value))} ${units[i] ?? 'B'}`;
  },
  rate: (n: number | null | undefined): string => `${fmt.bytes(n)}/s`,
  pct: (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? '–' : `${n < 10 && n > 0 ? n.toFixed(1) : String(Math.round(n))}%`),
  temp: (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? '–' : `${String(Math.round(n))} °C`),
  watts: (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? '–' : `${n < 10 ? n.toFixed(1) : String(Math.round(n))} W`),
  /** A span of seconds: `3d 4h`, `5h 12m`, `42s`. */
  uptime: (seconds: number): string => {
    const s = Math.max(0, Math.floor(seconds));
    if (s < 60) { return `${String(s)}s`; }
    if (s < 3600) { return `${String(Math.floor(s / 60))}m`; }
    if (s < 86400) { return `${String(Math.floor(s / 3600))}h ${String(Math.floor((s % 3600) / 60))}m`; }
    return `${String(Math.floor(s / 86400))}d ${String(Math.floor((s % 86400) / 3600))}h`;
  },
};

/** The formatter for a unit. */
export function unitFormat(unit: z.infer<typeof Unit>): (n: number | null | undefined) => string {
  switch (unit) {
    case 'percent': return fmt.pct;
    case 'bytes': return fmt.bytes;
    case 'bytes/s': return fmt.rate;
    case 'celsius': return fmt.temp;
    case 'watts': return fmt.watts;
    case 'count': return fmt.num;
  }
}

/** A time on an axis or in a tooltip: only as much as the range needs. */
export function timeLabel(t: number, span: number, full = false): string {
  const d = new Date(t);
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (span <= 2 * 86_400_000) { return full && span <= 3_600_000 ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : hm; }
  const day = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  if (span <= 40 * 86_400_000) { return full ? `${day} ${hm}` : day; }
  return d.toLocaleDateString([], full ? { year: 'numeric', month: 'short', day: 'numeric' } : { month: 'short', year: '2-digit' });
}

/** A short name for an adapter (Windows names are long: "Intel(R) Wi-Fi 6E AX211 160MHz"). */
export function shortAdapter(name: string): string {
  const plain = name.replace(/\(R\)|\(TM\)/gi, '').replace(/\s+/g, ' ').trim();
  return plain.length > 28 ? `${plain.slice(0, 27)}…` : plain;
}

/** A problem in words: the error's message, else the fallback. */
export function problemText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback;
}
