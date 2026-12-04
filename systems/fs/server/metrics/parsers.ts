/**
 * Readers of what each operating system prints about itself, one pure function per command output, so each is tested
 * from a sample of that output (`collector.test.ts`):
 *
 * - Windows: `typeperf` CSV (network per adapter, disk read and write), the persistent PowerShell's process list, and
 *   its `Get-Counter` lines for the GPU Engine and GPU Adapter Memory counters (AMD and Intel GPUs).
 * - Linux: `/proc/net/dev`, `/proc/diskstats` and `/proc/<pid>/stat`.
 * - macOS: `netstat -ibn`, `ps -axo pid=,time=,rss=,comm=` and `ioreg -r -c IOAccelerator` (Apple Silicon GPUs).
 * - Everywhere: `nvidia-smi --query-gpu=… --format=csv,noheader,nounits`.
 */
import { basename } from 'node:path';

/** One process as an OS lists it: its id, name, CPU time used so far (ms) and memory (bytes). */
export interface ProcessTimes {
  readonly pid: number;
  readonly name: string;
  readonly cpuMs: number;
  readonly memory: number;
}

/** Byte counters since boot, per adapter (Linux, macOS), turned into rates between two samples. */
export type NetCounters = ReadonlyMap<string, { readonly rx: number; readonly tx: number }>;

/** One GPU as a source reads it, before it is numbered among the others. */
export interface GpuReading {
  /** The source's own key for it (an index, a LUID). */
  readonly key: string;
  readonly name: string;
  readonly use: number;
  readonly memUsed: number;
  readonly memTotal: number | null;
  readonly temp: number | null;
  readonly power: number | null;
}

/** One CSV line, with quotes. */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') { quoted = false; } else { cell += ch; }
    } else if (ch === '"') { quoted = true; } else if (ch === ',') { out.push(cell); cell = ''; } else { cell += ch; }
  }
  out.push(cell);
  return out;
}

/** An adapter's name as typeperf writes it (`( )` as `[ ]`, `#` for `/`) made readable again. */
export function adapterName(raw: string): string {
  return raw.replace(/\[/g, '(').replace(/\]/g, ')').replace(/_/g, ' ').trim();
}

/** What a typeperf column is: an adapter's received or sent bytes, or the disks' read or written bytes. */
export type TypeperfColumn = { readonly kind: 'rx' | 'tx'; readonly adapter: string } | { readonly kind: 'read' | 'write' } | { readonly kind: 'other' };

/** The columns of typeperf's header line (`"(PDH-CSV 4.0)","\\HOST\Network Interface(Wi-Fi)\Bytes Received/sec",…`); undefined for any other line. */
export function typeperfColumns(line: string): TypeperfColumn[] | undefined {
  const cells = parseCsvLine(line);
  if (!/PDH-CSV/.test(cells[0] ?? '')) { return undefined; }
  return cells.slice(1).map((cell): TypeperfColumn => {
    const net = /\\Network Interface\((.*)\)\\Bytes (Received|Sent)/i.exec(cell);
    if (net !== null) { return { kind: (net[2] ?? '').toLowerCase() === 'received' ? 'rx' : 'tx', adapter: adapterName(net[1] ?? '') }; }
    if (/\\PhysicalDisk\(.*\)\\Disk Read Bytes/i.test(cell)) { return { kind: 'read' }; }
    if (/\\PhysicalDisk\(.*\)\\Disk Write Bytes/i.test(cell)) { return { kind: 'write' }; }
    return { kind: 'other' };
  });
}

/** One typeperf data line read by its columns: bytes per second per adapter, and the disks' read and write. */
export function typeperfRow(line: string, columns: readonly TypeperfColumn[]): { net: Map<string, { rx: number; tx: number }>; disk: { read: number; write: number } } | undefined {
  const cells = parseCsvLine(line);
  if (cells.length < 2 || /PDH-CSV/.test(cells[0] ?? '')) { return undefined; }
  const net = new Map<string, { rx: number; tx: number }>();
  const disk = { read: 0, write: 0 };
  cells.slice(1).forEach((cell, i) => {
    const column = columns[i];
    const value = Number(cell.trim());
    if (column === undefined || cell.trim() === '' || !Number.isFinite(value)) { return; }
    if (column.kind === 'rx' || column.kind === 'tx') {
      const now = net.get(column.adapter) ?? { rx: 0, tx: 0 };
      now[column.kind] += Math.max(0, value);
      net.set(column.adapter, now);
    } else if (column.kind === 'read' || column.kind === 'write') {
      disk[column.kind] += Math.max(0, value);
    }
  });
  return { net, disk };
}

/** A number, or 0 when it isn't one. */
const num = (value: string | undefined): number => {
  const n = Number(value?.trim());
  return Number.isFinite(n) ? n : 0;
};

/** A number, or null when nvidia-smi says it doesn't know (`[N/A]`, `[Not Supported]`). */
const known = (value: string | undefined): number | null => {
  const n = Number(value?.trim());
  return value === undefined || value.trim() === '' || !Number.isFinite(n) ? null : n;
};

/** The query nvidia-smi is asked, in the order `nvidiaLine` reads its columns. */
export const NVIDIA_QUERY = 'index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw';

/** One line of `nvidia-smi --query-gpu=<NVIDIA_QUERY> --format=csv,noheader,nounits`. */
export function nvidiaLine(line: string): GpuReading | undefined {
  const f = line.split(',').map((cell) => cell.trim());
  if (f.length < 7 || !/^\d+$/.test(f[0] ?? '')) { return undefined; }
  const mib = 1024 * 1024;
  const total = known(f[4]);
  return { key: f[0] ?? '0', name: f[1] ?? 'GPU', use: num(f[2]), memUsed: num(f[3]) * mib, memTotal: total === null ? null : total * mib, temp: known(f[5]), power: known(f[6]) };
}

/** The persistent PowerShell's process list: `pid<TAB>name<TAB>cpu ms<TAB>working set` per line. */
export function windowsProcesses(lines: readonly string[]): ProcessTimes[] {
  return lines.map((line) => line.split('\t')).filter((f) => f.length >= 4)
    .map((f) => ({ pid: num(f[0]), name: f[1] ?? '?', cpuMs: num(f[2]), memory: num(f[3]) }))
    .filter((p) => p.pid > 0);
}

/**
 * The GPU counters from `Get-Counter`, one `path<TAB>value` per line: `\\host\gpu engine(pid_1_luid_0x…_0x…_phys_0_eng_0_engtype_3d)\utilization percentage`
 * and `\\host\gpu adapter memory(luid_0x…_0x…_phys_0)\dedicated usage` (and `shared usage`). A GPU's use is its busiest
 * engine type (each type's engines added up across processes, as Task Manager shows it); its memory is the dedicated
 * memory in use, or the shared memory for one with none of its own (an integrated GPU). An adapter with nothing in use
 * and under a megabyte of memory (a virtual or display-only one) is left out.
 * A lone adapter takes its name from the adapters' list (`Win32_VideoController`); with several, they are `GPU <n>`.
 */
export function windowsGpuCounters(lines: readonly string[], names: readonly string[] = []): GpuReading[] {
  const use = new Map<string, Map<string, number>>();
  const memory = new Map<string, number>();
  const shared = new Map<string, number>();
  for (const line of lines) {
    const [path = '', raw] = line.split('\t');
    const value = Number(raw);
    if (!Number.isFinite(value)) { continue; }
    const engine = /gpu engine\(.*?luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+.*?engtype_([^)]*)\)\\utilization percentage/i.exec(path);
    if (engine !== null) {
      const luid = (engine[1] ?? '').toLowerCase();
      const types = use.get(luid) ?? new Map<string, number>();
      const type = (engine[2] ?? '').toLowerCase();
      types.set(type, (types.get(type) ?? 0) + Math.max(0, value));
      use.set(luid, types);
      continue;
    }
    const mem = /gpu adapter memory\(luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+\)\\(dedicated|shared) usage/i.exec(path);
    if (mem !== null) {
      const luid = (mem[1] ?? '').toLowerCase();
      const into = (mem[2] ?? '').toLowerCase() === 'shared' ? shared : memory;
      into.set(luid, (into.get(luid) ?? 0) + Math.max(0, value));
    }
  }
  const busiest = (luid: string): number => Math.min(100, Math.max(0, ...(use.get(luid)?.values() ?? [])));
  const luids = [...new Set([...use.keys(), ...memory.keys(), ...shared.keys()])]
    // a virtual adapter (Microsoft's Basic Render Driver) holds a few KB and does nothing
    .filter((luid) => (memory.get(luid) ?? 0) + (shared.get(luid) ?? 0) >= 1024 * 1024 || busiest(luid) > 0).sort();
  return luids.map((luid, i) => ({
    key: luid,
    // the counters don't say which adapter a LUID is: a name is only sure with one adapter
    name: names.length === 1 && luids.length === 1 ? names[0] ?? 'GPU 0' : `GPU ${String(i)}`,
    use: busiest(luid),
    memUsed: (memory.get(luid) ?? 0) > 0 ? memory.get(luid) ?? 0 : shared.get(luid) ?? 0,
    memTotal: null, temp: null, power: null,
  }));
}

/** `/proc/net/dev`: bytes received and sent per interface since boot, leaving out loopback and container bridges. */
export function linuxNetDev(text: string): Map<string, { rx: number; tx: number }> {
  const out = new Map<string, { rx: number; tx: number }>();
  for (const line of text.split('\n').slice(2)) {
    const m = /^\s*([^:]+):\s*(\d+)(?:\s+\d+){7}\s+(\d+)/.exec(line);
    const name = m?.[1]?.trim();
    if (m === null || name === undefined || name === 'lo' || /^(veth|docker|br-|virbr)/.test(name)) { continue; }
    out.set(name, { rx: num(m[2]), tx: num(m[3]) });
  }
  return out;
}

/** `/proc/diskstats`: bytes read and written since boot, by whole disks (not partitions). */
export function linuxDiskstats(text: string): { read: number; write: number } {
  let read = 0;
  let write = 0;
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length > 10 && /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(f[2] ?? '')) {
      read += num(f[5]) * 512;
      write += num(f[9]) * 512;
    }
  }
  return { read, write };
}

/** One `/proc/<pid>/stat`: the name in brackets, then user and system ticks (fields 14, 15) and resident pages (24). */
export function linuxProcStat(pid: number, text: string, tickMs = 10, pageBytes = 4096): ProcessTimes | undefined {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) { return undefined; }
  const f = text.slice(close + 2).split(' ');
  return { pid, name: text.slice(open + 1, close), cpuMs: (num(f[11]) + num(f[12])) * tickMs, memory: num(f[21]) * pageBytes };
}

/** `netstat -ibn` (macOS): bytes in and out per interface since boot, from each `<Link#>` row, leaving out virtual ones. */
export function macNetstat(text: string): Map<string, { rx: number; tx: number }> {
  const out = new Map<string, { rx: number; tx: number }>();
  for (const line of text.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    const name = f[0] ?? '';
    if (f.length >= 10 && (f[2] ?? '').startsWith('<Link') && !/^(lo|gif|stf|utun|awdl|llw|bridge|anpi|ap)\d*$/.test(name)) {
      out.set(name, { rx: num(f[6]), tx: num(f[9]) });
    }
  }
  return out;
}

/** `ps -axo pid=,time=,rss=,comm=` (macOS): each process's CPU time (`[[dd-]hh:]mm:ss[.cc]`) and resident KB. */
export function psProcesses(text: string): ProcessTimes[] {
  const out: ProcessTimes[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\d+)\s+(.+)$/.exec(line);
    if (m === null) { continue; }
    const [whole = '0', frac = '0'] = (m[2] ?? '').split('.');
    const parts = whole.split(/[-:]/).map(Number).reverse();
    const seconds = parts.reduce((sum, value, i) => sum + value * ([1, 60, 3600, 86400][i] ?? 0), 0);
    out.push({ pid: num(m[1]), name: basename((m[4] ?? '?').trim()), cpuMs: seconds * 1000 + Number(`0.${frac}`) * 1000, memory: num(m[3]) * 1024 });
  }
  return out;
}

/**
 * `ioreg -r -c IOAccelerator -d 1` (macOS, no sudo): each accelerator's `PerformanceStatistics` dictionary, read for
 * `Device Utilization %` and `In use system memory` (Apple Silicon shares the system's memory, so there is no total),
 * named by its `model` when it says one.
 */
export function ioregGpus(text: string): GpuReading[] {
  const out: GpuReading[] = [];
  // each accelerator starts a `+-o` line; its properties follow until the next
  const blocks = text.split(/\n(?=\+-o |\s*\+-o )/);
  for (const block of blocks) {
    const stats = /"PerformanceStatistics"\s*=\s*\{([^}]*)\}/.exec(block);
    if (stats === null) { continue; }
    const values = new Map<string, number>();
    for (const pair of (stats[1] ?? '').matchAll(/"([^"]+)"\s*=\s*(-?\d+(?:\.\d+)?)/g)) { values.set(pair[1] ?? '', Number(pair[2])); }
    const model = /"model"\s*=\s*"([^"]*)"/.exec(block)?.[1];
    const cores = /"gpu-core-count"\s*=\s*(\d+)/.exec(block)?.[1];
    const name = `${model ?? 'Apple GPU'}${cores === undefined ? '' : ` (${cores} cores)`}`;
    out.push({
      key: String(out.length), name,
      use: Math.min(100, Math.max(0, values.get('Device Utilization %') ?? values.get('GPU Activity(%)') ?? 0)),
      memUsed: values.get('In use system memory') ?? 0,
      memTotal: null, temp: null, power: null,
    });
  }
  return out;
}

/** Rates per second between two readings of byte counters taken `seconds` apart; a counter that went back reads 0. */
export function rates(before: NetCounters, after: NetCounters, seconds: number): Map<string, { rx: number; tx: number }> {
  const out = new Map<string, { rx: number; tx: number }>();
  if (seconds <= 0) { return out; }
  for (const [name, now] of after) {
    const was = before.get(name);
    if (was !== undefined) { out.set(name, { rx: Math.max(0, (now.rx - was.rx) / seconds), tx: Math.max(0, (now.tx - was.tx) / seconds) }); }
  }
  return out;
}
