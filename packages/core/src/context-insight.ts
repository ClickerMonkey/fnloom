/**
 * The Context page's views into context: costs (`ContextCostsView`), activity, usage counters, freshness, the coverage
 * map, answer feedback, test questions per group, and the contributor measures (the data an extension's Contributors
 * tab reads). Each is scoped to a group and the groups under it (`justThisGroup`: the group's own items only), or to
 * every group the person may see.
 */
import { z } from 'zod';
import { ContextReceipt, type ContextCostOp } from './context-costs.ts';
import { ContextGroupId } from './context-owners.ts';
import { ContextTraceId } from './context-trace.ts';
import { ActorId, IDS, PageRequest, QualifiedName, RunId, SessionId, Timestamp, TurnId, Usd, page } from './primitives.ts';
import { BudgetRule } from './records/spend.ts';

/** What a view is scoped to: one group (and those under it unless `justThisGroup`), or every group the person sees. */
export const ContextScopeQuery = z.object({
  group: ContextGroupId.optional(),
  justThisGroup: z.boolean().optional(),
});
export type ContextScopeQuery = z.infer<typeof ContextScopeQuery>;

// ─── Costs ────────────────────────────────────────────────────────────────────

/** How spend over time is bucketed, and what it is stacked by. */
export const CostBucket = z.enum(['day', 'week', 'month']);
export type CostBucket = z.infer<typeof CostBucket>;
export const CostStack = z.enum(['op', 'source', 'group']);
export type CostStack = z.infer<typeof CostStack>;

/** `contextCosts`: spend in a window (`days`, ending now), scoped, bucketed and stacked; optionally one source's. */
export const ContextCostsQuery = ContextScopeQuery.extend({
  days: z.number().int().min(1).max(366).default(30),
  bucket: CostBucket.default('day'),
  stack: CostStack.default('op'),
  source: z.string().min(1).max(200).optional(),
});
export type ContextCostsQuery = z.infer<typeof ContextCostsQuery>;

/** One slice of spend: its key, a label to show, and what it cost, took and called. */
export const CostSlice = z.object({
  key: z.string(),
  label: z.string(),
  cost: Usd,
  calls: z.number().int().min(0),
  tokens: z.number().min(0),
  computeMs: z.number().min(0),
});
export type CostSlice = z.infer<typeof CostSlice>;

/** One bucket of spend over time, its parts by the stack's keys. */
export const CostPoint = z.object({ bucket: z.string(), label: z.string(), total: Usd, parts: z.record(z.string(), Usd) });
export type CostPoint = z.infer<typeof CostPoint>;

/** A budget on a context group or source with its use in its period and the forecast to the period's end. */
export const ContextBudgetUse = z.object({
  rule: BudgetRule,
  label: z.string(),
  spent: Usd,
  /** What it would reach by the end of its window at the pace so far (all-time: the pace of the last 30 days over 30 more). */
  forecast: Usd,
});
export type ContextBudgetUse = z.infer<typeof ContextBudgetUse>;

/** Cost per item used at least once in the window, per source ('' for items from no source). */
export const CostPerUseful = z.object({ key: z.string(), label: z.string(), cost: Usd, used: z.number().int().min(0), items: z.number().int().min(0), perUsed: Usd.optional() });
export type CostPerUseful = z.infer<typeof CostPerUseful>;

/** Everything the Costs tab draws. */
export const ContextCostsView = z.object({
  from: Timestamp,
  to: Timestamp,
  total: Usd,
  /** The window before this one, as long. */
  previous: Usd,
  calls: z.number().int().min(0),
  computeMs: z.number().min(0),
  stack: CostStack,
  series: z.array(CostPoint),
  /** The stack's keys, most first, with their labels. */
  keys: z.array(z.object({ key: z.string(), label: z.string() })),
  by: z.object({
    op: z.array(CostSlice), source: z.array(CostSlice), owner: z.array(CostSlice), group: z.array(CostSlice), model: z.array(CostSlice), actor: z.array(CostSlice),
  }),
  top: z.object({ items: z.array(CostSlice), files: z.array(CostSlice), sources: z.array(CostSlice) }),
  perUseful: z.array(CostPerUseful),
  budgets: z.array(ContextBudgetUse),
  receipts: z.array(ContextReceipt),
});
export type ContextCostsView = z.infer<typeof ContextCostsView>;

/** The labels of the kinds of work, for people. */
export const COST_OP_WORDS = {
  'wording': 'Wording items', 'embed': 'Embeddings', 'dupe-check': 'Duplicate checks', 'sweep-check': 'Sweep checks', 'sweep-write': 'Sweep writing',
  'search-judge': 'Judging search hits', 'crawl': 'Context crawls', 'pick': 'Suggestions', 'source-decide': 'Source file picks', 'source-llm': 'Source file picks (LLM)',
  'convert': 'Converting files', 'trace': 'Tests and Explain',
} as const satisfies Record<ContextCostOp, string>;

// ─── Usage ────────────────────────────────────────────────────────────────────

/** The ways an item is used, counted per item per day (`contextUsageDaily`). */
export const USAGE_KINDS = ['searched', 'loaded', 'crawled', 'injected', 'cited', 'liked', 'disliked'] as const;
export const UsageKind = z.enum(USAGE_KINDS);
export type UsageKind = z.infer<typeof UsageKind>;

/** One item's uses on one day, in the group it was in then. */
export const ContextUsageDay = z.object({
  item: QualifiedName,
  day: z.string(),
  group: z.string(),
  searched: z.number().int().min(0),
  loaded: z.number().int().min(0),
  crawled: z.number().int().min(0),
  injected: z.number().int().min(0),
  cited: z.number().int().min(0),
  liked: z.number().int().min(0),
  disliked: z.number().int().min(0),
  lastAt: Timestamp,
});
export type ContextUsageDay = z.infer<typeof ContextUsageDay>;

/** An item's uses added up over a window. */
export const ContextUsage = z.object({
  item: QualifiedName,
  searched: z.number().int().min(0),
  loaded: z.number().int().min(0),
  crawled: z.number().int().min(0),
  injected: z.number().int().min(0),
  cited: z.number().int().min(0),
  liked: z.number().int().min(0),
  disliked: z.number().int().min(0),
  lastAt: Timestamp.optional(),
});
export type ContextUsage = z.infer<typeof ContextUsage>;

/** `contextUsage`: some items' uses over the last `days`. */
export const ContextUsageQuery = z.object({ names: z.array(QualifiedName).min(1).max(200), days: z.number().int().min(1).max(366).default(90) });
export type ContextUsageQuery = z.infer<typeof ContextUsageQuery>;
export const ContextUsageView = z.object({ items: z.array(ContextUsage) });
export type ContextUsageView = z.infer<typeof ContextUsageView>;

// ─── Freshness and coverage ──────────────────────────────────────────────────

/** How fresh a scope's items are, and the searches and crawls that found nothing good (the coverage map). */
export const ContextHealthView = z.object({
  items: z.number().int().min(0),
  /** Items past their `validUntil` (Review's `due`). */
  due: z.number().int().min(0),
  /** Items unchanged for more than 180 days. */
  old: z.number().int().min(0),
  /** Items whose text changed since their metadata was written. */
  stale: z.number().int().min(0),
  /** Items never used in the last 90 days. */
  unused: z.number().int().min(0),
  newest: Timestamp.optional(),
  oldest: Timestamp.optional(),
  /** Questions searched or crawled for that found nothing kept, grouped by their main words. */
  gaps: z.array(z.object({ topic: z.string(), questions: z.array(z.string()), count: z.number().int().min(1), lastAt: Timestamp, traces: z.array(ContextTraceId) })),
  /** Items in this scope that say the same as items from another source (filled once sources exist). */
  crossSource: z.array(z.object({ a: QualifiedName, b: QualifiedName, why: z.string() })),
});
export type ContextHealthView = z.infer<typeof ContextHealthView>;

// ─── Activity ─────────────────────────────────────────────────────────────────

/** What happened in a scope, newest first: changes, proposals decided, tests run, imports, feedback. */
export const ContextActivityKind = z.enum(['change', 'proposal', 'trace', 'receipt', 'feedback', 'test']);
export type ContextActivityKind = z.infer<typeof ContextActivityKind>;
export const ContextActivityEntry = z.object({
  id: z.string(),
  kind: ContextActivityKind,
  at: Timestamp,
  by: ActorId.optional(),
  /** Made in a run (an agent's doing). */
  run: RunId.optional(),
  item: QualifiedName.optional(),
  group: z.string().optional(),
  /** What it was, in a short line ("edited", "accepted a merge"). */
  what: z.string(),
  detail: z.string().optional(),
  trace: ContextTraceId.optional(),
  cost: Usd.optional(),
});
export type ContextActivityEntry = z.infer<typeof ContextActivityEntry>;
export const ContextActivityQuery = ContextScopeQuery.extend({ days: z.number().int().min(1).max(366).default(30), kinds: z.array(ContextActivityKind).min(1).optional(), limit: z.number().int().min(1).max(500).default(200) });
export type ContextActivityQuery = z.infer<typeof ContextActivityQuery>;
export const ContextActivityView = z.object({ entries: z.array(ContextActivityEntry), more: z.boolean() });
export type ContextActivityView = z.infer<typeof ContextActivityView>;

// ─── Answer feedback ─────────────────────────────────────────────────────────

export const ContextFeedbackId = IDS.contextFeedback;
export type ContextFeedbackId = z.infer<typeof ContextFeedbackId>;

/**
 * A person's verdict on a chat answer (`contextFeedback`), passed to the context items the answer used (loaded,
 * crawled, found or injected for its turn): a thumbs down puts them in Review (`feedback`), a thumbs up counts for them.
 */
export const ContextFeedbackRecord = z.object({
  id: ContextFeedbackId,
  turn: TurnId,
  session: SessionId.optional(),
  by: ActorId,
  vote: z.enum(['up', 'down']),
  note: z.string().max(500).optional(),
  items: z.array(QualifiedName),
  /** Whether a person has looked at it in Review (a down vote). */
  reviewed: z.boolean().optional(),
  at: Timestamp,
});
export type ContextFeedbackRecord = z.infer<typeof ContextFeedbackRecord>;

/**
 * One item a vote's answer used (`contextFeedbackItems`), a row per vote and item, written with the vote: a scope's votes
 * are picked by the database through the items' groups (a semi-join), never by reading votes and then their items.
 */
export const ContextFeedbackItem = z.object({ feedback: ContextFeedbackId, item: QualifiedName });
export type ContextFeedbackItem = z.infer<typeof ContextFeedbackItem>;

/** `contextFeedback`: vote on a turn's answer (a second vote replaces the first). */
export const ContextFeedbackArgs = z.object({ turn: TurnId, vote: z.enum(['up', 'down']), note: z.string().max(500).optional() });
export type ContextFeedbackArgs = z.infer<typeof ContextFeedbackArgs>;
export const ContextFeedbackResult = z.object({ id: ContextFeedbackId, items: z.array(QualifiedName) });
export type ContextFeedbackResult = z.infer<typeof ContextFeedbackResult>;

/** Down votes waiting in Review for a scope, with the items each touched. */
export const ContextFeedbackPage = page(ContextFeedbackRecord);
export type ContextFeedbackPage = z.infer<typeof ContextFeedbackPage>;
export const ContextFeedbackQuery = ContextScopeQuery.extend(PageRequest.shape).extend({ open: z.boolean().optional() });
export type ContextFeedbackQuery = z.infer<typeof ContextFeedbackQuery>;

// ─── Test questions ──────────────────────────────────────────────────────────

export const ContextTestId = IDS.contextTest;
export type ContextTestId = z.infer<typeof ContextTestId>;

/** One run of a test question: what it found, against what was expected. */
export const ContextTestRun = z.object({
  at: Timestamp,
  trace: ContextTraceId,
  found: z.array(QualifiedName),
  missing: z.array(QualifiedName),
  passed: z.boolean(),
  cost: Usd,
});
export type ContextTestRun = z.infer<typeof ContextTestRun>;

/** A saved question for a group (`contextTests`) with the items a good search or crawl finds, and its last two runs. */
export const ContextTestRecord = z.object({
  id: ContextTestId,
  group: ContextGroupId,
  question: z.string().min(1).max(1000),
  expected: z.array(QualifiedName).min(1).max(50),
  /** Crawl from the hits as well as search. */
  crawl: z.boolean().optional(),
  by: ActorId,
  createdAt: Timestamp,
  last: ContextTestRun.optional(),
  before: ContextTestRun.optional(),
});
export type ContextTestRecord = z.infer<typeof ContextTestRecord>;

export const ContextTestSaveArgs = ContextTestRecord.pick({ group: true, question: true, expected: true, crawl: true }).extend({ id: ContextTestId.optional() });
export type ContextTestSaveArgs = z.infer<typeof ContextTestSaveArgs>;
export const ContextTestsQuery = ContextScopeQuery;
export const ContextTestsView = z.object({ tests: z.array(ContextTestRecord) });
export type ContextTestsView = z.infer<typeof ContextTestsView>;
/** `runContextTests`: run a scope's tests (or some by id); each result says whether it got better or worse than before. */
export const ContextTestsRunArgs = ContextScopeQuery.extend({ ids: z.array(ContextTestId).min(1).max(100).optional() });
export type ContextTestsRunArgs = z.infer<typeof ContextTestsRunArgs>;

// ─── Contributors ────────────────────────────────────────────────────────────

/**
 * One contributor's measures in a scope over a window: a person, or their agent (changes made in a run). No blended
 * score: each measure stands on its own.
 */
export const ContributorRow = z.object({
  actor: ActorId,
  agent: z.boolean(),
  added: z.number().int().min(0),
  edited: z.number().int().min(0),
  proposals: z.object({ made: z.number().int().min(0), accepted: z.number().int().min(0), partial: z.number().int().min(0), rejected: z.number().int().min(0), expired: z.number().int().min(0) }),
  /** Accepted (and partly accepted) over decided; absent with none decided. */
  acceptance: z.number().min(0).max(1).optional(),
  /** Of their items made 30 (90) or more days ago, the share still active. */
  survival30: z.number().min(0).max(1).optional(),
  survival90: z.number().min(0).max(1).optional(),
  /** How often their items were used (searched, loaded, crawled, injected, cited). */
  usage: z.number().int().min(0),
  feedback: z.object({ up: z.number().int().min(0), down: z.number().int().min(0) }),
  /** Sweep and check findings on their items: duplicates and contradictions. */
  problems: z.number().int().min(0),
  cost: Usd,
});
export type ContributorRow = z.infer<typeof ContributorRow>;
export const ContributorsQuery = ContextScopeQuery.extend({ days: z.number().int().min(1).max(366).default(90) });
export type ContributorsQuery = z.infer<typeof ContributorsQuery>;
export const ContributorsView = z.object({ rows: z.array(ContributorRow), from: Timestamp, to: Timestamp });
export type ContributorsView = z.infer<typeof ContributorsView>;

// ─── A group's budget, set by its managers ───────────────────────────────────

/**
 * `setContextBudget`: a context group's budget, set by its managers from its Costs tab (one per group; setting it again
 * replaces it): the most its context work may cost in a rolling window of `days`, and what happens on reaching it.
 * Never above a budget that already covers it (the hub's, the hub work's, or a group's above it).
 */
export const ContextBudgetSetArgs = z.object({
  group: ContextGroupId,
  maxCost: Usd.positive(),
  days: z.number().int().min(1).max(366).default(30),
  onLimit: z.enum(['ask', 'wait', 'refuse']).default('ask'),
});
export type ContextBudgetSetArgs = z.infer<typeof ContextBudgetSetArgs>;
export const ContextBudgetClearArgs = z.object({ group: ContextGroupId });
export type ContextBudgetClearArgs = z.infer<typeof ContextBudgetClearArgs>;
/** `lowered`: budgets of groups under it that a lower budget made lower, to what it lets through over their windows. */
export const ContextBudgetResult = z.object({
  rule: BudgetRule.optional(), removed: z.boolean().optional(), lowered: z.array(z.object({ group: ContextGroupId, maxCost: Usd })).optional(),
});
export type ContextBudgetResult = z.infer<typeof ContextBudgetResult>;

// ─── A person's Context page choices ─────────────────────────────────────────

/** What the Context page remembers per person, on the hub, so it follows them to every device. */
export const ContextPagePrefs = z.object({ justThisGroup: z.boolean() });
export type ContextPagePrefs = z.infer<typeof ContextPagePrefs>;

// ─── Export ──────────────────────────────────────────────────────────────────

/** `exportContextDataset`: a scope's items as JSON lines (name, group, question, text, tags), for evaluation sets. */
export const ContextDatasetArgs = ContextScopeQuery.extend({ group: ContextGroupId });
export type ContextDatasetArgs = z.infer<typeof ContextDatasetArgs>;
export const ContextDatasetResult = z.object({ jsonl: z.string(), items: z.number().int().min(0) });
export type ContextDatasetResult = z.infer<typeof ContextDatasetResult>;

/** A saved trace and turn link, for a chat answer's "Show the crawl". */
export const TurnTracesQuery = z.object({ turn: TurnId });
export type TurnTracesQuery = z.infer<typeof TurnTracesQuery>;
