/**
 * A compacted chat's messages in the hub index, one exchange per item, so
 * `hub/chat_search` finds them by words and meaning: one `message` item per exchange (a person's message and the
 * answers that followed it until the next one), keyed `<session>:<person's message>` so a search keeps to its chat
 * by key prefix. Only compacted chats are indexed: when a compaction is done, then each time an answer in one settles.
 * Unchanged exchanges keep their rows (the indexer compares a hash); vectors are made in the background. A deleted
 * chat's items go with it; an undone turn's exchange goes on the next pass.
 */
import type { Logger } from '@ayepi/log';
import type { ChatMessage, MessageId, SessionId } from '@fnloom/core';
import type { EventBus } from '../bus.ts';
import type { Indexer } from '../index/index.ts';
import type { HubStore } from '../store/index.ts';
import { allRows, rows } from '../store/rows.ts';
import { plainText } from './turns.ts';

/** The index kind exchanges are kept under. */
export const MESSAGE_KIND = 'message';

/** The most characters of one exchange that are indexed (the rest is found by literal and regex search). */
export const EXCHANGE_CHARS = 8_000;

/** The key prefix of a chat's exchanges. */
export function exchangePrefix(session: SessionId): string {
  return `${session}:`;
}

/** An exchange's key: its chat and the person's message that starts it. */
export function exchangeKey(session: SessionId, message: MessageId): string {
  return `${exchangePrefix(session)}${message}`;
}

/** The person's message an exchange key names. */
export function exchangeMessage(session: SessionId, key: string): string | undefined {
  const prefix = exchangePrefix(session);
  return key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
}

/** One exchange: the person's message and the answers after it. */
export interface MessageExchange {
  readonly first: ChatMessage;
  readonly messages: readonly ChatMessage[];
}

/**
 * A chat's messages as exchanges, oldest first: each person's message with the agent's answers until the next one.
 * Notes the hub wrote, and answers before any person's message, are left out.
 */
export function exchangesOf(messages: readonly ChatMessage[]): MessageExchange[] {
  const out: Array<{ first: ChatMessage; messages: ChatMessage[] }> = [];
  for (const message of messages) {
    if (message.role === 'user') out.push({ first: message, messages: [message] });
    else if (message.role === 'assistant') out.at(-1)?.messages.push(message);
  }
  return out;
}

/** An exchange's text as it is indexed: each message on its own lines, led by who wrote it. */
export function exchangeText(exchange: MessageExchange, nameOf: (message: ChatMessage) => string): string {
  return exchange.messages
    .map((message) => ({ message, text: plainText(message.parts) }))
    .filter(({ text }) => text !== '')
    .map(({ message, text }) => `${message.role === 'user' ? 'Person' : 'Agent'} (${nameOf(message)}): ${text}`)
    .join('\n\n').slice(0, EXCHANGE_CHARS);
}

/** What the message index uses. */
export interface ChatMessageIndexDeps {
  readonly store: HubStore;
  readonly bus: EventBus;
  readonly log: Logger;
  /** The hub's indexer, read when it is needed. */
  readonly indexer: () => Pick<Indexer, 'upsert' | 'remove'>;
}

/** Keeps compacted chats' exchanges in the index. */
export class ChatMessageIndex {
  readonly #deps: ChatMessageIndexDeps;
  /** One pass at a time per chat; a chat asked again while it runs gets one more pass after. */
  readonly #running = new Map<SessionId, Promise<void>>();
  readonly #again = new Set<SessionId>();

  constructor(deps: ChatMessageIndexDeps) {
    this.#deps = deps;
  }

  /** Follow the bus: a done compaction, an answer settling in a compacted chat, a deleted chat. Returns the stop. */
  start(): () => void {
    const { bus } = this.#deps;
    const stops = [
      bus.subscribe('compaction', ({ compaction }) => { if (compaction.status === 'done' && !compaction.undone) this.#soon(compaction.session); }),
      bus.subscribe('message', ({ message }) => { if (message.role === 'assistant' && message.status === 'done') this.#soon(message.session, true); }),
      bus.subscribe('session.deleted', ({ session }) => { void this.forget(session).catch((error: unknown) => { this.#failed(session, error); }); }),
    ];
    return () => { for (const stop of stops) stop(); };
  }

  /** Index a chat soon (only a compacted one when `ifCompacted`). */
  #soon(session: SessionId, ifCompacted = false): void {
    const run = async (): Promise<void> => {
      if (ifCompacted && (await this.#deps.store.table('sessions').get(session))?.compacted === undefined) return;
      await this.index(session);
    };
    if (this.#running.has(session)) { this.#again.add(session); return; }
    const pass = run().catch((error: unknown) => { this.#failed(session, error); }).finally(() => {
      this.#running.delete(session);
      if (this.#again.delete(session)) this.#soon(session, ifCompacted);
    });
    this.#running.set(session, pass);
  }

  /** Resolves once the passes running now are done (tests). */
  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.all([...this.#running.values()]);
  }

  /** Index every exchange of a chat, and drop items of exchanges no longer there (an undone turn's). */
  async index(session: SessionId): Promise<number> {
    const { store } = this.#deps;
    const messages = (await allRows(store.table('messages'), { where: { session }, order: [['createdAt', 'asc']] })).filter((m) => m.status !== 'streaming');
    const names = new Map<string, string>();
    for (const author of new Set(messages.map((m) => m.author))) names.set(author, (await store.table('actors').get(author))?.name ?? 'someone');
    const exchanges = exchangesOf(messages);
    const items = exchanges.flatMap((exchange) => {
      const text = exchangeText(exchange, (message) => names.get(message.author) ?? 'someone');
      return text === '' ? [] : [{ kind: MESSAGE_KIND, key: exchangeKey(session, exchange.first.id), text }] as const;
    });
    const indexer = this.#deps.indexer();
    if (items.length > 0) await indexer.upsert(items, { vectors: 'background' });
    const kept = new Set<string>(items.map((item) => item.key));
    const gone = (await this.keys(session)).filter((key) => !kept.has(key));
    await indexer.remove(MESSAGE_KIND, gone);
    this.#deps.log.debug('chat.messages.indexed', { session, exchanges: items.length, removed: gone.length });
    return items.length;
  }

  /** Take a chat's exchanges out of the index. */
  async forget(session: SessionId): Promise<void> {
    await this.#deps.indexer().remove(MESSAGE_KIND, await this.keys(session));
  }

  /** The keys of a chat's exchanges in the index (in every space). */
  async keys(session: SessionId): Promise<string[]> {
    const prefix = exchangePrefix(session);
    const keys = new Set<string>();
    // in key order from the prefix on: the chat's keys come together, so the read stops at the first that isn't one
    for await (const row of rows(this.#deps.store.table('index'), { where: { kind: MESSAGE_KIND, key: { gte: prefix } }, order: [['key', 'asc']] })) {
      if (!row.key.startsWith(prefix)) break;
      keys.add(row.key);
    }
    return [...keys];
  }

  #failed(session: SessionId, error: unknown): void {
    this.#deps.log.warn('chat.messages.index-failed', { session, error: error instanceof Error ? error.message : String(error) });
  }
}
