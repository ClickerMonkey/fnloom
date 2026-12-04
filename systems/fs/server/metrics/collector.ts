/**
 * The machine collector, ported from hitl's sampler: what this machine is doing, from what Node and the OS's own
 * commands can tell without installing anything.
 *
 * - **CPU** per core and in total, from `os.cpus()` times between two samples; **memory** from `os.totalmem/freemem`.
 * - **Free space** per drive, with `statfs`, once a minute.
 * - **Network** per adapter and **disk** read and write: Windows from one long-running `typeperf` (started again every
 *   30 minutes, so adapters that come and go are seen); Linux from `/proc`; macOS's network from `netstat -ibn`.
 * - **GPU**: NVIDIA through a long-running `nvidia-smi -l 1` everywhere; on Windows without NVIDIA, AMD and Intel
 *   through the GPU Engine and GPU Adapter Memory counters (`Get-Counter` in the persistent PowerShell); Apple Silicon
 *   through `ioreg -r -c IOAccelerator` (no sudo).
 * - **Processes**, the 15 busiest by CPU and by memory, every 5 seconds: Windows from one persistent PowerShell, Linux
 *   from `/proc`, macOS from `ps`.
 *
 * It samples every 5 seconds, and every second while a page watches (`watch`). Each sample goes to `onSample` with its
 * values by metric name (`metricValues`); the latest few minutes are kept for live views (`recent`).
 */
import { TOP_PROCESSES, type DriveSampleValue, type GpuSampleValue, type MachineInfoValue, type MachineSampleValue, type NetSampleValue, type ProcessSampleValue, type TopProcessesValue } from '../../shared/metrics.ts';
import type { Asker, CoreTimes, MachineOs, Running } from './os.ts';
import {
  NVIDIA_QUERY, ioregGpus, linuxDiskstats, linuxNetDev, linuxProcStat, macNetstat, nvidiaLine, psProcesses, rates, typeperfColumns, typeperfRow,
  windowsGpuCounters, windowsProcesses, type GpuReading, type NetCounters, type ProcessTimes, type TypeperfColumn,
} from './parsers.ts';

/** How often the collector samples: normally, and while a page watches. */
export const SAMPLE_EVERY = 5_000;
export const SAMPLE_FAST = 1_000;
/** How long one watch keeps the fast pace. */
export const WATCH_FOR = 15_000;
/** How long the latest samples are kept for live views. */
export const RECENT_FOR = 5 * 60_000;
/** How often drives and processes are read, and typeperf is started again. */
const DRIVES_EVERY = 60_000;
const PROCESSES_EVERY = 4_900;
const TYPEPERF_AGAIN = 30 * 60_000;
/** How long to wait for nvidia-smi before reading Windows' own GPU counters instead. */
const NVIDIA_GRACE = 10_000;
/** How long the persistent PowerShell may take to answer. */
const POWERSHELL_TIMEOUT = 8_000;
/** Drives smaller than this (a card reader, a boot partition) are left out. */
const DRIVE_MIN = 1e9;

/** A timer that was set: `cancel` stops it. */
export interface Timer {
  cancel(): void;
}

/** The timers the collector uses; tests drive their own. */
export interface Timers {
  set(run: () => void, ms: number): Timer;
}

/** The real timers, which never keep the process alive on their own. */
export const NODE_TIMERS: Timers = {
  set: (run, ms) => { const timer = setTimeout(run, ms); timer.unref(); return { cancel: () => { clearTimeout(timer); } }; },
};

/** What the collector is built from. */
export interface CollectorOptions {
  readonly os: MachineOs;
  readonly now: () => number;
  readonly timers?: Timers;
  /** Every sample, with its values by metric name. */
  readonly onSample?: (sample: MachineSampleValue, values: ReadonlyMap<string, number>) => void;
}

/** The PowerShell that answers `procs` with the process list and `gpu` with the GPU counters, each ending in `<<end>>`. */
export const POWERSHELL_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  'while ($true) {',
  '  $l = [Console]::In.ReadLine(); if ($l -eq $null) { break }',
  '  $sb = New-Object System.Text.StringBuilder',
  "  if ($l -eq 'procs') {",
  '    foreach ($p in [System.Diagnostics.Process]::GetProcesses()) {',
  '      $c = 0; try { $c = $p.TotalProcessorTime.TotalMilliseconds } catch {}',
  '      [void]$sb.Append($p.Id).Append("`t").Append($p.ProcessName).Append("`t").Append([int64]$c).Append("`t").Append($p.WorkingSet64).Append("`n")',
  '    }',
  "  } elseif ($l -eq 'gpu') {",
  "    $s = (Get-Counter -Counter '\\GPU Engine(*)\\Utilization Percentage','\\GPU Adapter Memory(*)\\Dedicated Usage','\\GPU Adapter Memory(*)\\Shared Usage' -ErrorAction SilentlyContinue).CounterSamples",
  '    foreach ($x in $s) { [void]$sb.Append($x.Path).Append("`t").Append($x.CookedValue).Append("`n") }',
  "  } elseif ($l -eq 'gpunames') {",
  '    foreach ($v in (Get-CimInstance Win32_VideoController)) { [void]$sb.Append($v.Name).Append("`n") }',
  '  }',
  '  [Console]::Out.Write($sb.ToString()); [Console]::Out.WriteLine("<<end>>"); [Console]::Out.Flush()',
  '}',
].join('\n');

/** The line the PowerShell prints after each answer. */
const END = '<<end>>';

/** The typeperf counters: bytes per adapter, and the disks' read and write. */
export const TYPEPERF_COUNTERS = ['\\Network Interface(*)\\Bytes Received/sec', '\\Network Interface(*)\\Bytes Sent/sec', '\\PhysicalDisk(_Total)\\Disk Read Bytes/sec', '\\PhysicalDisk(_Total)\\Disk Write Bytes/sec'];

/** A sample's values by metric name (`cpu`, `cpu.3`, `memory`, `drive.C:.free`, `net.Wi-Fi.rx`, `gpu.0.use`, …). */
export function metricValues(sample: MachineSampleValue): Map<string, number> {
  const out = new Map<string, number>([['cpu', sample.cpu.total], ['memory', sample.memory.used]]);
  sample.cpu.cores.forEach((value, i) => out.set(`cpu.${String(i)}`, value));
  for (const drive of sample.drives) { out.set(`drive.${drive.name}.free`, drive.free); }
  for (const net of sample.network) { out.set(`net.${net.adapter}.rx`, net.rx); out.set(`net.${net.adapter}.tx`, net.tx); }
  if (sample.disk !== null) { out.set('disk.read', sample.disk.read); out.set('disk.write', sample.disk.write); }
  for (const gpu of sample.gpus) {
    const at = `gpu.${String(gpu.index)}`;
    out.set(`${at}.use`, gpu.use);
    out.set(`${at}.memory`, gpu.memUsed);
    if (gpu.temp !== null) { out.set(`${at}.temp`, gpu.temp); }
    if (gpu.power !== null) { out.set(`${at}.power`, gpu.power); }
  }
  if (sample.processes !== null) { out.set('processes', sample.processes); }
  return out;
}

/** The share of each core's time that wasn't idle between two readings, in %. */
export function coreUse(before: readonly CoreTimes[], after: readonly CoreTimes[]): number[] {
  return after.map((now, i) => {
    const was = before[i] ?? now;
    const busy = now.user - was.user + (now.nice - was.nice) + (now.sys - was.sys) + (now.irq - was.irq);
    const all = busy + (now.idle - was.idle);
    return all > 0 ? Math.max(0, Math.min(100, (busy / all) * 100)) : 0;
  });
}

/** Each process's CPU (% of one core) between two lists `ms` apart, by its CPU time; 0 for a process new since. */
export function processUse(before: ReadonlyMap<number, number>, list: readonly ProcessTimes[], ms: number): ProcessSampleValue[] {
  return list.map((p) => {
    const was = before.get(p.pid);
    return { pid: p.pid, name: p.name.replace(/\.exe$/i, ''), cpu: ms > 0 && was !== undefined ? Math.max(0, ((p.cpuMs - was) / ms) * 100) : 0, memory: p.memory };
  });
}

/** The drives worth showing, given their roots: big enough, and each disk once (macOS mounts its data volume twice). */
export function keptDrives(found: readonly DriveSampleValue[]): DriveSampleValue[] {
  const seen = new Set<string>();
  return found.filter((drive) => {
    if (drive.total < DRIVE_MIN) { return false; }
    const key = `${String(drive.total)}:${String(Math.round(drive.free / 1e8))}`;
    if (seen.has(key)) { return false; }
    seen.add(key);
    return true;
  });
}

/** The collector. */
export class MachineCollector {
  readonly #os: MachineOs;
  readonly #now: () => number;
  readonly #timers: Timers;
  readonly #onSample: CollectorOptions['onSample'];
  #timer: Timer | undefined;
  #running = false;
  #watchedUntil = 0;
  #prevCpu: CoreTimes[] = [];
  #recent: MachineSampleValue[] = [];
  #kids: Running[] = [];
  #again: Timer | undefined;
  #ps: Asker | undefined;
  #gpuNames: string[] | undefined;
  // what the long-running sources last said
  #net: NetSampleValue[] = [];
  #disk: MachineSampleValue['disk'] = null;
  #nvidia = new Map<string, GpuReading>();
  #otherGpus: GpuReading[] = [];
  #drives: DriveSampleValue[] = [];
  #processes: TopProcessesValue | undefined;
  #procTimes = new Map<number, number>();
  #procAt = 0;
  #startedAt = 0;
  #lastDrives = -Infinity;
  #lastProcs = -Infinity;
  #busy = { procs: false, gpu: false, drives: false };
  #counters: { at: number; net: NetCounters; disk: { read: number; write: number } | undefined } | undefined;

  constructor(options: CollectorOptions) {
    this.#os = options.os;
    this.#now = options.now;
    this.#timers = options.timers ?? NODE_TIMERS;
    this.#onSample = options.onSample;
  }

  /** Whether it is sampling. */
  get running(): boolean {
    return this.#running;
  }

  /** The machine: its name, system, processor, memory and uptime. */
  info(): MachineInfoValue {
    return { hostname: this.#os.hostname(), platform: this.#os.platform, cpuModel: this.#os.cpuModel(), cores: this.#os.cpus().length, memory: this.#os.memory().total, uptime: this.#os.uptime() };
  }

  /** Start sampling (again does nothing). */
  start(): void {
    if (this.#running) { return; }
    this.#running = true;
    this.#startedAt = this.#now();
    this.#prevCpu = this.#os.cpus();
    if (this.#os.platform === 'win32') { this.#startTypeperf(); }
    this.#startNvidia();
    this.#schedule();
  }

  /** Stop sampling and every helper it started. */
  stop(): void {
    this.#running = false;
    this.#timer?.cancel();
    this.#again?.cancel();
    for (const kid of this.#kids) { kid.stop(); }
    this.#kids = [];
    this.#ps?.stop();
    this.#ps = undefined;
  }

  /** A page watches: sample every second for the next `WATCH_FOR` ms. */
  watch(): void {
    const fast = this.#watchedUntil > this.#now();
    this.#watchedUntil = this.#now() + WATCH_FOR;
    if (!fast && this.#running) {
      this.#timer?.cancel();
      this.#schedule();
    }
  }

  /** The latest sample, if any. */
  latest(): MachineSampleValue | undefined {
    return this.#recent.at(-1);
  }

  /** The samples kept after `since` (ms), oldest first. */
  recent(since: number): MachineSampleValue[] {
    return this.#recent.filter((sample) => sample.at.getTime() > since);
  }

  /** The busiest processes, once they were first read. */
  processes(): TopProcessesValue | undefined {
    return this.#processes;
  }

  #schedule(): void {
    const every = this.#watchedUntil > this.#now() ? SAMPLE_FAST : SAMPLE_EVERY;
    // on the beat, so samples from each source line up
    this.#timer = this.#timers.set(() => {
      void this.sample().catch(() => undefined).finally(() => { if (this.#running) { this.#schedule(); } });
    }, every - (this.#now() % every));
  }

  /** Take one sample now (the timer calls it; tests call it themselves). */
  async sample(): Promise<MachineSampleValue> {
    const t = this.#now();
    const nowCpu = this.#os.cpus();
    const cores = coreUse(this.#prevCpu, nowCpu);
    this.#prevCpu = nowCpu;
    const total = cores.length > 0 ? cores.reduce((a, b) => a + b, 0) / cores.length : 0;
    const memory = this.#os.memory();
    if (this.#os.platform === 'linux') { this.#linuxIo(t); } else if (this.#os.platform === 'darwin') { await this.#macNet(t); }
    if (t - this.#lastDrives >= DRIVES_EVERY && !this.#busy.drives) {
      this.#lastDrives = t;
      await this.#readDrives();
    }
    if (t - this.#lastProcs >= PROCESSES_EVERY && !this.#busy.procs) {
      this.#lastProcs = t;
      this.#busy.procs = true;
      void this.#readProcesses(t).catch(() => undefined).finally(() => { this.#busy.procs = false; });
    }
    if (!this.#busy.gpu && this.#nvidia.size === 0) {
      this.#busy.gpu = true;
      void this.#readOtherGpus(t).catch(() => undefined).finally(() => { this.#busy.gpu = false; });
    }
    const sample: MachineSampleValue = {
      at: new Date(t),
      cpu: { total, cores },
      memory: { used: Math.max(0, memory.total - memory.free), total: memory.total },
      drives: this.#drives,
      network: this.#net,
      disk: this.#disk,
      gpus: this.#gpus(),
      processes: this.#processes?.count ?? null,
    };
    this.#recent.push(sample);
    while (this.#recent.length > 0 && (this.#recent[0]?.at.getTime() ?? t) < t - RECENT_FOR) { this.#recent.shift(); }
    this.#onSample?.(sample, metricValues(sample));
    return sample;
  }

  /** Every GPU, numbered: NVIDIA's by their own index, then the others. */
  #gpus(): GpuSampleValue[] {
    const nvidia = [...this.#nvidia.values()].sort((a, b) => Number(a.key) - Number(b.key));
    const source: GpuSampleValue['source'] = this.#os.platform === 'darwin' ? 'apple' : 'windows';
    return [
      ...nvidia.map((gpu, i): GpuSampleValue => ({ index: i, name: gpu.name, source: 'nvidia', use: gpu.use, memUsed: gpu.memUsed, memTotal: gpu.memTotal, temp: gpu.temp, power: gpu.power })),
      ...this.#otherGpus.map((gpu, i): GpuSampleValue => ({ index: nvidia.length + i, name: gpu.name, source, use: gpu.use, memUsed: gpu.memUsed, memTotal: gpu.memTotal, temp: gpu.temp, power: gpu.power })),
    ];
  }

  // ── Windows: typeperf prints every counter once a second, as CSV ──
  #startTypeperf(): void {
    let columns: TypeperfColumn[] | undefined;
    const kid = this.#os.stream('typeperf', [...TYPEPERF_COUNTERS, '-si', '1'], (line) => {
      if (columns === undefined) { columns = typeperfColumns(line); return; }
      const row = typeperfRow(line, columns);
      if (row !== undefined) { this.#takeIo(row.net, row.disk); }
    }, () => undefined);
    if (kid === undefined) { return; }
    this.#kids.push(kid);
    // adapters come and go (a VPN, a phone tether): start it again now and then to see new ones
    this.#again = this.#timers.set(() => {
      kid.stop();
      this.#kids = this.#kids.filter((k) => k !== kid);
      if (this.#running) { this.#startTypeperf(); }
    }, TYPEPERF_AGAIN);
  }

  /** Network and disk rates as a source read them; adapters that never carried anything are left out. */
  #takeIo(net: ReadonlyMap<string, { rx: number; tx: number }>, disk: { read: number; write: number } | undefined): void {
    const shown = new Set(this.#net.map((n) => n.adapter));
    this.#net = [...net.entries()].filter(([adapter, v]) => v.rx + v.tx > 0 || shown.has(adapter)).map(([adapter, v]) => ({ adapter, rx: v.rx, tx: v.tx }));
    if (disk !== undefined) { this.#disk = disk; }
  }

  // ── Linux and macOS: byte counters, as rates between samples ──
  #linuxIo(t: number): void {
    const dev = this.#os.readText('/proc/net/dev');
    const stats = this.#os.readText('/proc/diskstats');
    if (dev === undefined) { return; }
    this.#counted(t, linuxNetDev(dev), stats === undefined ? undefined : linuxDiskstats(stats));
  }

  async #macNet(t: number): Promise<void> {
    const out = await this.#os.run('netstat', ['-ibn'], 4_000);
    if (out !== '') { this.#counted(t, macNetstat(out), undefined); }
  }

  #counted(t: number, net: NetCounters, disk: { read: number; write: number } | undefined): void {
    const before = this.#counters;
    this.#counters = { at: t, net, disk };
    if (before === undefined) { return; }
    const seconds = (t - before.at) / 1000;
    const diskRate = disk !== undefined && before.disk !== undefined && seconds > 0
      ? { read: Math.max(0, (disk.read - before.disk.read) / seconds), write: Math.max(0, (disk.write - before.disk.write) / seconds) }
      : undefined;
    this.#takeIo(rates(before.net, net, seconds), diskRate);
  }

  // ── nvidia-smi, once a second ──
  #startNvidia(): void {
    const kid = this.#os.stream('nvidia-smi', [`--query-gpu=${NVIDIA_QUERY}`, '--format=csv,noheader,nounits', '-l', '1'], (line) => {
      const gpu = nvidiaLine(line);
      if (gpu !== undefined) { this.#nvidia.set(gpu.key, gpu); this.#otherGpus = []; }
    }, () => undefined);
    if (kid !== undefined) { this.#kids.push(kid); }
  }

  /** AMD and Intel on Windows, Apple Silicon on macOS: only while nvidia-smi says nothing. */
  async #readOtherGpus(t: number): Promise<void> {
    if (this.#os.platform === 'darwin') {
      const out = await this.#os.run('ioreg', ['-r', '-c', 'IOAccelerator', '-d', '1'], 4_000);
      this.#otherGpus = out === '' ? [] : ioregGpus(out);
      return;
    }
    if (this.#os.platform !== 'win32' || t - this.#startedAt < NVIDIA_GRACE) { return; }
    const ps = this.#powershell();
    if (ps === undefined) { return; }
    this.#gpuNames ??= (await ps.ask('gpunames', END, POWERSHELL_TIMEOUT)).map((name) => name.trim()).filter((name) => name !== '');
    const lines = await ps.ask('gpu', END, POWERSHELL_TIMEOUT);
    if (this.#nvidia.size === 0) { this.#otherGpus = windowsGpuCounters(lines, this.#gpuNames); }
  }

  #powershell(): Asker | undefined {
    this.#ps ??= this.#os.powershell(POWERSHELL_SCRIPT);
    return this.#ps;
  }

  // ── drives, once a minute ──
  async #readDrives(): Promise<void> {
    this.#busy.drives = true;
    try {
      const roots = this.#driveRoots();
      const found: DriveSampleValue[] = [];
      for (const root of roots) {
        const space = await this.#os.space(root);
        if (space !== undefined) { found.push({ name: this.#os.platform === 'win32' ? root.slice(0, 2) : root, total: space.total, free: space.free }); }
      }
      this.#drives = keptDrives(found);
    } finally {
      this.#busy.drives = false;
    }
  }

  #driveRoots(): string[] {
    if (this.#os.platform === 'win32') { return Array.from({ length: 24 }, (_, i) => `${String.fromCharCode(67 + i)}:\\`); }
    if (this.#os.platform === 'linux') {
      const mounts = (this.#os.readText('/proc/mounts') ?? '').split('\n').flatMap((line) => {
        const [, at, type] = line.split(' ');
        return at !== undefined && at !== '/' && /^(ext[234]|xfs|btrfs|zfs|ntfs3?|vfat|exfat|fuseblk|f2fs)$/.test(type ?? '') && /^\/(home|mnt|media|data|srv)/.test(at) ? [at.replace(/\\040/g, ' ')] : [];
      });
      return ['/', ...mounts];
    }
    return ['/', ...this.#os.list('/Volumes').map((name) => `/Volumes/${name}`)];
  }

  // ── processes, every 5 seconds ──
  async #readProcesses(t: number): Promise<void> {
    let list: ProcessTimes[];
    if (this.#os.platform === 'win32') {
      const ps = this.#powershell();
      list = ps === undefined ? [] : windowsProcesses(await ps.ask('procs', END, POWERSHELL_TIMEOUT));
    } else if (this.#os.platform === 'linux') {
      list = this.#os.list('/proc').filter((name) => /^\d+$/.test(name)).flatMap((id) => {
        const stat = this.#os.readText(`/proc/${id}/stat`);
        const read = stat === undefined ? undefined : linuxProcStat(Number(id), stat);
        return read === undefined ? [] : [read];
      });
    } else {
      list = psProcesses(await this.#os.run('ps', ['-axo', 'pid=,time=,rss=,comm='], 4_000));
    }
    if (list.length === 0) { return; }
    const procs = processUse(this.#procTimes, list, this.#procAt === 0 ? 0 : t - this.#procAt);
    this.#procTimes = new Map(list.map((p) => [p.pid, p.cpuMs]));
    this.#procAt = t;
    this.#processes = {
      at: new Date(t),
      count: procs.length,
      byCpu: [...procs].sort((a, b) => b.cpu - a.cpu).slice(0, TOP_PROCESSES),
      byMemory: [...procs].sort((a, b) => b.memory - a.memory).slice(0, TOP_PROCESSES),
    };
  }
}
