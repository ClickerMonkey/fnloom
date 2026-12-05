/**
 * A double of the hub's context insight (`contextInsightSlice`) for tests and the mock hub: a test run that streams
 * its steps and answers a trace, saved traces, a month of costs with every breakdown, activity, health with a coverage
 * gap, test questions, answer feedback and usage counts, all made up but shaped as the hub answers.
 */
import {
  ContextFeedbackId, ContextReceiptId, ContextTestId, ContextTraceId, IDS, QualifiedName, SystemName, type ActorId, type ContextActivityView, type ContextCostsView, type CostStack,
  type ContextFeedbackRecord, type ContextHealthView, type ContextTestRecord, type ContextTrace, type ContextTracesPage, type ContextUsage, type CostSlice,
  type TraceStep,
} from '@fnloom/core';

const DAY = 86_400_000;
const ADA = IDS.actor.parse('act_admin');

const slice = (key: string, label: string, cost: number, calls: number, computeMs = 0): CostSlice => ({ key, label, cost, calls, tokens: calls * 900, computeMs });

/** A sample trace of a question: a judged search, then a crawl two levels deep with every kind of step. */
export function sampleTrace(text = "What's our overtime rate for holidays?", at = Date.now(), by: ActorId = ADA, id = 'ctr_sample'): ContextTrace {
  const hit = (name: string, description: string, rank: number, similarity: number, kept: boolean, probability: number, note?: string) => ({
    hit: {
      item: 'context' as const, name: QualifiedName.parse(name), system: SystemName.parse('memory'), description, rank, similarity, available: true, matched: 'both' as const,
      scores: { combined: rank, words: { score: rank * 7, position: 1 }, meaning: { similarity, position: 1 } }, decision: { by: 'decision' as const, probability },
    },
    kept, group: 'shared', cost: 0.00015, ...(note === undefined ? {} : { note }),
  });
  return {
    id: ContextTraceId.parse(id), kind: 'test', status: 'done', by, group: 'shared', text, nodes: [
      { id: '0:>memory/handbook-overtime', name: 'memory/handbook-overtime', title: 'Handbook › Overtime', group: 'shared', depth: 0, via: 'start', tokens: 620, loaded: true },
      { id: '1:memory/handbook-overtime>memory/holiday-pay', name: 'memory/holiday-pay', title: 'Holidays › Pay', group: 'shared', depth: 1, via: 'choice', from: QualifiedName.parse('memory/handbook-overtime'), choice: 'holiday pay rules', question: 'Load memory/holiday-pay (Holidays › Pay) when: holiday pay rules?', probability: 0.88, threshold: 0.5, tokens: 480, loaded: true, cost: 0.00041, reason: 'The question asks about holiday rates, which this item sets out.' },
      { id: '1:memory/holiday-pay>memory/holiday-calendar', name: 'memory/holiday-calendar', title: 'Holidays › Calendar 2026', group: 'shared', depth: 1, via: 'import', from: QualifiedName.parse('memory/holiday-pay'), tokens: 300, loaded: true },
      { id: '1:memory/handbook-overtime>memory/night-shifts', name: 'memory/night-shifts', title: 'Shifts › Nights', group: 'shared', depth: 1, via: 'choice', from: QualifiedName.parse('memory/handbook-overtime'), choice: 'night shift premium', question: 'Load memory/night-shifts (Shifts › Nights) when: night shift premium?', probability: 0.21, threshold: 0.5, loaded: false, skipped: 'declined', cost: 0.00038, reason: 'Night shifts are not holidays.' },
      { id: '1:memory/handbook-overtime>memory/union-contract', name: 'memory/union-contract', title: 'Contracts › Union', group: 'shared', depth: 1, via: 'choice', from: QualifiedName.parse('memory/handbook-overtime'), choice: 'union contract', question: 'Load memory/union-contract (Contracts › Union) when: union contract?', probability: 0.71, threshold: 0.5, loaded: false, skipped: 'max-tokens', left: 410, cost: 0.0004 },
    ],
    search: {
      hits: [
        hit('memory/handbook-overtime', 'Overtime is paid at time and a half.', 1, 0.81, true, 0.93),
        hit('memory/holiday-pay', 'Holidays are paid at double time.', 0.8, 0.77, true, 0.9),
        hit('memory/payroll-deadlines', 'Payroll closes on the 25th.', 0.5, 0.62, false, 0.18, 'unlikely (0.18)'),
      ],
      judged: true, ms: 340, cost: 0.00045,
    },
    crawl: {
      starts: ['memory/handbook-overtime'], stop: { reason: 'max-tokens' }, maxDepth: 3, maxDecisions: 256, maxTokens: 1400, threshold: 0.5, model: 'qwen3-decide', depth: 1, decisions: 3,
      tokens: 1400, ms: 1800, cost: 0.0012,
    },
    calls: [
      { call: IDS.modelCall.parse('mdl_judge1'), part: 'judge', model: 'qwen3-decide', questions: 3, cost: 0.00045, queued: 12, ms: 320 },
      { call: IDS.modelCall.parse('mdl_crawl1'), part: 'crawl', model: 'qwen3-decide', questions: 3, cost: 0.0012, queued: 8, ms: 1700, depth: 1 },
      { call: IDS.modelCall.parse('mdl_explain1'), part: 'explain', model: 'gpt-mini', questions: 5, cost: 0.0009, ms: 2100 },
    ],
    explained: true, explainCost: 0.0009, cost: 0.00255, tokens: 1400, ms: 2400, at, until: at + 14 * DAY,
  };
}

/** The insight double. */
export class InsightDouble {
  readonly traces: ContextTrace[];
  readonly tests: ContextTestRecord[];
  readonly feedback: ContextFeedbackRecord[];
  /** The person's Context page choices, as the hub keeps them. */
  prefs = { justThisGroup: false };
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
    const at = now();
    this.traces = [
      sampleTrace("What's our overtime rate for holidays?", at - 3_600_000),
      { ...sampleTrace('When is the team lunch?', at - 2 * DAY, ADA, 'ctr_lunch'), kind: 'search', search: { hits: [], judged: true, ms: 120, cost: 0.0002 }, nodes: [], crawl: undefined, calls: [], cost: 0.0002, tokens: 0 },
    ];
    this.tests = [
      {
        id: ContextTestId.parse('ctq_overtime'), group: 'shared', question: "What's our overtime rate for holidays?", expected: [QualifiedName.parse('memory/holiday-pay'), QualifiedName.parse('memory/handbook-overtime')], by: ADA, createdAt: at - 5 * DAY,
        last: { at: at - DAY, trace: ContextTraceId.parse('ctr_sample'), found: [QualifiedName.parse('memory/holiday-pay'), QualifiedName.parse('memory/handbook-overtime')], missing: [], passed: true, cost: 0.0025 },
        before: { at: at - 3 * DAY, trace: ContextTraceId.parse('ctr_sample'), found: [QualifiedName.parse('memory/handbook-overtime')], missing: [QualifiedName.parse('memory/holiday-pay')], passed: false, cost: 0.0021 },
      },
      { id: ContextTestId.parse('ctq_lunch'), group: 'shared', question: 'When is the team lunch?', expected: [QualifiedName.parse('memory/team-lunch')], by: ADA, createdAt: at - 4 * DAY, last: { at: at - DAY, trace: ContextTraceId.parse('ctr_lunch'), found: [], missing: [QualifiedName.parse('memory/team-lunch')], passed: false, cost: 0.0002 } },
    ];
    this.feedback = [{ id: ContextFeedbackId.parse('cfb_1'), turn: IDS.turn.parse('trn_answer1'), by: ADA, vote: 'down', note: 'It quoted last year’s holiday rate.', items: [QualifiedName.parse('memory/holiday-pay')], at: at - 6 * 3_600_000 }];
  }

  /** A test: its steps through `emit`, then the whole trace. */
  test(args: { readonly text?: string | undefined; readonly explain?: boolean | undefined }, emit: (trace: ContextTraceId, step: TraceStep) => void): ContextTrace {
    const trace = { ...sampleTrace(args.text ?? 'Crawl from the chosen items', this.#now(), ADA, `ctr_${String(this.traces.length + 1)}`), ...(args.explain === true ? {} : { explained: false }) };
    for (const hit of trace.search?.hits ?? []) emit(trace.id, { kind: 'hit', hit });
    for (const node of trace.nodes) emit(trace.id, { kind: 'node', node });
    for (const call of trace.calls) emit(trace.id, { kind: 'call', call });
    emit(trace.id, { kind: 'done', trace });
    this.traces.unshift(trace);
    return trace;
  }

  list(): ContextTracesPage {
    return {
      items: this.traces.map((trace) => ({
        id: trace.id, kind: trace.kind, status: trace.status, by: trace.by, ...(trace.group === undefined ? {} : { group: trace.group }), ...(trace.text === undefined ? {} : { text: trace.text }),
        cost: trace.cost, tokens: trace.tokens, ms: trace.ms, at: trace.at, hits: trace.search?.hits.length ?? 0, kept: trace.search?.hits.filter((hit) => hit.kept).length ?? 0,
        loaded: trace.nodes.filter((node) => node.loaded).length, ...(trace.crawl === undefined ? {} : { stop: trace.crawl.stop.reason }),
      })),
    };
  }

  one(id: string): ContextTrace {
    const found = this.traces.find((trace) => trace.id === id);
    if (found === undefined) throw new Error('there is no such trace');
    return found;
  }

  /** A month of made-up spend, bucketed and stacked as asked. */
  costs(query: { readonly days?: number | undefined; readonly stack?: CostStack | undefined } = {}): ContextCostsView {
    const days = query.days ?? 30;
    const to = this.#now();
    const ops = ['embed', 'wording', 'crawl', 'search-judge', 'sweep-check', 'trace'] as const;
    const series = Array.from({ length: days }, (_, i) => {
      const day = new Date(to - (days - 1 - i) * DAY).toISOString().slice(0, 10);
      const parts: Record<string, number> = {};
      ops.forEach((op, j) => { parts[op] = Number((((Math.sin(i / 3 + j) + 1.4) * (0.02 + j * 0.006)) * (i % 7 === 5 ? 0.4 : 1)).toFixed(4)); });
      return { bucket: day, label: new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }), total: Object.values(parts).reduce((a, b) => a + b, 0), parts };
    });
    const total = series.reduce((sum, point) => sum + point.total, 0);
    return {
      from: to - days * DAY, to, total, previous: total * 0.82, calls: 1840, computeMs: 412_000, stack: query.stack ?? 'op', series,
      keys: [{ key: 'embed', label: 'Embeddings' }, { key: 'wording', label: 'Wording items' }, { key: 'crawl', label: 'Context crawls' }, { key: 'search-judge', label: 'Judging search hits' }, { key: 'sweep-check', label: 'Sweep checks' }, { key: 'trace', label: 'Tests and Explain' }],
      by: {
        op: [slice('embed', 'Embeddings', total * 0.34, 900), slice('wording', 'Wording items', total * 0.22, 310), slice('crawl', 'Context crawls', total * 0.18, 220), slice('search-judge', 'Judging search hits', total * 0.12, 260), slice('sweep-check', 'Sweep checks', total * 0.09, 90), slice('trace', 'Tests and Explain', total * 0.05, 60)],
        source: [slice('src_handbook', 'Handbook (zip)', total * 0.46, 610), slice('src_drive', 'Team drive', total * 0.31, 520, 300_000), slice('', 'No source', total * 0.23, 710)],
        owner: [slice('act_admin', 'Ada Admin', total * 0.58, 1000), slice('act_bob', 'Bob', total * 0.42, 840)],
        group: [slice('shared', 'Shared', total * 0.51, 900), slice('grp_hr', 'Shared › HR', total * 0.33, 610), slice('documents', 'Documents', total * 0.16, 330)],
        model: [slice('text-embedding-3-small', 'text-embedding-3-small', total * 0.34, 900), slice('qwen3-decide', 'qwen3-decide', total * 0.39, 570), slice('gpt-mini', 'gpt-mini', total * 0.27, 370)],
        actor: [slice('act_admin', 'Ada Admin', total * 0.64, 1210), slice('act_bob', 'Bob', total * 0.36, 630)],
      },
      top: {
        items: [slice('memory/holiday-pay', 'memory/holiday-pay', total * 0.07, 41), slice('memory/handbook-overtime', 'memory/handbook-overtime', total * 0.05, 38), slice('memory/union-contract', 'memory/union-contract', total * 0.04, 22)],
        files: [slice('src_handbook\u0000handbook/benefits.pdf', 'handbook/benefits.pdf', total * 0.09, 60), slice('src_drive\u0000HR/policies.docx', 'HR/policies.docx', total * 0.06, 44, 40_000)],
        sources: [slice('src_handbook', 'Handbook (zip)', total * 0.46, 610), slice('src_drive', 'Team drive', total * 0.31, 520, 300_000)],
      },
      perUseful: [
        { key: 'src_handbook', label: 'Handbook (zip)', cost: total * 0.46, items: 120, used: 38, perUsed: (total * 0.46) / 38 },
        { key: 'src_drive', label: 'Team drive', cost: total * 0.31, items: 240, used: 12, perUsed: (total * 0.31) / 12 },
        { key: '', label: 'No source', cost: total * 0.23, items: 64, used: 40, perUsed: (total * 0.23) / 40 },
      ],
      budgets: [
        { rule: { id: IDS.budget.parse('bgt_hr'), target: { scope: 'contextGroup', group: 'grp_hr' }, period: { window: 30 * DAY }, maxCost: 2, onLimit: 'ask', setBy: ADA }, label: 'Shared › HR budget', spent: total * 0.33, forecast: total * 0.4 },
        { rule: { id: IDS.budget.parse('bgt_drive'), target: { scope: 'source', source: 'src_drive' }, period: { window: 30 * DAY }, maxCost: 1, onLimit: 'ask', setBy: ADA }, label: 'Source src_drive budget', spent: total * 0.31, forecast: total * 0.36 * 1.3 },
      ],
      receipts: [
        { id: ContextReceiptId.parse('crc_1'), kind: 'import', group: 'shared', by: ADA, status: 'done', startedAt: to - 2 * DAY, endedAt: to - 2 * DAY + 90_000, files: { seen: 14, decided: 14, imported: 11, removed: 0 }, cost: 0.083, calls: 42, computeMs: 61_000, byOp: { wording: 0.031, embed: 0.022, 'dupe-check': 0.03 }, note: '14 files from handbook.zip' },
        { id: ContextReceiptId.parse('crc_2'), kind: 'sync', group: 'grp_hr', source: 'src_drive', by: ADA, status: 'done', startedAt: to - DAY, endedAt: to - DAY + 300_000, files: { seen: 240, decided: 31, imported: 6, removed: 2 }, cost: 0.12, calls: 70, computeMs: 120_000, byOp: { 'source-decide': 0.05, wording: 0.04, embed: 0.03 } },
      ],
    };
  }

  activity(): ContextActivityView {
    const at = this.#now();
    return {
      more: false,
      entries: [
        { id: 'a1', kind: 'change', at: at - 20 * 60_000, by: ADA, item: QualifiedName.parse('memory/holiday-pay'), group: 'shared', what: 'edited', detail: 'The 2026 rate.' },
        { id: 'a2', kind: 'trace', at: at - 3_600_000, by: ADA, group: 'shared', what: 'tested a search', detail: "What's our overtime rate for holidays?", trace: ContextTraceId.parse('ctr_sample'), cost: 0.00255 },
        { id: 'a3', kind: 'proposal', at: at - 5 * 3_600_000, by: IDS.actor.parse('act_bob'), run: IDS.run.parse('run_agent1'), item: QualifiedName.parse('memory/night-shifts'), group: 'shared', what: 'proposed a edit', detail: 'Night shifts start at 22:00 now.' },
        { id: 'a4', kind: 'feedback', at: at - 6 * 3_600_000, by: ADA, item: QualifiedName.parse('memory/holiday-pay'), what: 'found an answer unhelpful', detail: '1 items used · It quoted last year’s holiday rate.' },
        { id: 'a5', kind: 'receipt', at: at - DAY, by: ADA, group: 'grp_hr', what: 'synced a source', detail: '6 imported, 2 removed of 240 seen', cost: 0.12 },
        { id: 'a6', kind: 'change', at: at - 2 * DAY, by: ADA, item: QualifiedName.parse('memory/team-lunch'), group: 'shared', what: 'added' },
      ],
    };
  }

  health(): ContextHealthView {
    const at = this.#now();
    return {
      items: 64, due: 3, old: 7, stale: 2, unused: 19, newest: at - 3_600_000, oldest: at - 400 * DAY, crossSource: [],
      gaps: [
        { topic: 'parking visitors', questions: ['Where do visitors park?', 'Is there visitor parking on weekends?'], count: 4, lastAt: at - DAY, traces: [ContextTraceId.parse('ctr_lunch')] },
        { topic: 'expenses travel', questions: ['How do I claim travel expenses?'], count: 2, lastAt: at - 3 * DAY, traces: [] },
      ],
    };
  }

  usage(names: readonly string[]): ContextUsage[] {
    return names.map((name, i) => ({ item: QualifiedName.parse(name), searched: (i * 7) % 13, loaded: (i * 3) % 5, crawled: i % 3, injected: 0, cited: i % 2, liked: i % 2, disliked: i === 1 ? 1 : 0, lastAt: this.#now() - i * DAY }));
  }
}
