/**
 * Live events between hub processes on the same data (an update starting the new version beside the old, a second
 * copy a developer starts, replicas in a cluster). A browser is connected to one hub; what happens on another hub (a run
 * it finishes, a message it streams, a sign-out there) must still reach it.
 *
 * The relay listens to this hub's bus for the events browsers hear (the web relay's `ROUTES`) and for `access.ended`,
 * and publishes them, a batch at a time, on the store's pub/sub channel for the bus (`AyepiPorts.bus`: on SQLite a
 * table every process on the file polls, `FNLOOM_PUBSUB_POLL`; on Postgres the database's). Each batch carries the
 * publishing hub's boot id. Batches from other hubs are republished on this hub's **remote** bus, never on its own
 * bus: only the browser relay (and run waits) listen there, so nothing in this hub acts twice on another hub's work.
 *
 * Events that only matter inside one process stay local, and nothing is gathered while no other hub runs (`active`);
 * streamed text is joined per message in each batch. With no channel (one process: polling off) the relay is off
 * and the hub behaves as it always has.
 */
import type { Logger } from '@ayepi/log';
import { z } from 'zod';
import type { EventBus, HubEventName, HubEvents } from '../bus.ts';
import type { HubPubSub } from '../store/index.ts';
import { MemoryEventBus } from './memory.ts';

/** One batch on the channel. */
const Batch = z.object({ kind: z.literal('fnloom.bus'), boot: z.string(), events: z.array(z.tuple([z.string(), z.unknown()])) });

/** What the relay is made with. */
export interface BusRelayOptions {
  /** This hub's bus. */
  readonly bus: EventBus;
  /** The channel between processes (absent: one process, the relay is off). */
  readonly pubsub: HubPubSub | undefined;
  /** This hub's boot id: its own batches come back to it and are dropped. */
  readonly boot: string;
  /** The events that cross processes. */
  readonly events: readonly HubEventName[];
  readonly log: Logger;
  /** How long events gather before a batch is published (ms; default 50). */
  readonly flushEvery?: number;
  /** Whether another hub shares the data now (default: always): alone, nothing is gathered or published. */
  readonly active?: () => boolean;
}

/** Streamed text events: consecutive ones for the same message are joined in a batch, so a stream is a few writes. */
const STREAMED = new Set<string>(['message.token', 'message.reasoning']);
const Streamed = z.object({ session: z.string(), message: z.string(), text: z.string() });

/** A batch's events with consecutive streamed text for the same message joined into one event. */
export function coalesce(events: ReadonlyArray<[string, unknown]>): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const [event, data] of events) {
    const previous = out.at(-1);
    const now = STREAMED.has(event) ? Streamed.safeParse(data) : undefined;
    const before = previous !== undefined && previous[0] === event && now?.success === true ? Streamed.safeParse(previous[1]) : undefined;
    if (now?.success === true && before?.success === true && before.data.session === now.data.session && before.data.message === now.data.message) {
      out[out.length - 1] = [event, { ...before.data, text: before.data.text + now.data.text }];
      continue;
    }
    out.push([event, data]);
  }
  return out;
}

/** A bus that publishes on one bus and hears two: this hub's own events and those other hubs relayed. */
class MergedBus implements EventBus {
  readonly #local: EventBus;
  readonly #remote: EventBus;

  constructor(local: EventBus, remote: EventBus) {
    this.#local = local;
    this.#remote = remote;
  }

  publish<E extends HubEventName>(event: E, data: HubEvents[E]): void {
    this.#local.publish(event, data);
  }

  subscribe<E extends HubEventName>(event: E, listener: (data: HubEvents[E]) => void | Promise<void>): () => void {
    const stops = [this.#local.subscribe(event, listener), this.#remote.subscribe(event, listener)];
    return () => { for (const stop of stops) stop(); };
  }
}

/** The relay between this hub's bus and the other hubs on the same data. */
export class BusRelay {
  /** Events other hubs published (only listeners that must hear every hub subscribe here). */
  readonly remote: MemoryEventBus;
  /** This hub's events and other hubs' together: what the browser relay listens to. */
  readonly merged: EventBus;
  readonly #options: BusRelayOptions;
  #pending: Array<[string, unknown]> = [];
  #timer: NodeJS.Timeout | undefined;
  #stops: Array<() => void> = [];

  constructor(options: BusRelayOptions) {
    this.#options = options;
    this.remote = new MemoryEventBus((event, error) => { options.log.error('bus.remote.listener.failed', { event }, error); });
    this.merged = new MergedBus(options.bus, this.remote);
  }

  /** Whether events cross processes (there is a channel). */
  get on(): boolean {
    return this.#options.pubsub !== undefined;
  }

  /** Start relaying both ways; returns the stop (which flushes what is waiting). */
  start(): () => void {
    const { pubsub, bus, events, boot, log } = this.#options;
    if (pubsub === undefined || this.#stops.length > 0) return () => { this.stop(); };
    const names = new Set<string>(events);
    const relayed = (name: string): name is HubEventName => names.has(name);
    for (const event of new Set(events)) {
      this.#stops.push(bus.subscribe(event, (data) => { this.#queue(event, data); }));
    }
    this.#stops.push(pubsub.subscribe((message) => {
      let batch: z.infer<typeof Batch>;
      try {
        const parsed = Batch.safeParse(JSON.parse(message));
        if (!parsed.success) return;
        batch = parsed.data;
      } catch {
        return;
      }
      if (batch.boot === boot) return;
      for (const [event, data] of batch.events) {
        if (!relayed(event)) continue;
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- a relayed event's data is what its hub published for that name
        this.remote.publish(event, data as never);
      }
    }));
    log.info('bus.relay.started', { events: events.length });
    return () => { this.stop(); };
  }

  /** Stop relaying; events still waiting are published first. */
  stop(): void {
    for (const stop of this.#stops.splice(0)) stop();
    this.#flush();
  }

  #queue(event: HubEventName, data: unknown): void {
    if (this.#options.active?.() === false) return;
    this.#pending.push([event, data]);
    this.#timer ??= setTimeout(() => { this.#flush(); }, this.#options.flushEvery ?? 50);
  }

  #flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const { pubsub, boot, log } = this.#options;
    if (this.#pending.length === 0 || pubsub === undefined) return;
    const events = coalesce(this.#pending);
    this.#pending = [];
    try {
      void Promise.resolve(pubsub.publish(JSON.stringify({ kind: 'fnloom.bus', boot, events }))).catch((error: unknown) => { log.warn('bus.relay.publish.failed', { events: events.length }, error); });
    } catch (error) {
      log.warn('bus.relay.publish.failed', { events: events.length }, error);
    }
  }
}
