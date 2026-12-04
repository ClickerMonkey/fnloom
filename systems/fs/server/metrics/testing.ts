/**
 * Test seams for machine metrics: an OS whose outputs the test sets (every command it was asked recorded), and timers
 * the test runs by hand. Used by the `*.test.ts` files only.
 */
import { POWERSHELL_SCRIPT, type Timer, type Timers } from './collector.ts';
import type { Asker, CoreTimes, MachineOs, Running } from './os.ts';

/** Timers the test runs by hand on a fake clock: `due()` runs whatever is due at the clock's time. */
export class FakeTimers implements Timers {
  readonly #timers: { run: () => void; at: number; done: boolean }[] = [];
  readonly #clock: { now: number };

  constructor(clock: { now: number }) {
    this.#clock = clock;
  }

  set(run: () => void, ms: number): Timer {
    const timer = { run, at: this.#clock.now + ms, done: false };
    this.#timers.push(timer);
    return { cancel: () => { timer.done = true; } };
  }

  /** The waits of the timers still pending, in ms from now. */
  pending(): number[] {
    return this.#timers.filter((t) => !t.done).map((t) => t.at - this.#clock.now);
  }

  /** Run every timer due by now, once each. */
  due(): void {
    for (const timer of this.#timers.filter((t) => !t.done && t.at <= this.#clock.now)) {
      timer.done = true;
      timer.run();
    }
  }
}

/** A fake OS: its outputs set by the test, every command it was asked recorded. */
export class FakeOs implements MachineOs {
  readonly hostnameValue = 'studio';
  readonly asked: string[] = [];
  readonly streams = new Map<string, (line: string) => void>();
  readonly files = new Map<string, string>();
  readonly folders = new Map<string, string[]>();
  readonly outputs = new Map<string, string>();
  readonly answers = new Map<string, string[]>();
  readonly spaces = new Map<string, { total: number; free: number }>();
  cores: CoreTimes[] = [{ user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }, { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }];
  free = 4e9;
  started = 0;
  stopped = 0;

  readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    this.platform = platform;
  }
  hostname(): string { return this.hostnameValue; }
  cpuModel(): string { return 'Test CPU'; }
  cpus(): CoreTimes[] { return this.cores; }
  memory(): { total: number; free: number } { return { total: 16e9, free: this.free }; }
  uptime(): number { return 3600; }
  readText(path: string): string | undefined { return this.files.get(path); }
  list(path: string): string[] { return this.folders.get(path) ?? []; }
  space(path: string): Promise<{ total: number; free: number } | undefined> { return Promise.resolve(this.spaces.get(path)); }
  run(file: string, args: readonly string[]): Promise<string> {
    this.asked.push([file, ...args].join(' '));
    return Promise.resolve(this.outputs.get(file) ?? '');
  }

  stream(file: string, _args: readonly string[], onLine: (line: string) => void): Running | undefined {
    this.started += 1;
    this.streams.set(file, onLine);
    return { stop: () => { this.stopped += 1; } };
  }

  powershell(script: string): Asker | undefined {
    if (script !== POWERSHELL_SCRIPT) { throw new Error('an unknown PowerShell script'); }
    return { ask: (line) => { this.asked.push(`ps:${line}`); return Promise.resolve(this.answers.get(line) ?? []); }, stop: () => undefined };
  }
}
