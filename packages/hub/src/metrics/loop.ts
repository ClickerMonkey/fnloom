/**
 * How responsive the hub is: the delay of its event loop (`monitorEventLoopDelay`) as percentiles per minute and per
 * hour, and every stretch longer than `FNLOOM_LOOP_HELD` in which the loop ran nothing else, logged as
 * `hub.loop.held` with what was running then. Code that may hold the loop names what it does with `during(label,
 * work)`; a hold lists the labels whose work overlapped it, so a stall reads "convert xlsx", not "it felt slow".
 *
 * Holds are found by a timer that should fire every `TICK` ms: when it fires late by more than the threshold, nothing
 * else could run for that long. The timer is unref'd, so it never keeps a process alive.
 */
import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks';
import type { Logger } from '@ayepi/log';
import type { LoopHold, LoopView, LoopWindow } from '@fnloom/core';

/** How often the hold timer is meant to fire, in milliseconds. */
const TICK = 20;
/** How many recent holds are kept. */
const HOLDS_KEPT = 20;
/** How many minutes of numbers are kept (the hour). */
const MINUTES_KEPT = 60;
/** How many spans of named work are kept to explain holds. */
const SPANS_KEPT = 64;
const MINUTE = 60_000;

/** A stretch of named work: when it started and ended, on `performance.now()`'s clock. */
interface Span {
  readonly label: string;
  readonly start: number;
  end: number | undefined;
}

/** The spans of named work, the recent ones and those still running, shared by the whole process. */
const spans: Span[] = [];

/**
 * Run `work` under a name, so a hold it causes says what it was. Works for synchronous work and for a promise (the
 * name lasts until it settles); never changes what `work` returns or throws.
 */
export function during<T>(label: string, work: () => T): T {
  const span: Span = { label, start: performance.now(), end: undefined };
  spans.push(span);
  if (spans.length > SPANS_KEPT) {
    const ended = spans.findIndex((one) => one.end !== undefined);
    spans.splice(ended < 0 ? 0 : ended, 1);
  }
  const end = (): void => { span.end = performance.now(); };
  try {
    const result = work();
    if (result instanceof Promise) {
      result.then(end, end);
    } else {
      end();
    }
    return result;
  } catch (error) {
    end();
    throw error;
  }
}

/** The labels of named work that overlapped a stretch of time (on `performance.now()`'s clock), each once. */
export function labelsDuring(from: number, to: number): string[] {
  return [...new Set(spans.filter((span) => span.start <= to && (span.end ?? Infinity) >= from).map((span) => span.label))];
}

/** Nanoseconds to milliseconds, to a tenth. */
function ms(nanos: number): number {
  return Number.isFinite(nanos) ? Math.round(nanos / 100_000) / 10 : 0;
}

/** What the watch needs. */
export interface LoopWatchOptions {
  readonly log: Pick<Logger, 'warn'>;
  readonly clock: () => number;
  /** Holds longer than this are logged and kept (`FNLOOM_LOOP_HELD`). */
  readonly threshold: number;
}

/** The hub's event-loop numbers. */
export class LoopWatch {
  readonly #o: LoopWatchOptions;
  #histogram: IntervalHistogram | undefined;
  #windowFrom = 0;
  readonly #minutes: LoopWindow[] = [];
  readonly #held: LoopHold[] = [];
  #ticker: ReturnType<typeof setInterval> | undefined;
  #roller: ReturnType<typeof setInterval> | undefined;
  #last = 0;

  constructor(options: LoopWatchOptions) {
    this.#o = options;
  }

  /** Start measuring (again after a stop). */
  start(): void {
    if (this.#ticker !== undefined) return;
    this.#histogram = monitorEventLoopDelay({ resolution: 10 });
    this.#histogram.enable();
    this.#windowFrom = this.#o.clock();
    this.#last = performance.now();
    this.#ticker = setInterval(() => { this.#tick(); }, TICK);
    this.#ticker.unref();
    this.#roller = setInterval(() => { this.#roll(); }, MINUTE);
    this.#roller.unref();
  }

  stop(): void {
    clearInterval(this.#ticker);
    clearInterval(this.#roller);
    this.#ticker = undefined;
    this.#roller = undefined;
    this.#histogram?.disable();
  }

  /** The numbers as the Workers page shows them. */
  view(): LoopView {
    const current = this.#current();
    const minute = this.#minutes.at(-1) ?? current;
    const all = [...this.#minutes, current];
    const hour: LoopWindow = {
      p50: median(all.map((one) => one.p50)), p99: Math.max(...all.map((one) => one.p99)), max: Math.max(...all.map((one) => one.max)),
      from: all[0]?.from ?? current.from, ms: all.reduce((sum, one) => sum + one.ms, 0),
    };
    return { minute, hour, held: [...this.#held].reverse(), threshold: this.#o.threshold };
  }

  /** The longest hold since `since` (a clock time), in milliseconds; 0 when there was none over the threshold. */
  longestSince(since: number): number {
    return this.#held.filter((hold) => hold.at >= since).reduce((most, hold) => Math.max(most, hold.ms), 0);
  }

  /** The window being measured now. */
  #current(): LoopWindow {
    const histogram = this.#histogram;
    const now = this.#o.clock();
    if (histogram === undefined || histogram.count === 0) return { p50: 0, p99: 0, max: 0, from: this.#windowFrom || now, ms: Math.max(0, now - (this.#windowFrom || now)) };
    return { p50: ms(histogram.percentile(50)), p99: ms(histogram.percentile(99)), max: ms(histogram.max), from: this.#windowFrom, ms: now - this.#windowFrom };
  }

  /** Close the minute: keep its numbers and start a new one. */
  #roll(): void {
    this.#minutes.push(this.#current());
    if (this.#minutes.length > MINUTES_KEPT) this.#minutes.shift();
    this.#histogram?.reset();
    this.#windowFrom = this.#o.clock();
  }

  /** The timer fired: late by more than the threshold means the loop was held that long. */
  #tick(): void {
    const now = performance.now();
    const late = now - this.#last - TICK;
    this.#last = now;
    if (late <= this.#o.threshold) return;
    const hold: LoopHold = { at: this.#o.clock() - Math.round(late), ms: Math.round(late), during: labelsDuring(now - late, now) };
    this.#held.push(hold);
    if (this.#held.length > HOLDS_KEPT) this.#held.shift();
    this.#o.log.warn('hub.loop.held', { ms: hold.ms, during: hold.during.join(', ') || 'unknown' });
  }
}

/** The median of some numbers (0 for none). */
function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] ?? 0 : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}
