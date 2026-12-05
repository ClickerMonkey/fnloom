/**
 * `hub/chat_search` and `hub/chat_read`: a compacted chat's model finds what its summary left out
 * in the chat's own messages, and reads around a hit. Both keep to the chat the run is in, and to nothing else: there
 * is no session argument, and a message of another chat reads as missing.
 *
 * - `literal` and `regex` scan the chat's messages (newest first), each message's text up to `SCAN_CHARS`; a regex is
 *   refused when it is invalid or could backtrack for ever (nested repeats, back references), and a scan stops after
 *   `SCAN_MS` with a note.
 * - `words`, `meaning` and `both` search the hub index's `message` items (one per exchange, `chat/message-index.ts`)
 *   by the chat's key prefix.
 */
import {
  CHAT_READ_MAX, ChatReadArgs, MessageId, ChatSearchArgs, type ChatAuthorRole, type ChatMessage, type ChatReadMessage, type ChatReadResult, type ChatSearchHit, type ChatSearchPage, type RunInfo, type Session,
} from '@fnloom/core';
import { hub } from '@fnloom/sdk';
import { fnError, RunRefused } from '../execution/errors.ts';
import type { HubFnCtx, HubFns } from '../execution/executors.ts';
import type { Search } from '../index/index.ts';
import type { HubStore } from '../store/index.ts';
import { allRows } from '../store/rows.ts';
import { exchangeMessage, exchangePrefix, MESSAGE_KIND } from '../chat/message-index.ts';
import { plainText } from '../chat/turns.ts';

/** Hits a search gives when the model doesn't say. */
const DEFAULT_LIMIT = 10;
/** Messages either side `hub/chat_read` gives when the model doesn't say. */
const DEFAULT_AROUND = 2;
/** The characters of one message a literal or regex scan reads. */
export const SCAN_CHARS = 50_000;
/** How long a literal or regex scan may take before it stops with what it found. */
export const SCAN_MS = 500;
/** The characters either side of a match a snippet shows. */
const SNIPPET = 120;
/** The most characters of one message `hub/chat_read` gives. */
export const READ_CHARS = 6_000;

/** What the chat fns read, each looked up when a fn runs. */
export interface ChatFnDeps {
  readonly store: () => HubStore;
  readonly search: () => Pick<Search, 'search'>;
  /** The clock a scan's time limit is read from (tests stop time). */
  readonly now?: () => number;
}

/** A refusal the model reads. */
function refuse(message: string, code: string): never {
  throw new RunRefused(fnError('caller', message, code));
}

/** Why a regex can't be used, or undefined when it can: invalid, or a shape that can backtrack for ever. */
export function unsafePattern(pattern: string): string | undefined {
  // a group holding a repeat, itself repeated ((a+)+, (\w*)*, (a|aa){2,}): exponential backtracking
  if (/\((?:[^()\\]|\\.)*[*+}](?:[^()\\]|\\.)*\)\s*(?:[*+]|\{\d+,?\d*\})/.test(pattern)) return 'it repeats a group that has a repeat inside it (like (a+)+), which can take for ever; write it without the nested repeat';
  if (/\\[1-9]|\\k</.test(pattern)) return 'it uses a back reference, which can take for ever; write it without one';
  try {
    new RegExp(pattern, 'iu');
  } catch (error) {
    return `it is not a valid regular expression (${error instanceof Error ? error.message : String(error)})`;
  }
  return undefined;
}

/** A message's text as the model reads it in a hit: its words, mentions and commands. */
function textOf(message: ChatMessage): string {
  return plainText(message.parts);
}

/** The text around `at`, `length` characters long, with ellipses where it is cut. */
export function snippetAt(text: string, at: number, length: number): string {
  const start = Math.max(0, at - SNIPPET);
  const end = Math.min(text.length, at + length + SNIPPET);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

/** Who wrote a message. */
function roleOf(message: ChatMessage): ChatAuthorRole {
  return message.role === 'user' ? 'person' : 'agent';
}

/** The chat a run is in, or a refusal: these fns work only in a chat. */
async function chatOf(store: HubStore, run: Pick<RunInfo, 'session'>): Promise<Session> {
  if (run.session === undefined) refuse('This fn searches the chat it is called from, and this run is not in a chat.', 'not-in-chat');
  const session = await store.table('sessions').get(run.session);
  if (session === undefined) refuse('This chat no longer exists.', 'no-chat');
  return session;
}

/** Messages a search or a read takes from the store at once. */
const READ_PAGE = 100;

/**
 * The chat's messages a person or the agent wrote (notes the hub wrote left out), a page at a time: oldest first, or
 * newest first when `back`; with `from`, only those after it (before it when `back`), in the chat's order (by time,
 * then id), so a read never takes the whole chat to find a few.
 */
async function* messagesOf(store: HubStore, session: Session, back: boolean, from?: ChatMessage, page = READ_PAGE): AsyncGenerator<ChatMessage> {
  const direction = back ? 'desc' : 'asc';
  const past = (message: ChatMessage): boolean => from === undefined || message.createdAt !== from.createdAt || (back ? message.id < from.id : message.id > from.id);
  let cursor: string | undefined;
  do {
    const read = await store.table('messages').find({
      where: { session: session.id, ...(from === undefined ? {} : { createdAt: back ? { lte: from.createdAt } : { gte: from.createdAt } }) },
      order: [['createdAt', direction], ['id', direction]], limit: page, ...(cursor === undefined ? {} : { cursor }),
    });
    for (const message of read.items) { if (message.role !== 'note' && past(message)) yield message; }
    cursor = read.cursor;
  } while (cursor !== undefined);
}

/** A message of this chat a person or the agent wrote, or undefined. */
async function messageIn(store: HubStore, session: Session, id: string): Promise<ChatMessage | undefined> {
  const parsed = MessageId.safeParse(id);
  const message = parsed.success ? await store.table('messages').get(parsed.data) : undefined;
  return message?.session === session.id && message.role !== 'note' ? message : undefined;
}

/** A note for a chat that was never compacted. */
const NOT_COMPACTED = 'This chat has not been compacted: every message of it is already in front of you.';

/** Register `hub/chat_search` and `hub/chat_read`. */
export function registerChatFns(fns: HubFns, deps: ChatFnDeps): void {
  const now = deps.now ?? Date.now;
  /** Authors' names, each read once a call. */
  const namer = (store: HubStore): ((message: ChatMessage) => Promise<string>) => {
    const known = new Map<string, string>();
    return async (message) => {
      const name = known.get(message.author) ?? (await store.table('actors').get(message.author))?.name ?? 'someone';
      known.set(message.author, name);
      return name;
    };
  };

  fns.register(hub.fns.chat_search, async (given, ctx: HubFnCtx): Promise<ChatSearchPage> => {
    const args = ChatSearchArgs.parse(given);
    const store = deps.store();
    const session = await chatOf(store, ctx.request.run);
    const mode = args.mode ?? 'both';
    const offset = args.offset ?? 0;
    const limit = args.limit ?? DEFAULT_LIMIT;
    const notes: string[] = session.compacted === undefined ? [NOT_COMPACTED] : [];
    const nameOf = namer(store);
    const hitOf = async (message: ChatMessage, snippet: string, scores?: ChatSearchHit['scores']): Promise<ChatSearchHit> => ({
      message: message.id, turn: message.turn, author: await nameOf(message), role: roleOf(message), at: message.createdAt, snippet, ...(scores === undefined ? {} : { scores }),
    });
    const wanted = (message: ChatMessage): boolean => args.role === undefined || roleOf(message) === args.role;
    const hits: ChatSearchHit[] = [];
    let more = false;

    if (mode === 'literal' || mode === 'regex') {
      let match: (text: string) => { at: number; length: number } | undefined;
      if (mode === 'regex') {
        const why = unsafePattern(args.query);
        if (why !== undefined) refuse(`That pattern can't be used: ${why}.`, 'bad-pattern');
        const pattern = new RegExp(args.query, 'iu');
        match = (text) => { const found = pattern.exec(text); return found === null ? undefined : { at: found.index, length: found[0].length }; };
      } else {
        const needle = args.query.toLowerCase();
        match = (text) => { const at = text.toLowerCase().indexOf(needle); return at < 0 ? undefined : { at, length: needle.length }; };
      }
      const started = now();
      let skipped = offset;
      // newest first: what was said last about it is usually what holds; read a page at a time, up to the page asked for
      for await (const message of messagesOf(store, session, true)) {
        if (now() - started > SCAN_MS) { notes.push('The search took too long and stopped early: narrow it, or page on to search further back.'); more = true; break; }
        if (!wanted(message)) continue;
        const text = textOf(message).slice(0, SCAN_CHARS);
        const found = match(text);
        if (found === undefined) continue;
        if (skipped > 0) { skipped -= 1; continue; }
        if (hits.length >= limit) { more = true; break; }
        hits.push(await hitOf(message, snippetAt(text, found.at, found.length)));
      }
    } else {
      const prefix = exchangePrefix(session.id);
      const found = await deps.search().search({
        text: args.query, kinds: [MESSAGE_KIND], limit: offset + limit + 1, prefix, match: mode === 'words' ? 'text' : mode === 'meaning' ? 'semantic' : 'hybrid',
        ...(mode === 'meaning' ? { meaning: true } : {}),
      });
      if (found.length === 0 && mode === 'meaning') notes.push('Nothing was found by meaning (it may not be available on this hub now): try `words` or `literal`.');
      const words = args.query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
      let skipped = offset;
      for (const hit of found) {
        const id = exchangeMessage(session.id, hit.key);
        const first = id === undefined ? undefined : await messageIn(store, session, id);
        if (first === undefined) continue;
        // the hit is an exchange: the message in it that holds the words best, else its first (its turn's messages, read by turn)
        const members = (await allRows(store.table('messages'), { where: { turn: first.turn, session: session.id }, order: [['createdAt', 'asc'], ['id', 'asc']] }))
          .filter((m) => m.role !== 'note' && wanted(m));
        const holding = members.find((m) => words.some((w) => textOf(m).toLowerCase().includes(w))) ?? members[0];
        if (holding === undefined) continue;
        if (skipped > 0) { skipped -= 1; continue; }
        if (hits.length >= limit) { more = true; break; }
        const text = textOf(holding);
        const at = Math.max(0, words.map((w) => text.toLowerCase().indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0);
        const scores = {
          ...(hit.scores?.words === undefined ? {} : { words: Math.min(1, Math.max(0, hit.scores.words.score)) }),
          ...(hit.similarity === undefined ? {} : { meaning: Math.max(0, hit.similarity) }),
        };
        hits.push(await hitOf(holding, snippetAt(text, at, 0), Object.keys(scores).length === 0 ? undefined : scores));
      }
    }
    if (hits.length === 0 && notes.length === 0) notes.push(mode === 'literal' || mode === 'regex' ? 'Nothing matched. Try other words, or `meaning` to describe it.' : 'Nothing matched.');
    return { hits, ...(more ? { next: offset + hits.length } : {}), ...(notes.length === 0 ? {} : { note: notes.join(' ') }) };
  });

  fns.register(hub.fns.chat_read, async (given, ctx: HubFnCtx): Promise<ChatReadResult> => {
    const args = ChatReadArgs.parse(given);
    const store = deps.store();
    const session = await chatOf(store, ctx.request.run);
    const target = await messageIn(store, session, args.message);
    if (target === undefined) refuse(`There is no message ${args.message} in this chat. Use a \`message\` id hub/chat_search gave.`, 'no-message');
    const before = Math.min(CHAT_READ_MAX, args.before ?? DEFAULT_AROUND);
    const after = Math.min(CHAT_READ_MAX, args.after ?? DEFAULT_AROUND);
    // the messages either side of it, read from it outwards and no further
    const around = async (back: boolean, count: number): Promise<ChatMessage[]> => {
      const out: ChatMessage[] = [];
      if (count < 1) return out;
      // a page a little over what is wanted: it starts with the message itself, and notes are passed over
      for await (const message of messagesOf(store, session, back, target, count + 2)) { out.push(message); if (out.length >= count) break; }
      return out;
    };
    const picked = [...(await around(true, before)).reverse(), target, ...await around(false, after)];
    const nameOf = namer(store);
    const out = await Promise.all(picked.map(async (message): Promise<ChatReadMessage> => {
      const text = textOf(message);
      const clipped = text.length > READ_CHARS;
      return {
        message: message.id, turn: message.turn, author: await nameOf(message), role: roleOf(message), at: message.createdAt,
        text: clipped ? `${text.slice(0, READ_CHARS)}\n[… ${(text.length - READ_CHARS).toLocaleString('en-US')} more characters not shown]` : text, ...(clipped ? { clipped: true } : {}),
      };
    }));
    return { messages: out, ...(session.compacted === undefined ? { note: NOT_COMPACTED } : {}) };
  });
}
