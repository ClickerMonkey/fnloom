/**
 * The machine collector behind a fake OS: each OS's readers from sample command outputs (typeperf, the persistent
 * PowerShell's process list and GPU counters, nvidia-smi, /proc, netstat, ps, ioreg), and the collector itself on
 * Windows, Linux and macOS: CPU between samples, memory, drives, network and disk rates, GPUs from each source, the
 * busiest processes, the second-a-sample pace while a page watches, and the samples kept for live views.
 */
import { describe, expect, it } from 'vitest';
import { MachineCollector, SAMPLE_EVERY, SAMPLE_FAST, coreUse, keptDrives, metricValues, processUse } from './collector.ts';
import type { CoreTimes } from './os.ts';
import {
  adapterName, ioregGpus, linuxDiskstats, linuxNetDev, linuxProcStat, macNetstat, nvidiaLine, parseCsvLine, psProcesses, rates, typeperfColumns, typeperfRow,
  windowsGpuCounters, windowsProcesses,
} from './parsers.ts';
import { FakeOs, FakeTimers } from './testing.ts';

// ── sample outputs, as each command prints them ──

const TYPEPERF_HEADER = '"(PDH-CSV 4.0)","\\\\STUDIO\\Network Interface(Intel[R] Wi-Fi 6E AX211 160MHz)\\Bytes Received/sec","\\\\STUDIO\\Network Interface(Realtek PCIe 2.5GbE Family Controller)\\Bytes Received/sec","\\\\STUDIO\\Network Interface(Intel[R] Wi-Fi 6E AX211 160MHz)\\Bytes Sent/sec","\\\\STUDIO\\Network Interface(Realtek PCIe 2.5GbE Family Controller)\\Bytes Sent/sec","\\\\STUDIO\\PhysicalDisk(_Total)\\Disk Read Bytes/sec","\\\\STUDIO\\PhysicalDisk(_Total)\\Disk Write Bytes/sec"';
const TYPEPERF_ROW = '"11/28/2026 12:00:01.123","12345.6","0.000000","2048.0","0.000000","1048576.0","524288.0"';

const NVIDIA = '0, NVIDIA GeForce RTX 4080, 37, 2150, 16376, 52, 61.23';
const NVIDIA_NA = '1, NVIDIA T400, 0, 10, 2048, 38, [N/A]';

const WIN_PROCS = ['4\tSystem\t123456\t155648', '4120\tnode\t95000\t412000000', '9001\tchrome\t20000\t1800000000', 'junk line'];
const WIN_GPU = [
  '\\\\studio\\gpu engine(pid_4120_luid_0x00000000_0x0000d1a5_phys_0_eng_0_engtype_3d)\\utilization percentage\t31.5',
  '\\\\studio\\gpu engine(pid_9001_luid_0x00000000_0x0000d1a5_phys_0_eng_0_engtype_3d)\\utilization percentage\t10.5',
  '\\\\studio\\gpu engine(pid_9001_luid_0x00000000_0x0000d1a5_phys_0_eng_3_engtype_videodecode)\\utilization percentage\t20',
  '\\\\studio\\gpu adapter memory(luid_0x00000000_0x0000d1a5_phys_0)\\dedicated usage\t1073741824',
  '\\\\studio\\gpu adapter memory(luid_0x00000000_0x0000e0f0_phys_0)\\dedicated usage\t0',
];

const PROC_NET_DEV = [
  'Inter-|   Receive                                                |  Transmit',
  ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
  '    lo:  987654    1000    0    0    0     0          0         0   987654    1000    0    0    0     0       0          0',
  '  eth0: 5000000    4000    0    0    0     0          0         0  1000000    3000    0    0    0     0       0          0',
  'docker0:     100       1    0    0    0     0          0         0      100       1    0    0    0     0       0          0',
].join('\n');
const PROC_DISKSTATS = [
  '   8       0 sda 1000 0 20000 500 2000 0 40000 800 0 900 1300',
  '   8       1 sda1 900 0 18000 400 1800 0 36000 700 0 800 1100',
  ' 259       0 nvme0n1 500 0 10000 200 100 0 2000 50 0 200 250',
].join('\n');
const PROC_STAT = '4120 (node server.js) S 1 4120 4120 0 -1 4194560 12345 0 0 0 250 50 0 0 20 0 11 0 12345 1234567890 25000 18446744073709551615';

const NETSTAT = [
  'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
  'lo0        16384 <Link#1>                        1000     0     900000     1000     0     900000     0',
  'en0        1500  <Link#6>    a4:83:e7:00:00:01   20000     0   30000000    15000     0    4000000     0',
  'en0        1500  192.168.50    192.168.50.20     20000     -   30000000    15000     -    4000000     -',
  'utun0      1380  <Link#12>                          10     0       1000       10     0       1000     0',
].join('\n');
const PS = ['  1   0:12.34  12000 /sbin/launchd', ' 812  1-02:03:04  500000 /Applications/Safari.app/Contents/MacOS/Safari', 'not a row'].join('\n');
const IOREG = [
  '+-o AGXAcceleratorG14X  <class AGXAcceleratorG14X, id 0x1000004a1, registered, matched, active, busy 0 (0 ms), retain 112>',
  '    {',
  '      "IOClass" = "AGXAcceleratorG14X"',
  '      "model" = "Apple M2 Pro"',
  '      "gpu-core-count" = 19',
  '      "PerformanceStatistics" = {"In use system memory"=734003200,"Renderer Utilization %"=12,"Tiler Utilization %"=9,"Device Utilization %"=14,"Alloc system memory"=2147483648}',
  '    }',
].join('\n');

describe('the readers of each OS', () => {
  it('reads CSV with quotes, and typeperf adapter names', () => {
    expect(parseCsvLine('"a","b,c",d,"e ""f"""')).toEqual(['a', 'b,c', 'd', 'e "f"']);
    expect(adapterName('Intel[R] Wi-Fi_6E')).toBe('Intel(R) Wi-Fi 6E');
  });

  it('reads typeperf: network per adapter and the disks', () => {
    const columns = typeperfColumns(TYPEPERF_HEADER);
    expect(columns?.map((c) => c.kind)).toEqual(['rx', 'rx', 'tx', 'tx', 'read', 'write']);
    expect(typeperfColumns(TYPEPERF_ROW)).toBeUndefined();
    const row = typeperfRow(TYPEPERF_ROW, columns ?? []);
    expect(row?.net.get('Intel(R) Wi-Fi 6E AX211 160MHz')).toEqual({ rx: 12345.6, tx: 2048 });
    expect(row?.net.get('Realtek PCIe 2.5GbE Family Controller')).toEqual({ rx: 0, tx: 0 });
    expect(row?.disk).toEqual({ read: 1048576, write: 524288 });
    // a blank cell (a counter that went away) is skipped, not read as 0
    expect(typeperfRow('"t"," ","1","2","3","4","5"', columns ?? [])?.net.get('Intel(R) Wi-Fi 6E AX211 160MHz')).toEqual({ rx: 0, tx: 2 });
  });

  it('reads nvidia-smi, with what it doesn\'t know as null', () => {
    expect(nvidiaLine(NVIDIA)).toEqual({ key: '0', name: 'NVIDIA GeForce RTX 4080', use: 37, memUsed: 2150 * 1048576, memTotal: 16376 * 1048576, temp: 52, power: 61.23 });
    expect(nvidiaLine(NVIDIA_NA)?.power).toBeNull();
    expect(nvidiaLine('NVIDIA-SMI has failed because it couldn\'t communicate with the NVIDIA driver.')).toBeUndefined();
  });

  it('reads the Windows process list', () => {
    expect(windowsProcesses(WIN_PROCS)).toEqual([
      { pid: 4, name: 'System', cpuMs: 123456, memory: 155648 },
      { pid: 4120, name: 'node', cpuMs: 95000, memory: 412000000 },
      { pid: 9001, name: 'chrome', cpuMs: 20000, memory: 1800000000 },
    ]);
  });

  it('reads AMD and Intel GPUs from the Windows counters: the busiest engine type, and the dedicated memory', () => {
    const gpus = windowsGpuCounters(WIN_GPU, ['AMD Radeon RX 7800 XT']);
    expect(gpus).toEqual([{ key: '0x00000000_0x0000d1a5', name: 'AMD Radeon RX 7800 XT', use: 42, memUsed: 1073741824, memTotal: null, temp: null, power: null }]);
    // with two adapters in use the names can't be matched to them
    const two = windowsGpuCounters([...WIN_GPU, '\\\\studio\\gpu engine(pid_1_luid_0x00000000_0x0000e0f0_phys_0_eng_0_engtype_3d)\\utilization percentage\t5'], ['Intel(R) UHD', 'AMD Radeon']);
    expect(two.map((g) => [g.name, g.use])).toEqual([['GPU 0', 42], ['GPU 1', 5]]);
    // an integrated GPU has no memory of its own: its shared memory in use counts
    const integrated = windowsGpuCounters(['\\\\studio\\gpu adapter memory(luid_0x00000000_0x00001234_phys_0)\\shared usage\t268435456', '\\\\studio\\gpu engine(pid_1_luid_0x00000000_0x00001234_phys_0_eng_0_engtype_3d)\\utilization percentage\t0'], ['Intel(R) UHD Graphics 630']);
    expect(integrated).toEqual([{ key: '0x00000000_0x00001234', name: 'Intel(R) UHD Graphics 630', use: 0, memUsed: 268435456, memTotal: null, temp: null, power: null }]);
  });

  it('reads /proc on Linux, leaving out loopback, bridges and partitions', () => {
    expect([...linuxNetDev(PROC_NET_DEV)]).toEqual([['eth0', { rx: 5000000, tx: 1000000 }]]);
    expect(linuxDiskstats(PROC_DISKSTATS)).toEqual({ read: (20000 + 10000) * 512, write: (40000 + 2000) * 512 });
    expect(linuxProcStat(4120, PROC_STAT)).toEqual({ pid: 4120, name: 'node server.js', cpuMs: 3000, memory: 25000 * 4096 });
    expect(linuxProcStat(1, 'gone')).toBeUndefined();
  });

  it('reads netstat, ps and ioreg on macOS', () => {
    expect([...macNetstat(NETSTAT)]).toEqual([['en0', { rx: 30000000, tx: 4000000 }]]);
    const procs = psProcesses(PS);
    expect(procs.map((p) => [p.pid, p.name, Math.round(p.cpuMs), p.memory])).toEqual([[1, 'launchd', 12340, 12000 * 1024], [812, 'Safari', (86400 + 2 * 3600 + 3 * 60 + 4) * 1000, 500000 * 1024]]);
    expect(ioregGpus(IOREG)).toEqual([{ key: '0', name: 'Apple M2 Pro (19 cores)', use: 14, memUsed: 734003200, memTotal: null, temp: null, power: null }]);
    expect(ioregGpus('+-o IOAccelerator <class …>\n    {\n    }')).toEqual([]);
  });

  it('turns byte counters into rates, never below zero', () => {
    const before = new Map([['eth0', { rx: 1000, tx: 500 }]]);
    const after = new Map([['eth0', { rx: 3000, tx: 100 }], ['wlan0', { rx: 5, tx: 5 }]]);
    expect([...rates(before, after, 2)]).toEqual([['eth0', { rx: 1000, tx: 0 }]]);
  });

  it('works out CPU per core, per process, and which drives to show', () => {
    const t = (busy: number, idle: number): CoreTimes => ({ user: busy, nice: 0, sys: 0, idle, irq: 0 });
    expect(coreUse([t(0, 0), t(0, 0)], [t(50, 50), t(0, 100)])).toEqual([50, 0]);
    expect(processUse(new Map([[1, 1000]]), [{ pid: 1, name: 'node.exe', cpuMs: 3000, memory: 5 }, { pid: 2, name: 'new', cpuMs: 9000, memory: 1 }], 1000))
      .toEqual([{ pid: 1, name: 'node', cpu: 200, memory: 5 }, { pid: 2, name: 'new', cpu: 0, memory: 1 }]);
    expect(keptDrives([{ name: '/', total: 5e11, free: 1e11 }, { name: '/System/Volumes/Data', total: 5e11, free: 1e11 }, { name: '/boot', total: 5e8, free: 1e8 }]).map((d) => d.name)).toEqual(['/']);
  });
});

/** Let the collector's background reads (processes, GPU) settle. */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

function world(platform: NodeJS.Platform) {
  const clock = { now: 1_000_000_000 };
  const os = new FakeOs(platform);
  const timers = new FakeTimers(clock);
  const samples: { values: ReadonlyMap<string, number> }[] = [];
  const collector = new MachineCollector({ os, now: () => clock.now, timers, onSample: (_sample, values) => { samples.push({ values }); } });
  return { clock, os, timers, samples, collector };
}

describe('the collector', () => {
  it('on Windows: CPU, memory, drives, typeperf\'s network and disk, nvidia-smi, and the processes from PowerShell', async () => {
    const { clock, os, collector, samples } = world('win32');
    os.spaces.set('C:\\', { total: 1e12, free: 4e11 });
    os.spaces.set('D:\\', { total: 1e8, free: 1e7 });
    os.answers.set('procs', WIN_PROCS);
    collector.start();
    expect([...os.streams.keys()]).toEqual(['typeperf', 'nvidia-smi']);
    os.streams.get('typeperf')?.(TYPEPERF_HEADER);
    os.streams.get('typeperf')?.(TYPEPERF_ROW);
    os.streams.get('nvidia-smi')?.(NVIDIA);
    os.cores = [{ user: 750, nice: 0, sys: 0, idle: 250, irq: 0 }, { user: 250, nice: 0, sys: 0, idle: 750, irq: 0 }];
    const first = await collector.sample();
    expect(first.cpu).toEqual({ total: 50, cores: [75, 25] });
    expect(first.memory).toEqual({ used: 12e9, total: 16e9 });
    expect(first.drives).toEqual([{ name: 'C:', total: 1e12, free: 4e11 }]);
    // an adapter that never carried anything is left out
    expect(first.network).toEqual([{ adapter: 'Intel(R) Wi-Fi 6E AX211 160MHz', rx: 12345.6, tx: 2048 }]);
    expect(first.disk).toEqual({ read: 1048576, write: 524288 });
    expect(first.gpus).toEqual([{ index: 0, name: 'NVIDIA GeForce RTX 4080', source: 'nvidia', use: 37, memUsed: 2150 * 1048576, memTotal: 16376 * 1048576, temp: 52, power: 61.23 }]);
    await settle();
    clock.now += 5_000;
    os.answers.set('procs', ['4120\tnode\t100000\t412000000', '9001\tchrome\t20500\t1800000000']);
    const second = await collector.sample();
    await settle();
    expect(second.processes).toBe(3);
    const top = collector.processes();
    expect(top?.byCpu.map((p) => [p.name, p.cpu])).toEqual([['node', 100], ['chrome', 10]]);
    expect(top?.byMemory[0]?.name).toBe('chrome');
    // Windows' own GPU counters are never asked while nvidia-smi answers
    expect(os.asked.filter((line) => line === 'ps:gpu')).toEqual([]);
    expect(samples.at(-1)?.values.get('gpu.0.temp')).toBe(52);
    expect(samples.at(-1)?.values.get('net.Intel(R) Wi-Fi 6E AX211 160MHz.rx')).toBe(12345.6);
    collector.stop();
    expect(os.stopped).toBe(2);
  });

  it('on Windows without NVIDIA: AMD and Intel from the GPU counters, once nvidia-smi had its chance', async () => {
    const { clock, os, collector } = world('win32');
    os.answers.set('gpunames', ['AMD Radeon RX 7800 XT']);
    os.answers.set('gpu', WIN_GPU);
    collector.start();
    await collector.sample();
    await settle();
    expect(os.asked).not.toContain('ps:gpu');
    clock.now += 11_000;
    await collector.sample();
    await settle();
    const third = await collector.sample();
    expect(third.gpus).toEqual([{ index: 0, name: 'AMD Radeon RX 7800 XT', source: 'windows', use: 42, memUsed: 1073741824, memTotal: null, temp: null, power: null }]);
    collector.stop();
  });

  it('on Linux: /proc for network, disk and processes, as rates between samples', async () => {
    const { clock, os, collector } = world('linux');
    os.files.set('/proc/net/dev', PROC_NET_DEV);
    os.files.set('/proc/diskstats', PROC_DISKSTATS);
    os.files.set('/proc/mounts', '/dev/sda1 / ext4 rw 0 0\n/dev/sdb1 /mnt/data ext4 rw 0 0\nproc /proc proc rw 0 0');
    os.folders.set('/proc', ['4120', 'self', 'net']);
    os.files.set('/proc/4120/stat', PROC_STAT);
    os.spaces.set('/', { total: 5e11, free: 2e11 });
    os.spaces.set('/mnt/data', { total: 2e12, free: 1e12 });
    collector.start();
    expect([...os.streams.keys()]).toEqual(['nvidia-smi']);
    const first = await collector.sample();
    expect(first.network).toEqual([]);
    expect(first.drives.map((d) => d.name)).toEqual(['/', '/mnt/data']);
    clock.now += 5_000;
    os.files.set('/proc/net/dev', PROC_NET_DEV.replace('eth0: 5000000', 'eth0: 5050000'));
    const second = await collector.sample();
    expect(second.network).toEqual([{ adapter: 'eth0', rx: 10000, tx: 0 }]);
    expect(second.disk).toEqual({ read: 0, write: 0 });
    await settle();
    expect(collector.processes()?.byMemory[0]).toEqual({ pid: 4120, name: 'node server.js', cpu: 0, memory: 25000 * 4096 });
    collector.stop();
  });

  it('on macOS: netstat, ps and Apple Silicon from ioreg, without sudo', async () => {
    const { clock, os, collector } = world('darwin');
    os.outputs.set('netstat', NETSTAT);
    os.outputs.set('ps', PS);
    os.outputs.set('ioreg', IOREG);
    os.folders.set('/Volumes', ['Backup']);
    os.spaces.set('/', { total: 5e11, free: 2e11 });
    os.spaces.set('/Volumes/Backup', { total: 4e12, free: 3e12 });
    collector.start();
    await collector.sample();
    await settle();
    clock.now += 5_000;
    os.outputs.set('netstat', NETSTAT.replace('30000000', '30500000'));
    const second = await collector.sample();
    expect(second.network).toEqual([{ adapter: 'en0', rx: 100000, tx: 0 }]);
    expect(second.gpus).toEqual([{ index: 0, name: 'Apple M2 Pro (19 cores)', source: 'apple', use: 14, memUsed: 734003200, memTotal: null, temp: null, power: null }]);
    expect(second.drives.map((d) => d.name)).toEqual(['/', '/Volumes/Backup']);
    expect(os.asked).toContain('ioreg -r -c IOAccelerator -d 1');
    expect(os.asked.some((line) => line.startsWith('sudo'))).toBe(false);
    collector.stop();
  });

  it('samples every 5 seconds, every second while watched, and keeps the last few minutes', async () => {
    const { clock, timers, collector } = world('linux');
    collector.start();
    expect(timers.pending()).toEqual([SAMPLE_EVERY]);
    collector.watch();
    expect(timers.pending()).toEqual([SAMPLE_FAST]);
    for (let i = 0; i < 3; i++) { await collector.sample(); clock.now += 1_000; }
    expect(collector.recent(clock.now - 2_500).map((s) => s.at.getTime())).toEqual([clock.now - 2_000, clock.now - 1_000]);
    expect(collector.latest()?.at.getTime()).toBe(clock.now - 1_000);
    clock.now += 10 * 60_000;
    await collector.sample();
    expect(collector.recent(0)).toHaveLength(1);
    collector.stop();
    expect(timers.pending()).toEqual([]);
  });

  it('names each value of a sample by its metric', () => {
    const values = metricValues({
      at: new Date(0), cpu: { total: 50, cores: [40, 60] }, memory: { used: 8, total: 16 }, drives: [{ name: 'C:', total: 10, free: 4 }],
      network: [{ adapter: 'eth0', rx: 1, tx: 2 }], disk: { read: 3, write: 4 },
      gpus: [{ index: 0, name: 'GPU', source: 'windows', use: 5, memUsed: 6, memTotal: null, temp: null, power: null }], processes: 99,
    });
    expect(Object.fromEntries(values)).toEqual({
      cpu: 50, memory: 8, 'cpu.0': 40, 'cpu.1': 60, 'drive.C:.free': 4, 'net.eth0.rx': 1, 'net.eth0.tx': 2, 'disk.read': 3, 'disk.write': 4,
      'gpu.0.use': 5, 'gpu.0.memory': 6, processes: 99,
    });
  });
});
