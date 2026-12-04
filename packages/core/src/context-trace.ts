/**
 * Context traces: every step of a context search and a context crawl, as a tree people can read (the Context page's
 * Search tab, and "Show the crawl" on a chat answer). A trace is made three ways, all by the same code:
 *
 * - **A test** (`hub/ctx_trace`): a dry run of search and/or crawl that loads nothing into any chat, run from the
 *   Search tab (optionally as another person, for admins), its steps streamed live (`TraceStep`).
 * - **A real search** (`hub/ctx_search`) or **a real crawl** (`hub/ctx_crawl`) in a chat: saved with its run, so the
 *   chat's answer links to it. Kept `FNLOOM_CONTEXT_TRACE_DAYS` days.
 *
 * Each crawl node says how it was reached (start, import or choice, with the choice's words), the question asked, the
 * yes probability against the threshold, its tokens, whether it was loaded or why it was skipped, and its share of the
 * cost of the call that asked it (split by each question's characters). With **Explain** on, a chat model writes a
 * one-line reason for each decision (an extra cost, marked so; never in real chats).
 */
import { z } from 'zod';
import { ContextGroupId } from './context-owners.ts';
import { CrawlSkipReason, CrawlStopReason, CrawlVia } from './context-files.ts';
import { FnSearchHit } from './fn-facts.ts';
import { ActorId, IDS, ModelCallId, PageRequest, QualifiedName, RunId, SessionId, Timestamp, TurnId, Usd, page } from './primitives.ts';

export const ContextTraceId = IDS.contextTrace;
export type ContextTraceId = z.infer<typeof ContextTraceId>;

/** What a trace was made by: the Search tab's tester, or a real search or crawl in a chat. */
export const ContextTraceKind = z.enum(['test', 'search', 'crawl']);
export type ContextTraceKind = z.infer<typeof ContextTraceKind>;

/** A crawl's limits in a test. */
export const TraceCrawlArgs = z.object({
  maxDepth: z.number().int().min(0).max(10).default(3),
  maxDecisions: z.number().int().min(1).max(4096).default(256),
  maxTokens: z.number().int().min(1).max(1_000_000).default(4000),
  /** What each link's question is asked about; the question text when absent. */
  guidance: z.string().max(4000).optional(),
});
export type TraceCrawlArgs = z.infer<typeof TraceCrawlArgs>;

/**
 * `hub/ctx_trace`: search and/or crawl as a dry run. `text` searches (words and meaning), judged by the admin's search
 * decision when `judge`; the crawl starts from `start`, else from the best hits (`fromHits`). `group` keeps it to a
 * group and the groups under it (`justThisGroup`: the group's own items only). `explain` asks a chat model for a
 * reason per decision. `asPerson` (admins): run as another person, with their access.
 */
export const ContextTraceArgs = z.object({
  text: z.string().max(4000).optional(),
  start: z.array(QualifiedName).max(50).optional(),
  group: ContextGroupId.optional(),
  justThisGroup: z.boolean().optional(),
  judge: z.boolean().optional(),
  /** How many hits the search keeps (and the most a crawl starts from). */
  hits: z.number().int().min(1).max(50).default(10),
  /** Start the crawl from the best this many kept hits when no `start` is given. */
  fromHits: z.number().int().min(0).max(20).default(3),
  crawl: TraceCrawlArgs.optional(),
  explain: z.boolean().optional(),
  asPerson: ActorId.optional(),
  /** A name for it in the saved list (a test question's, a compare's side). */
  label: z.string().max(200).optional(),
});
export type ContextTraceArgs = z.infer<typeof ContextTraceArgs>;

/** One model call a trace made, with its share of the trace's questions. */
export const TraceCall = z.object({
  call: ModelCallId,
  /** What it was for: judging hits, a crawl level's decisions, or Explain's reasons. */
  part: z.enum(['judge', 'crawl', 'explain']),
  model: z.string().optional(),
  questions: z.number().int().min(0),
  cost: Usd,
  queued: z.number().min(0).optional(),
  ms: z.number().min(0).optional(),
  depth: z.number().int().min(0).optional(),
});
export type TraceCall = z.infer<typeof TraceCall>;

/** A search hit as the trace shows it: the hit (with its scores and the decision's verdict), kept or not, and why. */
export const TraceHit = z.object({
  hit: FnSearchHit,
  group: ContextGroupId.optional(),
  groupPath: z.array(z.string()).optional(),
  kept: z.boolean(),
  /** Why the decision dropped it (its likelihood or its reason). */
  note: z.string().optional(),
  /** Its share of the judging call's cost. */
  cost: Usd.optional(),
  /** Explain's reason. */
  reason: z.string().optional(),
});
export type TraceHit = z.infer<typeof TraceHit>;

/** One crawl step: an item reached (or a link not followed), how, what was asked, and what came of it. */
export const TraceNode = z.object({
  /** Unique in the trace: `<depth>:<from>><to>`. */
  id: z.string(),
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  group: ContextGroupId.optional(),
  depth: z.number().int().min(0),
  via: CrawlVia,
  from: QualifiedName.optional(),
  /** A choice's words (`ContextChoice.when`). */
  choice: z.string().optional(),
  /** The question the decision model was asked. */
  question: z.string().optional(),
  probability: z.number().min(0).max(1).optional(),
  threshold: z.number().min(0).max(1).optional(),
  tokens: z.number().int().min(0).optional(),
  loaded: z.boolean(),
  skipped: CrawlSkipReason.optional(),
  /** For a `max-tokens` skip: the tokens left in the budget then. */
  left: z.number().int().min(0).optional(),
  /** Its share of its level's decision call(s). */
  cost: Usd.optional(),
  call: ModelCallId.optional(),
  /** Explain's reason. */
  reason: z.string().optional(),
});
export type TraceNode = z.infer<typeof TraceNode>;

/** What the search part did. */
export const TraceSearch = z.object({
  hits: z.array(TraceHit),
  judged: z.boolean(),
  /** How the judging went wrong, when it did (every hit kept). */
  failed: z.string().optional(),
  ms: z.number().min(0),
  cost: Usd,
});
export type TraceSearch = z.infer<typeof TraceSearch>;

/** What the crawl part did. */
export const TraceCrawl = z.object({
  starts: z.array(z.string()),
  stop: z.object({ reason: CrawlStopReason, detail: z.string().optional() }),
  maxDepth: z.number().int().min(0),
  maxDecisions: z.number().int().min(0),
  maxTokens: z.number().int().min(0),
  threshold: z.number().min(0).max(1).optional(),
  model: z.string().optional(),
  depth: z.number().int().min(0),
  decisions: z.number().int().min(0),
  tokens: z.number().int().min(0),
  ms: z.number().min(0),
  cost: Usd,
});
export type TraceCrawl = z.infer<typeof TraceCrawl>;

/** A whole trace (`contextTraces`). */
export const ContextTrace = z.object({
  id: ContextTraceId,
  kind: ContextTraceKind,
  status: z.enum(['running', 'done', 'failed']),
  /** Who ran it, and whose access it ran with (an admin testing as someone). */
  by: ActorId,
  asPerson: ActorId.optional(),
  group: ContextGroupId.optional(),
  justThisGroup: z.boolean().optional(),
  text: z.string().optional(),
  label: z.string().optional(),
  args: ContextTraceArgs.optional(),
  run: RunId.optional(),
  session: SessionId.optional(),
  turn: TurnId.optional(),
  search: TraceSearch.optional(),
  crawl: TraceCrawl.optional(),
  nodes: z.array(TraceNode),
  calls: z.array(TraceCall),
  explained: z.boolean().optional(),
  /** What Explain's reasons cost (in `cost` too). */
  explainCost: Usd.optional(),
  cost: Usd,
  /** Tokens it would load. */
  tokens: z.number().int().min(0),
  ms: z.number().min(0),
  error: z.string().optional(),
  at: Timestamp,
  /** When it may be removed. */
  until: Timestamp,
});
export type ContextTrace = z.infer<typeof ContextTrace>;

/** A trace in a list: no nodes or hits. */
export const ContextTraceSummary = ContextTrace.pick({
  id: true, kind: true, status: true, by: true, asPerson: true, group: true, text: true, label: true, run: true, session: true, turn: true, cost: true, tokens: true, ms: true, at: true,
}).extend({
  hits: z.number().int().min(0),
  kept: z.number().int().min(0),
  loaded: z.number().int().min(0),
  stop: CrawlStopReason.optional(),
});
export type ContextTraceSummary = z.infer<typeof ContextTraceSummary>;

/** One step of a running trace, streamed to whoever ran it: a hit judged, a node reached, a call made, a reason, or the end. */
export const TraceStep = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hit'), hit: TraceHit }),
  z.object({ kind: z.literal('node'), node: TraceNode }),
  z.object({ kind: z.literal('call'), call: TraceCall }),
  z.object({ kind: z.literal('reason'), node: z.string(), reason: z.string() }),
  z.object({ kind: z.literal('done'), trace: ContextTrace }),
]);
export type TraceStep = z.infer<typeof TraceStep>;

/** `contextTraces` list: saved traces this person may see, newest first, of one group, run, chat or kind. */
export const ContextTracesQuery = PageRequest.extend({
  group: ContextGroupId.optional(),
  justThisGroup: z.boolean().optional(),
  run: RunId.optional(),
  session: SessionId.optional(),
  turn: TurnId.optional(),
  kind: ContextTraceKind.optional(),
});
export type ContextTracesQuery = z.infer<typeof ContextTracesQuery>;
export const ContextTracesPage = page(ContextTraceSummary);
export type ContextTracesPage = z.infer<typeof ContextTracesPage>;

/** Split a call's cost over its questions by each one's characters. */
export function questionCosts(cost: number, questions: ReadonlyArray<{ readonly key: string; readonly chars: number }>): Map<string, number> {
  const total = questions.reduce((sum, one) => sum + Math.max(1, one.chars), 0);
  return new Map(questions.map((one) => [one.key, total === 0 ? 0 : (cost * Math.max(1, one.chars)) / total]));
}
