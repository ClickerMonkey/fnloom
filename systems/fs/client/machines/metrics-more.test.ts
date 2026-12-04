/**
 * More of the Machines page, beyond `machines.test.ts`: the metrics logic in full (reading answers back, each metric
 * name a sample answers, the live seconds, cores, adapters, GPUs, the heatmap's buckets, the processes' sorts, every
 * number in words, times on an axis, short adapter names, problems in words), the theme's chart colours (OKLCH to hex,
 * the tokens read through a probe, read again when the theme changes), the two charts with ECharts faked (the options
 * they build from their props, the tooltips and axis labels in the chart's unit, drawing again on a new theme or new
 * data, following their box's width), the Metrics tab in its states (offline, not recording with or without what it
 * recorded before, nothing yet, the last hour live, several GPUs, the tiles, the drives filling up, the processes for
 * admins, a failed read, reading again on a timer only while in view), the picker's words for each machine, and the
 * Files tab's views, quick open, narrow screens and an offline machine.
 */
import { PAGE_HOST, visualTheme, type SelectChoice, type SelectProps, type SharedComponents } from '@fnloom/sdk';
import { ClientRuntime } from '@fnloom/sdk/client';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, type FunctionalComponent } from 'vue';
import { z } from 'zod';
import fsClient from '../index.ts';
import { MACHINES_PAGE } from '../../shared/metrics.ts';
import CoreHeatmap from './CoreHeatmap.vue';
import { fakeHost, fakeHub, type HubAnswer } from './fakes.ts';
import { FakeFilesApi, fakeHost as filesHost } from './files/fakes.ts';
import { QUERY } from './files/state.ts';
import MachineFiles from './MachineFiles.vue';
import MachineMetrics from './MachineMetrics.vue';
import {
  adaptersOf, coresOf, fmt, gpusOf, heatCells, keepLive, MachineNowJson, MetricsListJson, MetricsReadJson, pointsOf, problemText, rangeMs, sampleValue, shortAdapter,
  sortedProcesses, timeLabel, TopProcessesJson, unitFormat, withLive, type Point, type SampleJson,
} from './metrics.ts';
import { chartColor, LIGHT_PALETTE, oklchToHex, readPalette, usePalette } from './palette.ts';
import TimeChart, { type ChartLine } from './TimeChart.vue';

/** The charts drawn: each `init` of ECharts' core, faked (happy-dom has no canvas), with what was asked of it. */
const drawn = vi.hoisted(() => {
  interface FakeChart { el: unknown; theme: unknown; options: unknown[]; merges: unknown[]; disposed: number; resized: number }
  const charts: FakeChart[] = [];
  return { charts };
});

vi.mock('echarts/core', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    use: () => undefined,
    init: (el: unknown, theme: unknown) => {
      const options: unknown[] = [];
      const merges: unknown[] = [];
      const chart = { el, theme, options, merges, disposed: 0, resized: 0 };
      drawn.charts.push(chart);
      return {
        setOption: (option: unknown, merge?: unknown) => { chart.options.push(option); chart.merges.push(merge); },
        dispose: () => { chart.disposed++; },
        resize: () => { chart.resized++; },
      };
    },
  };
});

/** The boxes being watched for size, so a test can say a box changed width. */
const boxes: Array<{ fire: () => void; observed: number; disconnected: number }> = [];
class FakeResizeObserver {
  readonly #box: { fire: () => void; observed: number; disconnected: number };
  constructor(callback: () => void) { this.#box = { fire: callback, observed: 0, disconnected: 0 }; boxes.push(this.#box); }
  observe(): void { this.#box.observed++; }
  unobserve(): void { /* not used */ }
  disconnect(): void { this.#box.disconnected++; }
}

beforeEach(() => { drawn.charts.length = 0; boxes.length = 0; vi.stubGlobal('ResizeObserver', FakeResizeObserver); });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'visibilityState');
  delete document.documentElement.dataset['theme'];
  document.body.innerHTML = '';
});

/** A value deep in an object, by its keys (an option ECharts was given). */
function dig(value: unknown, ...path: ReadonlyArray<string | number>): unknown {
  return path.reduce<unknown>((at, key) => (typeof at === 'object' && at !== null ? Reflect.get(at, key) : undefined), value);
}
/** Call a fn found in an option (a formatter). */
function callIt(fn: unknown, ...args: unknown[]): unknown {
  if (typeof fn !== 'function') { throw new Error('not a fn'); }
  const out: unknown = Reflect.apply(fn, undefined, args);
  return out;
}
/** The last chart drawn, and its latest option. */
function lastChart() {
  const chart = drawn.charts.at(-1);
  if (chart === undefined) { throw new Error('nothing was drawn'); }
  return { chart, option: chart.options.at(-1) };
}

// times near now, so the live seconds are inside the last hour the tab keeps
const NOW = Math.floor(Date.now() / 1000) * 1000 - 120_000;
const GB = 1024 ** 3;
const iso = (ms: number) => new Date(ms).toISOString();

function sample(more: Partial<SampleJson> & { at?: number } = {}): Record<string, unknown> {
  const base = {
    cpu: { total: 42, cores: [60, 24, 80, 10] }, memory: { used: 16 * GB, total: 64 * GB },
    drives: [{ name: 'C:', total: 100 * GB, free: 50 * GB }], network: [{ adapter: 'Ethernet', rx: 1024, tx: 512 }, { adapter: 'Intel(R) Wi-Fi 6E AX211 160MHz', rx: 1024, tx: 0 }],
    disk: { read: 1024 ** 2, write: 1024 ** 2 }, gpus: [{ index: 0, name: 'NVIDIA GeForce RTX 4080', source: 'nvidia', use: 37, memUsed: 2 * GB, memTotal: 16 * GB, temp: 52, power: 61 }], processes: 312,
  };
  return { ...base, ...more, at: iso(more.at ?? NOW) };
}
const series = (values: ReadonlyArray<number | null>, unit = 'percent', start = NOW - 60_000) => ({ unit, start: iso(start), avg: values, max: values.map((v) => (v === null ? null : v + 10)) });
const fullSeries = () => ({
  cpu: series([10, 20]), 'cpu.0': series([30, null]), 'cpu.1': series([5, 6]), memory: series([GB, 2 * GB], 'bytes'),
  'net.Ethernet.rx': series([100, 200], 'bytes/s'), 'net.Ethernet.tx': series([1, 2], 'bytes/s'),
  'disk.read': series([5, 5], 'bytes/s'), 'disk.write': series([1, 1], 'bytes/s'),
  'gpu.0.use': series([30, 40]), 'gpu.0.temp': series([50, 52], 'celsius'), 'gpu.0.power': series([60, 61], 'watts'),
});
const MACHINE = { hostname: 'studio', platform: 'win32', cpuModel: 'AMD Ryzen 9 7950X', cores: 4, memory: 64 * GB, uptime: 90_000 };
const PROCESSES = {
  at: iso(NOW), count: 312,
  byCpu: [{ pid: 7, name: 'node', cpu: 88, memory: 4e8 }, { pid: 2, name: 'chrome', cpu: 12, memory: 2e9 }, { pid: 3, name: 'Code', cpu: 12, memory: 1e9 }],
  byMemory: [{ pid: 2, name: 'chrome', cpu: 12, memory: 2e9 }, { pid: 3, name: 'Code', cpu: 12, memory: 1e9 }, { pid: 7, name: 'node', cpu: 88, memory: 4e8 }],
};

describe('the metrics logic, in full', () => {
  const SampleSchema = MachineNowJson.shape.recent.element;
  const s = (more: Partial<SampleJson> = {}): SampleJson => ({ ...SampleSchema.parse(sample()), ...more });

  it('reads answers back as times in ms, and refuses a time that is not one', () => {
    const read = MetricsReadJson.parse({ step: 60, from: iso(NOW), to: iso(NOW + 1000), series: {} });
    expect(read.from).toBe(NOW);
    const bad = MetricsReadJson.safeParse({ step: 60, from: 'yesterday', to: iso(NOW), series: {} });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe('"yesterday" is not a time');
    expect(MetricsListJson.parse({ recording: true, machine: MACHINE, syncEvery: 1, metrics: [{ name: 'cpu', label: 'CPU', unit: 'percent', from: null, to: iso(NOW) }] }).metrics[0]?.to).toBe(NOW);
    expect(TopProcessesJson.parse(PROCESSES).at).toBe(NOW);
  });

  it('gives each metric name its value from a sample, and nothing for what it lacks', () => {
    const one = s();
    expect(['cpu', 'memory', 'disk.read', 'disk.write', 'cpu.2', 'net.Ethernet.rx', 'net.Ethernet.tx', 'gpu.0.use', 'gpu.0.memory', 'gpu.0.temp', 'gpu.0.power'].map((name) => sampleValue(one, name)))
      .toEqual([42, 16 * GB, 1024 ** 2, 1024 ** 2, 80, 1024, 512, 37, 2 * GB, 52, 61]);
    expect(['cpu.9', 'net.Nope.rx', 'gpu.4.use', 'drive.C:.free', 'weird'].map((name) => sampleValue(one, name))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    const bare = s({ disk: null, gpus: [{ index: 0, name: 'iGPU', source: 'windows', use: 3, memUsed: 1, memTotal: null, temp: null, power: null }] });
    expect([sampleValue(bare, 'disk.read'), sampleValue(bare, 'disk.write'), sampleValue(bare, 'gpu.0.temp'), sampleValue(bare, 'gpu.0.power')]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('keeps the stored points as they are when no live second is newer, and uses every live one when nothing was stored', () => {
    const stored: Point[] = [[NOW - 2000, 5], [NOW - 1000, null]];
    const old = [s({ at: NOW - 5000 })];
    const kept = withLive(stored, old, 'cpu');
    expect(kept).toEqual(stored);
    expect(kept).not.toBe(stored);
    // a gap after the last stored value gives way to the live seconds
    expect(withLive(stored, [s({ at: NOW })], 'cpu')).toEqual([[NOW - 2000, 5], [NOW, 42]]);
    expect(withLive([], [s({ at: NOW }), s({ at: NOW + 1000 })], 'cpu.0')).toEqual([[NOW, 60], [NOW + 1000, 60]]);
    // a sample with nothing for the metric adds nothing
    expect(withLive([], [s({ at: NOW, disk: null })], 'disk.read')).toEqual([]);
    expect(keepLive([], [s({ at: NOW + 2000 }), s({ at: NOW })], NOW + 2000, 10_000).map((one) => one.at)).toEqual([NOW, NOW + 2000]);
  });

  it('finds the cores, the adapters that carried anything, and the GPUs, in order', () => {
    expect(coresOf(['cpu.10', 'cpu', 'cpu.2', 'memory', 'cpu.0'])).toEqual([0, 2, 10]);
    const read = MetricsReadJson.parse({
      step: 60, from: iso(NOW), to: iso(NOW), series: {
        'net.wlan.rx': series([null, 3]), 'net.eth.tx': series([1]), 'net.idle.rx': series([0, null]), 'gpu.1.use': series([1]), 'gpu.0.use': series([1]), 'gpu.0.temp': series([50]),
      },
    });
    expect(adaptersOf(read)).toEqual(['eth', 'wlan']);
    expect(adaptersOf(undefined)).toEqual([]);
    expect(gpusOf(read)).toEqual([0, 1]);
    expect(gpusOf(undefined)).toEqual([]);
    expect(pointsOf(undefined, 'cpu')).toEqual([]);
  });

  it('leaves heatmap cells empty where nothing was recorded or a point falls outside the range', () => {
    const read = MetricsReadJson.parse({ step: 60, from: iso(NOW), to: iso(NOW), series: { 'cpu.0': series([10, 30, 50], 'percent', NOW) } });
    // three points a minute apart into two columns of a minute each from NOW: the third is past the end
    expect(heatCells(read, [0], NOW, NOW + 120_000, 2)).toEqual([[0, 0, 10], [1, 0, 30]]);
    expect(heatCells(read, [0, 5], NOW, NOW + 60_000, 1)).toEqual([[0, 0, 10], [0, 1, null]]);
    expect(heatCells(undefined, [0], NOW, NOW, 3)).toEqual([[0, 0, null], [1, 0, null], [2, 0, null]]);
  });

  it('sorts the processes by name, PID, CPU or memory, either way, ties by PID', () => {
    const top = TopProcessesJson.parse(PROCESSES);
    const names = (by: 'name' | 'pid' | 'cpu' | 'memory', down: boolean) => sortedProcesses(top, { by, down }).map((p) => p.name);
    expect(names('name', false)).toEqual(['chrome', 'Code', 'node']);
    expect(names('name', true)).toEqual(['node', 'Code', 'chrome']);
    expect(names('pid', false)).toEqual(['chrome', 'Code', 'node']);
    expect(names('cpu', true)).toEqual(['node', 'chrome', 'Code']);
    expect(names('cpu', false)).toEqual(['chrome', 'Code', 'node']);
    expect(names('memory', true)).toEqual(['chrome', 'Code', 'node']);
  });

  it('writes counts, bytes, rates, percents, temperatures, watts and uptimes in words, a dash for nothing', () => {
    expect([null, undefined, Number.NaN, Infinity].map(fmt.num)).toEqual(['–', '–', '–', '–']);
    expect([2.5e9, 2.5e10, -2.5e9, 3.4e6, 3.4e7, 12_345, 1234.5, 42, 3.14159].map(fmt.num)).toEqual(['2.5B', '25B', '-2.5B', '3.4M', '34M', '12K', '1,235', '42', '3.1']);
    expect([null, 0, 512, 1536, 20 * 1024, 2 * 1024 ** 6].map(fmt.bytes)).toEqual(['–', '0 B', '512 B', '1.5 KB', '20 KB', '2048 PB']);
    expect(fmt.rate(undefined)).toBe('–/s');
    expect([null, 0, 4.25, 42.6].map(fmt.pct)).toEqual(['–', '0%', '4.3%', '43%']);
    expect([null, 52.4].map(fmt.temp)).toEqual(['–', '52 °C']);
    expect([null, 6.24, 61.4].map(fmt.watts)).toEqual(['–', '6.2 W', '61 W']);
    expect([-5, 42, 125, 18_720, 90_000].map(fmt.uptime)).toEqual(['0s', '42s', '2m', '5h 12m', '1d 1h']);
  });

  it('picks the formatter for each unit', () => {
    expect([unitFormat('percent')(50), unitFormat('bytes')(2048), unitFormat('bytes/s')(2048), unitFormat('celsius')(40), unitFormat('watts')(100), unitFormat('count')(12_345)])
      .toEqual(['50%', '2.0 KB', '2.0 KB/s', '40 °C', '100 W', '12K']);
  });

  it('writes a time with only as much as the range needs', () => {
    const t = Date.UTC(2026, 10, 28, 14, 5, 9);
    const d = new Date(t);
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const day = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    expect(timeLabel(t, rangeMs('1h'))).toBe(hm);
    // a tooltip on the last hour gives the seconds
    expect(timeLabel(t, rangeMs('1h'), true)).toBe(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    expect(timeLabel(t, rangeMs('1d'), true)).toBe(hm);
    expect(timeLabel(t, rangeMs('7d'))).toBe(day);
    expect(timeLabel(t, rangeMs('30d'), true)).toBe(`${day} ${hm}`);
    expect(timeLabel(t, rangeMs('1y'))).toBe(d.toLocaleDateString([], { month: 'short', year: '2-digit' }));
    expect(timeLabel(t, rangeMs('1y'), true)).toBe(d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }));
    expect(rangeMs('1y')).toBe(365 * 86_400_000);
  });

  it('shortens adapter names and words problems', () => {
    expect(shortAdapter('Intel(R) Wi-Fi 6E   AX211 160MHz')).toBe('Intel Wi-Fi 6E AX211 160MHz');
    expect(shortAdapter('Realtek(TM) PCIe 2.5GbE Family Controller #2')).toBe('Realtek PCIe 2.5GbE Family …');
    expect(problemText(new Error('boom'), 'fallback')).toBe('boom');
    expect(problemText(new Error(''), 'fallback')).toBe('fallback');
    expect(problemText('boom', 'fallback')).toBe('fallback');
  });
});

describe('the chart colours', () => {
  it('turns OKLCH into hex, clamped into gamut, with its alpha', () => {
    expect(oklchToHex(1, 0, 0)).toBe('#ffffff');
    expect(oklchToHex(0, 0, 0)).toBe('#000000');
    expect(oklchToHex(1, 0, 0, 0.5)).toBe('#ffffff80');
    expect(oklchToHex(0.7, 0.4, 30)).toBe('#ff0000');
  });

  it('reads a computed colour as ECharts reads it: OKLCH as hex in either notation, anything else as it is', () => {
    expect(chartColor('oklch(62.8% 0.2577 29.23)')).toBe('#ff0000');
    expect(chartColor('oklch(0.5 0.1 200deg / 0.25)')).toBe('#00747a40');
    expect(chartColor('oklch(100% 0 0 / 50%)')).toBe('#ffffff80');
    expect(chartColor('  rgb(1, 2, 3) ')).toBe('rgb(1, 2, 3)');
  });

  it('reads the theme\'s tokens through a probe, the light colours for any it lacks, and whether it is dark', () => {
    document.documentElement.style.setProperty('--text', 'rgb(1, 2, 3)');
    const read = readPalette();
    expect(read.text).toBe('rgb(1, 2, 3)');
    expect(read.series).toEqual(LIGHT_PALETTE.series);
    expect(read.surface).toBe(LIGHT_PALETTE.surface);
    expect(read.dark).toBe(false);
    // the probe is gone again
    expect(document.body.querySelectorAll('span')).toHaveLength(0);
    document.documentElement.dataset['theme'] = 'dark';
    expect(readPalette().dark).toBe(true);
    document.documentElement.dataset['theme'] = 'light';
    expect(readPalette().dark).toBe(false);
    document.documentElement.style.removeProperty('--text');
  });

  it('turns OKLCH tokens into hex, keeps the light colour for one left unresolved, and falls back to a plain font', () => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      const color = el instanceof HTMLElement ? el.style.color : '';
      const answer = color === 'var(--chart-1)' ? 'oklch(62.8% 0.2577 29.23)' : color === 'var(--text)' ? 'var(--text)' : '';
      const style = real(el);
      return new Proxy(style, { get: (target, key): unknown => (key === 'color' ? answer : key === 'fontFamily' ? '' : Reflect.get(target, key)) });
    });
    const read = readPalette();
    expect(read.series[0]).toBe('#ff0000');
    expect(read.text).toBe(LIGHT_PALETTE.text);
    expect(read.font).toBe(LIGHT_PALETTE.font);
  });

  it('gives the light palette to a document with no window, and follows the device when the app sets no theme', () => {
    expect(readPalette(document.implementation.createHTMLDocument('none'))).toBe(LIGHT_PALETTE);
    const dark = vi.spyOn(window, 'matchMedia').mockImplementation((query) => new FakeMedia(query, query.includes('dark')));
    expect(readPalette().dark).toBe(true);
    dark.mockRestore();
  });

  it('reads the palette again when the app\'s theme or the device\'s preference changes, and stops when unmounted', async () => {
    // one device preference, asked again on each read
    const device = new FakeMedia('(prefers-color-scheme: dark)', false);
    vi.spyOn(window, 'matchMedia').mockReturnValue(device);
    const seen: boolean[] = [];
    const Probe = defineComponent({ setup() { const palette = usePalette(); return () => { seen.push(palette.value.dark); return h('i'); }; } });
    const view = mount(Probe);
    expect(seen.at(-1)).toBe(false);
    document.documentElement.dataset['theme'] = 'dark';
    await flushPromises();
    await nextTick();
    expect(seen.at(-1)).toBe(true);
    // no app theme: the device's preference decides
    delete document.documentElement.dataset['theme'];
    await flushPromises();
    await nextTick();
    expect(seen.at(-1)).toBe(false);
    device.matches = true;
    device.dispatchEvent(new Event('change'));
    await nextTick();
    expect(seen.at(-1)).toBe(true);
    device.matches = false;
    device.dispatchEvent(new Event('change'));
    await nextTick();
    expect(seen.at(-1)).toBe(false);
    const removed = vi.spyOn(device, 'removeEventListener');
    view.unmount();
    expect(removed).toHaveBeenCalledWith('change', expect.any(Function));
  });
});

/** A media query whose answer a test sets, and tells of with a `change` event. */
class FakeMedia extends EventTarget implements MediaQueryList {
  matches: boolean;
  readonly media: string;
  onchange: ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown) | null = null;
  constructor(media: string, matches: boolean) { super(); this.media = media; this.matches = matches; }
  addListener(): void { /* the old form, not used */ }
  removeListener(): void { /* the old form, not used */ }
}

describe('a time chart', () => {
  const FROM = NOW - 3_600_000;
  const lines: ChartLine[] = [
    { name: 'Average', points: [[FROM, 10], [NOW, null]], area: true, color: 0 },
    { name: 'Busiest moment', points: [[FROM, 20]], color: 9, dashed: true },
  ];
  const chart = (props: Partial<{ lines: readonly ChartLine[]; yMax: number; height: number; unit: 'percent' | 'bytes' }> = {}) => mount(TimeChart, {
    props: { lines, from: FROM, to: NOW, unit: 'percent', palette: LIGHT_PALETTE, label: 'CPU use over time', ...props },
  });

  it('draws its lines in the theme, gaps unjoined, a legend for several, and a top with its quarters', () => {
    const view = chart({ yMax: 100 });
    expect(view.attributes('role')).toBe('img');
    expect(view.attributes('aria-label')).toBe('CPU use over time');
    expect(view.attributes('style')).toContain('height: 180px');
    const { chart: drawnChart, option } = lastChart();
    expect(drawnChart.el).toBe(view.element);
    expect(drawnChart.theme).toEqual(visualTheme(LIGHT_PALETTE));
    expect(dig(option, 'series')).toMatchObject([
      { type: 'line', name: 'Average', data: [[FROM, 10], [NOW, null]], connectNulls: false, color: LIGHT_PALETTE.series[0], areaStyle: { opacity: 0.18 }, lineStyle: { width: 1.5 } },
      // colour 9 wraps round the eight
      { name: 'Busiest moment', color: LIGHT_PALETTE.series[1], lineStyle: { type: 'dashed' } },
    ]);
    expect(dig(option, 'series', 1, 'areaStyle')).toBeUndefined();
    expect(dig(option, 'legend', 'type')).toBe('scroll');
    expect(dig(option, 'grid', 'top')).toBe(30);
    expect(dig(option, 'yAxis')).toMatchObject({ min: 0, max: 100, interval: 25 });
    expect(dig(option, 'xAxis')).toMatchObject({ type: 'time', min: FROM, max: NOW });
  });

  it('has no legend for one line, a free top, and each line in its own colour when none is given', () => {
    chart({ lines: [{ name: 'In use', points: [] }], height: 130, unit: 'bytes' });
    const { option } = lastChart();
    expect(dig(option, 'legend')).toEqual({ show: false });
    expect(dig(option, 'grid', 'top')).toBe(10);
    expect(dig(option, 'yAxis', 'max')).toBeUndefined();
    expect(dig(option, 'yAxis', 'splitNumber')).toBe(4);
    expect(dig(option, 'series', 0, 'color')).toBe(LIGHT_PALETTE.series[0]);
    expect(callIt(dig(option, 'yAxis', 'axisLabel', 'formatter'), 2048)).toBe('2.0 KB');
    expect(callIt(dig(option, 'xAxis', 'axisLabel', 'formatter'), NOW)).toBe(timeLabel(NOW, NOW - FROM));
    const plain = mount(TimeChart, { props: { lines: [{ name: 'x', points: [] }], from: FROM, to: NOW, unit: 'count', palette: { ...LIGHT_PALETTE, series: [] }, label: 'x' } });
    expect(dig(lastChart().option, 'series', 0, 'color')).toBe(LIGHT_PALETTE.text);
    plain.unmount();
  });

  it('gives every series\' value at the hovered time in the chart\'s unit, its words made safe', () => {
    chart();
    const formatter = dig(lastChart().option, 'tooltip', 'formatter');
    const html = callIt(formatter, [
      { value: [NOW, 42.4], seriesName: 'CPU <all>', color: '#123456' },
      { value: [NOW, null], seriesName: 'B & C', color: 7 },
    ]);
    expect(html).toContain(`>${timeLabel(NOW, NOW - FROM, true)}</div>`);
    expect(html).toContain('background:#123456');
    expect(html).toContain('CPU &lt;all&gt;: <b>42%</b>');
    expect(html).toContain('B &amp; C: <b>–</b>');
    // one series alone, and one with no point, give no time
    expect(callIt(formatter, { value: 'none', seriesName: 'Solo' })).toBe('<div style="font-weight:600;margin-bottom:2px"></div><div><span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:"></span>Solo: <b>–</b></div>');
  });

  it('draws again on a new palette, sets new data in place, follows its box\'s width, and lets go when unmounted', async () => {
    const view = chart();
    expect(drawn.charts).toHaveLength(1);
    await view.setProps({ lines: [lines[0] ?? { name: '', points: [] }] });
    const first = drawn.charts[0];
    expect(first?.merges.at(-1)).toEqual({ notMerge: true });
    expect(dig(first?.options.at(-1), 'series')).toHaveLength(1);
    await view.setProps({ palette: { ...LIGHT_PALETTE, dark: true } });
    expect(first?.disposed).toBe(1);
    expect(drawn.charts).toHaveLength(2);
    expect(boxes[0]?.observed).toBe(1);
    boxes[0]?.fire();
    expect(drawn.charts[1]?.resized).toBe(1);
    view.unmount();
    expect(boxes[0]?.disconnected).toBe(1);
    expect(drawn.charts[1]?.disposed).toBe(1);
  });

  it('draws without following its width where the browser has no ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const view = chart();
    expect(drawn.charts).toHaveLength(1);
    expect(boxes).toHaveLength(0);
    view.unmount();
  });
});

describe('the per-core heatmap', () => {
  const FROM = NOW - 4_800_000;
  const heat = (cores: readonly number[], columns = 48, palette = LIGHT_PALETTE) => mount(CoreHeatmap, {
    props: { cells: [[0, 0, 55], [1, 0, null]], cores, columns, from: FROM, to: NOW, palette },
  });

  it('grows with the cores between its floor and ceiling, labels them, and thins the labels past sixteen', () => {
    expect(heat([3, 7]).attributes('style')).toContain('height: 120px');
    const two = lastChart().option;
    expect(dig(two, 'yAxis', 'data')).toEqual(['#3', '#7']);
    expect(dig(two, 'yAxis', 'axisLabel', 'interval')).toBe(0);
    expect(dig(two, 'xAxis', 'data')).toHaveLength(48);
    expect(heat(Array.from({ length: 20 }, (_, i) => i)).attributes('style')).toContain('height: 290px');
    expect(heat(Array.from({ length: 40 }, (_, i) => i)).attributes('style')).toContain('height: 360px');
    expect(dig(lastChart().option, 'yAxis', 'axisLabel', 'interval')).toBe(2);
  });

  it('colours from the grid to the accent, empty cells as no value, and says each cell\'s use', () => {
    heat([3, 7], 2);
    const option = lastChart().option;
    expect(dig(option, 'visualMap', 'inRange', 'color')).toEqual([LIGHT_PALETTE.grid, LIGHT_PALETTE.series[0]]);
    expect(dig(option, 'series', 0, 'data')).toEqual([[0, 0, 55], [1, 0, '-']]);
    expect(dig(option, 'series', 0, 'itemStyle', 'borderColor')).toBe(LIGHT_PALETTE.surface);
    const formatter = dig(option, 'tooltip', 'formatter');
    const span = NOW - FROM;
    expect(callIt(formatter, { value: [1, 1, 55] })).toBe(`Core 7 · ${timeLabel(FROM + span / 2, span, true)}: <b>55%</b>`);
    expect(callIt(formatter, { value: [0, 0, '-'] })).toBe(`Core 3 · ${timeLabel(FROM, span, true)}: <b>nothing recorded</b>`);
    // a row past the cores says its number
    expect(callIt(formatter, { value: [0, 9, 1] })).toContain('Core 9 ·');
    expect(callIt(formatter, 'nothing')).toContain('Core NaN');
  });

  it('uses the text colour with no series colours, and draws again on a new palette or new cells', async () => {
    const view = heat([0], 0, { ...LIGHT_PALETTE, series: [] });
    expect(dig(lastChart().option, 'visualMap', 'inRange', 'color')).toEqual([LIGHT_PALETTE.grid, LIGHT_PALETTE.text]);
    await view.setProps({ cells: [] });
    expect(drawn.charts[0]?.merges.at(-1)).toEqual({ notMerge: true });
    await view.setProps({ palette: LIGHT_PALETTE });
    expect(drawn.charts).toHaveLength(2);
    boxes[0]?.fire();
    expect(drawn.charts[1]?.resized).toBe(1);
    view.unmount();
    expect(drawn.charts[1]?.disposed).toBe(1);
  });
});

const ReadAsked = z.object({ fn: z.string(), args: z.record(z.string(), z.unknown()), on: z.string().optional() });

/** What the fake machine answers; a test changes it as it goes. */
interface Machine {
  recording: boolean;
  series: Record<string, unknown>;
  sample: Record<string, unknown> | null;
  recent: Array<Record<string, unknown>>;
  machine: Record<string, unknown>;
  fail: Partial<Record<'list' | 'read' | 'now' | 'processes', string>>;
}

function machineAnswers(m: Machine): Record<string, HubAnswer> {
  return {
    readFn: (body) => {
      const asked = ReadAsked.parse(body);
      const short = asked.fn === 'fs/metrics_list' ? 'list' : asked.fn === 'fs/metrics_read' ? 'read' : asked.fn === 'fs/machine_now' ? 'now' : 'processes';
      const fail = m.fail[short];
      if (fail !== undefined) { return new Error(fail); }
      switch (short) {
        case 'list': return { recording: m.recording, machine: m.machine, syncEvery: 60_000, metrics: [] };
        case 'read': return { step: 60, from: iso(NOW - 60_000), to: iso(NOW), series: m.series };
        case 'now': return { recording: m.recording, machine: m.machine, sample: m.sample, recent: m.recent };
        case 'processes': return PROCESSES;
      }
    },
  };
}

function machine(more: Partial<Machine> = {}): Machine {
  return { recording: true, series: fullSeries(), sample: sample(), recent: [], machine: MACHINE, fail: {}, ...more };
}

/** The series a time chart was last given, as the tab draws them. */
const DrawnSeries = z.array(z.object({ name: z.string(), data: z.array(z.tuple([z.number(), z.number().nullable()])), lineStyle: z.object({ type: z.string().optional() }) }));

/** The charts on the page now (of a class: `chart` or `heat`): each one's box and its latest option. */
function shownCharts(kind: 'chart' | 'heat'): Array<{ el: HTMLElement; option: unknown }> {
  return drawn.charts.flatMap((chart) => (chart.disposed === 0 && chart.el instanceof HTMLElement && chart.el.classList.contains(kind) && chart.el.isConnected ? [{ el: chart.el, option: chart.options.at(-1) }] : []));
}

async function metricsTab(m: Machine, options: { role?: 'admin' | 'member'; online?: boolean; query?: Record<string, string> } = {}) {
  const { hub, calls } = fakeHub(machineAnswers(m));
  const made = fakeHost({ hub, role: options.role ?? 'member', query: options.query ?? {} });
  const view = mount(MachineMetrics, { props: { host: made.host, instance: 'studio', online: options.online ?? true }, attachTo: document.body });
  await flushPromises();
  const reads = () => calls.filter((call) => call.name === 'readFn').map((call) => ReadAsked.parse(call.body));
  const charts = () => shownCharts('chart').map(({ el, option }) => ({
    label: el.getAttribute('aria-label') ?? '', height: el.style.height, yMax: dig(option, 'yAxis', 'max'),
    lines: DrawnSeries.parse(dig(option, 'series')).map((line) => ({ name: line.name, points: line.data, dashed: line.lineStyle.type === 'dashed' })),
  }));
  const tiles = () => view.findAll('.tile').map((tile) => [tile.get('.tile-label').text(), tile.get('.tile-value').text(), tile.get('.tile-sub').text()]);
  return { view, made, reads, charts, tiles };
}

describe('the Metrics tab', () => {
  it('draws the tiles from the latest sample: CPU, memory, the GPU, network across adapters, disk and processes', async () => {
    const { view, tiles } = await metricsTab(machine());
    expect(tiles()).toEqual([
      ['CPU', '42%', '2 of 4 cores over half busy'],
      ['Memory', '16 GB', 'of 64 GB · 25%'],
      ['GPU', '37%', '2.0 GB of 16 GB · 52 °C · 61 W'],
      ['Network', '↓ 2.0 KB/s', '↑ 512 B/s'],
      ['Disk', '2.0 MB/s', 'read 1.0 MB/s · write 1.0 MB/s'],
      ['Processes', '312', 'running'],
    ]);
    // the meters: CPU, memory and the GPU; the network, disk and processes have none
    expect(view.findAll('.tile-meter > span').map((bar) => bar.attributes('style'))).toEqual(['width: 42.0%;', 'width: 25.0%;', 'width: 37.0%;']);
    expect(view.get('.machine-line').text()).toBe('studio · AMD Ryzen 9 7950X · 4 cores · 64 GB memory · up 1d 1h');
    expect(view.text()).toContain('over the last day');
    expect(view.text()).not.toContain('live');
  });

  it('names each GPU when there are several, leaves out what a GPU or the sample lacks, and the platform stands in for a missing CPU model', async () => {
    const gpus = [
      { index: 0, name: 'iGPU', source: 'windows', use: 150, memUsed: 2 * GB, memTotal: null, temp: null, power: null },
      { index: 1, name: 'RTX', source: 'nvidia', use: 10, memUsed: GB, memTotal: 8 * GB, temp: 40, power: null },
    ];
    const s = sample({ network: [], disk: null, processes: null, drives: [] });
    const { view, tiles, charts } = await metricsTab(machine({
      sample: { ...s, gpus },
      machine: { ...MACHINE, cpuModel: '' },
      series: { cpu: series([1, 2]), 'gpu.0.use': series([1, 2]), 'gpu.1.use': series([3, 4]), 'gpu.3.use': series([5, 6]), 'gpu.1.temp': series([40, 41], 'celsius'), 'gpu.0.power': series([null, null], 'watts') },
    }));
    expect(tiles().map((tile) => tile.slice(0, 1).concat(tile.slice(2)))).toEqual([
      ['CPU', '2 of 4 cores over half busy'], ['Memory', 'of 64 GB · 25%'], ['GPU 0', '2.0 GB in use'], ['GPU 1', '1.0 GB of 8.0 GB · 40 °C'],
    ]);
    // a use over 100% fills its meter, no more
    expect(view.findAll('.tile-meter > span')[2]?.attributes('style')).toBe('width: 100.0%;');
    expect(view.get('.machine-line').text()).toContain('studio · win32 · 4 cores');
    expect(view.get('[data-testid="card-gpu"] header').text()).toContain('Use of each GPU');
    const byLabel = Object.fromEntries(charts().map((chart) => [chart.label, chart]));
    expect(byLabel['GPU use over time']?.lines.map((line) => line.name)).toEqual(['iGPU', 'RTX', 'GPU 3']);
    expect(byLabel['GPU temperature over time']?.lines.map((line) => line.name)).toEqual(['iGPU temperature', 'RTX temperature', 'GPU 3 temperature']);
    // a temperature but no power: the one chart is full height
    expect(byLabel['GPU temperature over time']?.height).toBe('180px');
    expect(byLabel['GPU power over time']).toBeUndefined();
    for (const card of ['cores', 'net', 'disk', 'drives']) { expect(view.find(`[data-testid="card-${card}"]`).exists()).toBe(false); }
  });

  it('draws one GPU by its name, its temperature and power side by side, the network per adapter and memory against the machine\'s', async () => {
    const { view, charts } = await metricsTab(machine({
      series: { ...fullSeries(), 'net.Realtek(TM) PCIe 2.5GbE Family Controller #2.rx': series([5, 6], 'bytes/s'), 'net.Realtek(TM) PCIe 2.5GbE Family Controller #2.tx': series([0, 0], 'bytes/s') },
    }));
    expect(view.get('[data-testid="card-gpu"] header').text()).toContain('NVIDIA GeForce RTX 4080');
    expect(view.get('[data-testid="card-memory"] header').text()).toContain('In use, of 64 GB');
    expect(view.get('[data-testid="card-cpu"] header').text()).toContain('average and busiest moment');
    const byLabel = Object.fromEntries(charts().map((chart) => [chart.label, chart]));
    expect(byLabel['CPU use over time']?.lines.map((line) => line.name)).toEqual(['Average', 'Busiest moment']);
    expect(byLabel['CPU use over time']?.lines[1]?.points).toEqual([[NOW - 60_000, 20], [NOW, 30]]);
    expect(byLabel['Memory in use over time']?.yMax).toBe(64 * GB);
    expect(byLabel['GPU use over time']?.lines.map((line) => line.name)).toEqual(['Use']);
    expect([byLabel['GPU temperature over time']?.height, byLabel['GPU power over time']?.height]).toEqual(['130px', '130px']);
    expect(byLabel['GPU power over time']?.lines.map((line) => line.name)).toEqual(['Power']);
    expect(byLabel['Network traffic over time']?.lines.map((line) => [line.name, line.dashed])).toEqual([
      ['Ethernet ↓', false], ['Ethernet ↑', true], ['Realtek PCIe 2.5GbE Family … ↓', false], ['Realtek PCIe 2.5GbE Family … ↑', true],
    ]);
    expect(byLabel['Disk activity over time']?.lines.map((line) => line.name)).toEqual(['Read', 'Write']);
    expect(shownCharts('heat').map(({ option }) => dig(option, 'yAxis', 'data'))).toEqual([['#0', '#1']]);
  });

  it('marks drives filling up, and reads each one\'s use out', async () => {
    const drives = [{ name: 'C:', total: 100 * GB, free: 50 * GB }, { name: 'D:', total: 100 * GB, free: 15 * GB }, { name: 'E:', total: 100 * GB, free: 5 * GB }, { name: 'X:', total: 0, free: 0 }];
    const { view } = await metricsTab(machine({ sample: sample({ drives }) }));
    const meters = view.findAll('[data-testid="card-drives"] .meter');
    expect(meters.map((meter) => meter.classes().filter((name) => name !== 'meter'))).toEqual([[], ['warn'], ['danger'], []]);
    expect(meters.map((meter) => meter.attributes('aria-valuenow'))).toEqual(['50', '85', '95', '0']);
    expect(meters[1]?.attributes('aria-label')).toBe('D: used');
    expect(view.get('[data-testid="card-drives"] li').text()).toContain('50 GB of 100 GB · 50 GB free');
  });

  it('says an offline machine\'s charts show what it recorded until it went', async () => {
    const { view } = await metricsTab(machine(), { online: false });
    expect(view.get('[data-part="Banner"]').text()).toBe('studio is offline: the charts show what it recorded until it went.');
  });

  it('shows what a machine that stopped recording recorded before, and asks no live sample of it', async () => {
    const { view, reads } = await metricsTab(machine({ recording: false, sample: null, machine: { ...MACHINE, hostname: 'big-studio' } }), { online: false });
    const banner = view.get('[data-testid="metrics-off"]');
    expect(banner.text()).toContain('big-studio doesn\'t record its metrics.');
    expect(banner.text()).toContain('What it recorded before is shown below.');
    // not recording outranks offline
    expect(view.text()).not.toContain('is offline');
    expect(view.find('[data-testid="card-cpu"]').exists()).toBe(true);
    expect(view.find('[data-testid="metrics-tiles"]').exists()).toBe(false);
    expect(reads().map((read) => read.fn)).toEqual(['fs/metrics_list', 'fs/metrics_read']);
  });

  it('says nothing was recorded yet, by whether it records', async () => {
    const empty = { cpu: series([null, null]) };
    const recording = await metricsTab(machine({ series: empty }));
    expect(recording.view.get('[data-part="Empty"]').attributes()).toMatchObject({ title: 'Nothing recorded yet', body: 'The first samples are a few seconds away; the charts fill in as they come.' });
    expect(recording.view.find('[data-part="Button"]').exists()).toBe(false);
    recording.view.unmount();
    const off = await metricsTab(machine({ series: {}, recording: false, sample: null }));
    expect(off.view.get('[data-part="Empty"]').attributes('body')).toBe('Once recording is on, the charts fill in here.');
    expect(off.view.get('[data-testid="metrics-off"]').text()).not.toContain('What it recorded before');
  });

  it('on the last hour draws the live seconds after the stored points, asks for those since the last one, and drops the busiest moment', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const m = machine({ recent: [sample({ at: NOW + 1000, cpu: { total: 70, cores: [70] } }), sample({ at: NOW + 2000, cpu: { total: 80, cores: [80] } })] });
    const { view, reads, charts } = await metricsTab(m, { query: { range: '1h' } });
    expect(view.get('.over').text()).toBe('over the last hour · live');
    expect(view.get('[data-testid="card-cpu"] header').text()).toBe('CPUAll cores: average');
    const cpu = charts().find((chart) => chart.label === 'CPU use over time');
    expect(cpu?.lines.map((line) => line.name)).toEqual(['Average']);
    expect(cpu?.lines[0]?.points).toEqual([[NOW - 60_000, 10], [NOW, 20], [NOW + 1000, 70], [NOW + 2000, 80]]);
    expect(reads().find((read) => read.fn === 'fs/machine_now')?.args).toEqual({ watch: true });
    m.recent = [sample({ at: NOW + 3000, cpu: { total: 90, cores: [90] } })];
    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(reads().filter((read) => read.fn === 'fs/machine_now').at(-1)?.args).toEqual({ watch: true, since: iso(NOW + 2000) });
    expect(charts().find((chart) => chart.label === 'CPU use over time')?.lines[0]?.points.at(-1)).toEqual([NOW + 3000, 90]);
    view.unmount();
  });

  it('asks for the samples since the latest one on other ranges, without drawing them', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const m = machine({ recent: [sample({ at: NOW + 1000 })] });
    const { view, reads, charts } = await metricsTab(m);
    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(reads().filter((read) => read.fn === 'fs/machine_now').at(-1)?.args).toEqual({ watch: true, since: iso(NOW) });
    expect(charts().find((chart) => chart.label === 'CPU use over time')?.lines[0]?.points).toEqual([[NOW - 60_000, 10], [NOW, 20]]);
    view.unmount();
  });

  it('reads again on its timers only while in view, recording and not failed, keeping a failed timed read quiet', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const m = machine();
    const { view, reads } = await metricsTab(m, { role: 'admin' });
    const count = (fn: string) => reads().filter((read) => read.fn === fn).length;
    expect([count('fs/metrics_list'), count('fs/metrics_read'), count('fs/machine_now'), count('fs/processes')]).toEqual([1, 1, 1, 1]);
    vi.advanceTimersByTime(30_000);
    await flushPromises();
    // 15 samples, 6 process lists, and the charts and list once
    expect([count('fs/metrics_list'), count('fs/metrics_read'), count('fs/machine_now'), count('fs/processes')]).toEqual([2, 2, 16, 7]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    vi.advanceTimersByTime(30_000);
    await flushPromises();
    expect(count('fs/machine_now')).toBe(16);
    Reflect.deleteProperty(document, 'visibilityState');
    m.fail.now = 'the machine is busy';
    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(count('fs/machine_now')).toBe(17);
    expect(view.text()).not.toContain('the machine is busy');
    view.unmount();
    vi.advanceTimersByTime(30_000);
    expect(count('fs/machine_now')).toBe(17);
  });

  it('asks nothing on its timers of a machine that doesn\'t record', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { view, reads } = await metricsTab(machine({ recording: false, sample: null }), { role: 'admin' });
    const before = reads().length;
    vi.advanceTimersByTime(60_000);
    await flushPromises();
    expect(reads()).toHaveLength(before);
    // nor the processes, even for an admin
    expect(reads().some((read) => read.fn === 'fs/processes')).toBe(false);
    expect(view.find('[data-testid="card-processes"]').exists()).toBe(false);
    view.unmount();
  });

  it('sorts the processes by name and PID, says which way, and turns it round on a second click', async () => {
    const { view } = await metricsTab(machine(), { role: 'admin' });
    const card = () => view.get('[data-testid="card-processes"]');
    const names = () => card().findAll('tbody td.name').map((cell) => cell.text());
    const sorts = () => card().findAll('th').map((th) => th.attributes('aria-sort'));
    expect(card().get('header').text()).toContain('312 running · CPU is % of one core');
    expect(sorts()).toEqual(['none', 'none', 'descending', 'none']);
    expect(card().findAll('tbody tr')[0]?.text()).toBe('node788%381 MB');
    const header = (text: string) => card().findAll('th button').find((button) => button.text() === text);
    await header('Process')?.trigger('click');
    expect(names()).toEqual(['chrome', 'Code', 'node']);
    expect(sorts()).toEqual(['ascending', 'none', 'none', 'none']);
    await header('Process')?.trigger('click');
    expect(names()).toEqual(['node', 'Code', 'chrome']);
    await header('PID')?.trigger('click');
    expect(names()).toEqual(['node', 'Code', 'chrome']);
    expect(sorts()[1]).toBe('descending');
    await card().get('[data-testid="sort-cpu"]').trigger('click');
    expect(names()).toEqual(['node', 'chrome', 'Code']);
  });

  it('says why the processes could not be read, keeping the rest of the tab', async () => {
    const { view } = await metricsTab(machine({ fail: { processes: 'top is busy' } }), { role: 'admin' });
    expect(view.get('[data-testid="card-processes"] .note').text()).toContain('top is busy');
    expect(view.find('[data-testid="card-processes"] table').exists()).toBe(false);
    expect(view.find('[data-testid="metrics-tiles"]').exists()).toBe(true);
  });

  it('says why a machine could not be read, and reads it all again on Refresh', async () => {
    const failing = await metricsTab(machine({ fail: { list: 'studio went away' } }));
    expect(failing.view.get('[data-part="LoadState"]').text()).toContain('studio went away');
    failing.view.unmount();
    const m = machine();
    const { view, reads } = await metricsTab(m);
    const before = reads().filter((read) => read.fn === 'fs/metrics_list').length;
    await view.get('[data-part="Button"]').trigger('click');
    await flushPromises();
    expect(reads().filter((read) => read.fn === 'fs/metrics_list')).toHaveLength(before + 1);
  });

  it('says the charts could not be read on a new range, and reads another machine afresh', async () => {
    const m = machine();
    const { view, made, reads } = await metricsTab(m);
    m.fail.read = 'the charts are gone';
    await view.findAll('[data-testid="metrics-ranges"] button').find((button) => button.text() === '7d')?.trigger('click');
    expect(made.query['range']).toBe('7d');
    await flushPromises();
    expect(view.get('[data-part="LoadState"]').text()).toContain('the charts are gone');
    // the day is the default, so it leaves the URL
    m.fail = {};
    await view.setProps({ instance: 'laptop' });
    await flushPromises();
    expect(reads().at(-1)?.on).toBe('laptop');
    expect(view.find('[data-testid="card-cpu"]').exists()).toBe(true);
    const day = view.findAll('[data-testid="metrics-ranges"] button').find((button) => button.text() === '1d');
    expect(day?.attributes('aria-pressed')).toBe('false');
    await day?.trigger('click');
    expect(made.query['range']).toBeUndefined();
    expect(day?.attributes('aria-pressed')).toBe('true');
  });
});

/** A picker stand-in that lists its choices as buttons, each picking itself. */
const ChoiceSelect: FunctionalComponent<SelectProps, { 'update:modelValue': [value: string] }> = (props, { emit }) => h('div', { 'data-testid': 'machines-select', 'data-value': props.modelValue },
  props.options.map((choice: SelectChoice) => h('button', { type: 'button', class: 'choice', onClick: () => { emit('update:modelValue', choice.value); } }, choice.label)));
// declared, so the page's `model-value` reaches it as `modelValue`
ChoiceSelect.props = ['modelValue', 'options'];

describe('the Machines picker', () => {
  const runtime = new ClientRuntime({
    online: () => true, act: () => Promise.reject(new Error('no actions here')), invoke: () => Promise.reject(new Error('no runs here')),
    submit: () => Promise.reject(new Error('no forms here')), follow: () => Promise.reject(new Error('no deliveries here')),
  });
  runtime.register(fsClient);
  const INSTANCES = [
    { instance: 'studio', description: '', online: true, version: '0.2.0' }, { instance: 'desk', description: '', online: true, version: '0.2.0' },
    { instance: 'old', description: 'An older fs', online: true, version: '0.1.0' }, { instance: 'laptop', description: '', online: false, version: '0.2.0' },
  ];

  function page(answers: Record<string, HubAnswer>, query: Record<string, string> = {}) {
    const { hub, calls } = fakeHub(answers);
    const made = fakeHost({ hub, query });
    const components: SharedComponents = { ...made.host.components, Select: ChoiceSelect };
    const host = { ...made.host, components };
    const found = runtime.pageView('fs', MACHINES_PAGE, { path: [], host });
    if (found === undefined) { throw new Error('the fs build has no Machines page'); }
    const view = mount(found.component, { props: found.props, global: { provide: { [PAGE_HOST]: host }, stubs: { TimeChart: true, CoreHeatmap: true } }, attachTo: document.body });
    return { view, made, calls };
  }

  const fleet = (): Record<string, HubAnswer> => ({
    systemInstances: () => INSTANCES,
    readFn: (body) => {
      const asked = ReadAsked.parse(body);
      if (asked.on === 'old') { return new Error('no fs/metrics_list here'); }
      if (asked.fn === 'fs/metrics_list') { return { recording: asked.on === 'studio', machine: { ...MACHINE, hostname: asked.on ?? '' }, syncEvery: 60_000, metrics: [] }; }
      if (asked.fn === 'fs/metrics_read') { return { step: 60, from: iso(NOW), to: iso(NOW), series: {} }; }
      return { recording: false, machine: MACHINE, sample: null, recent: [] };
    },
  });

  it('says of each machine whether it is online and records, leaving it unsaid where that could not be read', async () => {
    const { view } = page(fleet());
    await flushPromises();
    expect(view.findAll('.choice').map((choice) => choice.text())).toEqual(['studio (online, recording)', 'desk (online, not recording)', 'old (online)', 'laptop (offline)']);
    expect(view.get('[data-testid="machines-select"]').attributes('data-value')).toBe('studio');
    view.unmount();
  });

  it('picks a machine into the URL, shows it offline and not recording, and goes back to Metrics from Files', async () => {
    const { view, made } = page(fleet(), { tab: 'files' });
    await flushPromises();
    expect(view.find('[data-testid="machine-files"]').exists()).toBe(true);
    await view.findAll('.choice').find((choice) => choice.text().startsWith('desk'))?.trigger('click');
    expect(made.query['on']).toBe('desk');
    await flushPromises();
    expect(view.get('.state').text()).toContain('Not recording');
    await view.findAll('.choice').find((choice) => choice.text().startsWith('laptop'))?.trigger('click');
    await flushPromises();
    expect(view.get('.state').text()).toBe('Offline');
    await view.findAll('[role="tab"]').find((tab) => tab.text() === 'Metrics')?.trigger('click');
    expect(made.query['tab']).toBeUndefined();
    await flushPromises();
    expect(view.find('[data-testid="machine-metrics"]').exists()).toBe(true);
    expect(view.get('[data-testid="machines-tabs"] [aria-selected="true"]').attributes('tabindex')).toBe('0');
    view.unmount();
  });

  it('picks the first machine when none is online, and says why the machines could not be read', async () => {
    const offline = page({ systemInstances: () => [{ instance: 'laptop', description: '', online: false, version: '0.2.0' }], readFn: () => new Error('not online') });
    await flushPromises();
    expect(offline.view.get('[data-testid="machines-select"]').attributes('data-value')).toBe('laptop');
    // the picker asks nothing of an offline machine: the one list read is the Metrics tab's own
    expect(offline.calls.filter((call) => call.name === 'readFn' && ReadAsked.parse(call.body).fn === 'fs/metrics_list')).toHaveLength(1);
    expect(offline.view.get('[data-testid="machine-metrics"]').text()).toContain('not online');
    offline.view.unmount();
    const failing = page({ systemInstances: () => new Error('the hub is down') });
    await flushPromises();
    expect(failing.view.get('[data-part="LoadState"]').text()).toContain('the hub is down');
    failing.view.unmount();
  });
});

describe('the Files tab around its panes', () => {
  function filesTab(options: { online?: boolean; query?: Record<string, string> } = {}) {
    const api = new FakeFilesApi();
    let live: (() => void) | undefined;
    const host = { ...filesHost(undefined, options.query ?? {}), live: (refresh: () => void) => { live = refresh; } };
    const view = mount(MachineFiles, { props: { instance: 'desk', host, api, online: options.online ?? true }, attachTo: document.body });
    return { api, host, view, live: () => { live?.(); } };
  }

  it('says an offline machine\'s files can\'t be read, instead of the panes', async () => {
    const { view } = filesTab({ online: false });
    await flushPromises();
    expect(view.get('[data-ui="Banner"]').text()).toBe('desk isn\'t connected now, so its files can\'t be read. They show again once it is back.');
    expect(view.find('.body').exists()).toBe(false);
  });

  it('opens quick open on Ctrl+P or Cmd+P, not on P alone, closes it on a pick, and stops listening when unmounted', async () => {
    const { view, host } = filesTab();
    await flushPromises();
    const quick = () => view.find('.quick').exists();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
    await nextTick();
    expect(quick()).toBe(false);
    const ctrl = new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, cancelable: true });
    window.dispatchEvent(ctrl);
    await nextTick();
    expect(quick()).toBe(true);
    expect(ctrl.defaultPrevented).toBe(true);
    await flushPromises();
    // picking a file closes it and opens the file
    await view.get('.quick .match').trigger('click');
    expect(quick()).toBe(false);
    expect(host.query.get(QUERY.open)).toBe('app/README.md');
    view.unmount();
    const mac = filesTab();
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', metaKey: true }));
    await nextTick();
    expect(mac.view.find('.quick').exists()).toBe(true);
    mac.view.unmount();
    // the unmounted tab no longer listens: nothing throws, nothing opens
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }));
    expect(document.querySelector('.quick')).toBeNull();
  });

  it('switches between its views in the URL, and looks for changes on its timer only while browsing', async () => {
    const { view, host, api, live } = filesTab();
    await flushPromises();
    const versions = vi.spyOn(api, 'versions');
    live();
    expect(versions).toHaveBeenCalledTimes(1);
    const tabs = () => view.findAll('.views [role="tab"]');
    expect(tabs().map((tab) => tab.text())).toEqual(['Files', 'Changes', 'History', 'Search']);
    await tabs()[2]?.trigger('click');
    expect(host.query.get(QUERY.view)).toBe('history');
    expect(view.find('section.history').exists()).toBe(true);
    expect(view.find('nav.tree').exists()).toBe(false);
    expect(tabs()[2]?.attributes('aria-selected')).toBe('true');
    live();
    expect(versions).toHaveBeenCalledTimes(1);
    await tabs()[3]?.trigger('click');
    expect(view.find('section.search').exists()).toBe(true);
    await tabs()[0]?.trigger('click');
    expect(view.find('nav.tree').exists()).toBe(true);
    view.unmount();
  });

  it('loads the Changes view afresh on Refresh', async () => {
    const { view, api } = filesTab({ query: { [QUERY.view]: 'changes' } });
    await flushPromises();
    const status = vi.spyOn(api, 'status');
    expect(view.find('section.changes').exists()).toBe(true);
    await view.findAll('[data-ui="Button"]').find((button) => button.text() === 'Refresh')?.trigger('click');
    await flushPromises();
    // the remounted view asks the machine for its changes again
    expect(status).toHaveBeenCalledTimes(1);
    expect(view.find('section.changes').exists()).toBe(true);
    view.unmount();
  });

  it('on a narrow screen hides the tree, the shortcut and the Refresh word, and shows them once it widens', async () => {
    const media = new FakeMedia('(min-width: 900px)', false);
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const { view } = filesTab();
    await flushPromises();
    expect(view.find('nav.tree').exists()).toBe(false);
    expect(view.find('.kbd').exists()).toBe(false);
    expect(view.findAll('[data-ui="Button"]').map((button) => button.text())).toEqual(['Go to file', '']);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    await nextTick();
    expect(view.find('nav.tree').exists()).toBe(true);
    expect(view.get('.kbd').text()).toBe('Ctrl P');
    view.unmount();
  });
});
