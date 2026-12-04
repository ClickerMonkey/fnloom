/**
 * Searching a chat's own past messages (`hub/chat_search`, `hub/chat_read`): what a compacted chat's model uses to
 * find what its compaction summary left out (`records/compaction.ts`). Both keep to the chat the run is in.
 */
import { z } from 'zod';
import { MessageId, Timestamp, TurnId } from './primitives.ts';

/** How `hub/chat_search` matches: exact text, a regular expression, words (ranked), meaning, or words and meaning together. */
export const CHAT_SEARCH_MODES = ['literal', 'regex', 'words', 'meaning', 'both'] as const;
export const ChatSearchMode = z.enum(CHAT_SEARCH_MODES);
export type ChatSearchMode = z.infer<typeof ChatSearchMode>;

/** Who wrote a message: the person (or people) in the chat, or the agent answering. */
export const ChatAuthorRole = z.enum(['person', 'agent']);
export type ChatAuthorRole = z.infer<typeof ChatAuthorRole>;

/** The longest pattern or text `hub/chat_search` takes. */
export const CHAT_SEARCH_QUERY_MAX = 500;
/** The most hits one page of `hub/chat_search` gives. */
export const CHAT_SEARCH_LIMIT_MAX = 50;
/** The most messages `hub/chat_read` gives at once. */
export const CHAT_READ_MAX = 40;

/** A search of the chat's own messages. */
export const ChatSearchArgs = z.object({
  query: z.string().trim().min(1).max(CHAT_SEARCH_QUERY_MAX).describe('What to look for: the exact text (literal), a regular expression (regex), some words (words), or a description of what you need in plain words (meaning, both).'),
  mode: ChatSearchMode.optional().describe('How to match. `literal`: the exact text, ignoring case. `regex`: a JavaScript regular expression, ignoring case (keep it simple: no nested repeats). `words`: messages with those words, best first. `meaning`: messages that mean what you describe, even in other words. `both` (the default): words and meaning ranked together.'),
  role: ChatAuthorRole.optional().describe('Only messages the person wrote (`person`) or only the agent\'s answers (`agent`). Leave it out for both.'),
  offset: z.number().int().min(0).optional().describe('Skip this many hits: the `next` of the previous page.'),
  limit: z.number().int().min(1).max(CHAT_SEARCH_LIMIT_MAX).optional().describe('How many hits to give (10 when left out).'),
});
export type ChatSearchArgs = z.infer<typeof ChatSearchArgs>;

/** One message a search found. */
export const ChatSearchHit = z.object({
  message: MessageId,
  turn: TurnId,
  author: z.string().describe('Who wrote it, by name.'),
  role: ChatAuthorRole,
  at: Timestamp.describe('When it was written (ms since 1970).'),
  snippet: z.string().describe('The text around the match.'),
  scores: z.object({ words: z.number().optional(), meaning: z.number().optional() }).optional().describe('How well it matched by words and by meaning, 0 to 1, where known.'),
});
export type ChatSearchHit = z.infer<typeof ChatSearchHit>;

/** A page of hits, with what to know about it. */
export const ChatSearchPage = z.object({
  hits: z.array(ChatSearchHit),
  /** The offset of the next page, when there may be more. */
  next: z.number().int().min(0).optional(),
  /** Something to know: the chat isn't compacted, the search stopped early, meaning wasn't available. */
  note: z.string().optional(),
});
export type ChatSearchPage = z.infer<typeof ChatSearchPage>;

/** Reading the chat's messages around one of them. */
export const ChatReadArgs = z.object({
  message: MessageId.describe('The message to read around: a hit\'s `message`.'),
  before: z.number().int().min(0).max(CHAT_READ_MAX).optional().describe('How many messages before it (2 when left out).'),
  after: z.number().int().min(0).max(CHAT_READ_MAX).optional().describe('How many messages after it (2 when left out).'),
});
export type ChatReadArgs = z.infer<typeof ChatReadArgs>;

/** One message as `hub/chat_read` gives it. */
export const ChatReadMessage = z.object({
  message: MessageId,
  turn: TurnId,
  author: z.string(),
  role: ChatAuthorRole,
  at: Timestamp,
  text: z.string(),
  /** Its text was longer and was cut; the rest isn't shown. */
  clipped: z.boolean().optional(),
});
export type ChatReadMessage = z.infer<typeof ChatReadMessage>;

/** The messages around one, oldest first. */
export const ChatReadResult = z.object({ messages: z.array(ChatReadMessage), note: z.string().optional() });
export type ChatReadResult = z.infer<typeof ChatReadResult>;
