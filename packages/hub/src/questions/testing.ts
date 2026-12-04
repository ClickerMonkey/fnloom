/** Test doubles for context as questions: a scripted metadata model, a scripted decision model, a search over a list. */
import { ActorId, ModelCallId, QualifiedName, RunId, SystemName, TurnId, type ContextRecord, type DecisionAnswer, type Json, type Run, type SearchHit } from '@fnloom/core';
import type { LlmGateway, RunService } from '../execution/index.ts';
import type { SearchQuery } from '../index/index.ts';
import type { DecidedAnswers, Decider, DecisionModel } from '../models/index.ts';
import type { HubStore } from '../store/index.ts';

/** A chat gateway that answers each call with the next scripted text (as the metadata model would), recording what it read. */
export class ScriptedChat implements Pick<LlmGateway, 'chat'> {
  readonly asked: string[] = [];
  /** Each call's request, as it was sent. */
  readonly requests: Array<Parameters<LlmGateway['chat']>[0]['request']> = [];
  /** What each call costs (US dollars). */
  cost = 0;
  readonly #answers: Array<string | ((prompt: string) => string)>;

  constructor(answers: Array<string | ((prompt: string) => string)> = []) {
    this.#answers = answers;
  }

  /** Queue more answers. */
  answer(...answers: Array<string | ((prompt: string) => string)>): void {
    this.#answers.push(...answers);
  }

  chat(input: Parameters<LlmGateway['chat']>[0]): ReturnType<LlmGateway['chat']> {
    const prompt = input.request.messages.map((message) => (typeof message.content === 'string' ? message.content : '')).join('\n');
    this.asked.push(prompt);
    this.requests.push(input.request);
    const next = this.#answers.shift();
    if (next === undefined) return Promise.reject(new Error('no answer scripted'));
    const text = typeof next === 'string' ? next : next(prompt);
    return Promise.resolve({ value: text, call: ModelCallId.parse('mdl_test'), cost: this.cost, model: 'meta-model' });
  }
}

/** The metadata model's answer for some questions, as JSON. */
export function metadataAnswer(questions: ReadonlyArray<{ question: string; when?: string; askedBy?: string; validUntil?: string; answer?: string }>): string {
  return JSON.stringify({ questions: questions.map((q) => ({ when: `When ${q.question.toLowerCase()}`, askedBy: 'person', validUntil: '', answer: '', ...q })) });
}

/** A decision model that answers each predicate by a rule over its instructions (and the call's input). */
export class RuleDecider implements Pick<Decider, 'model' | 'ask'> {
  readonly calls: Array<{ input: unknown; questions: Record<string, unknown> }> = [];
  readonly #rule: (instructions: string, input: string) => number;
  readonly #model: DecisionModel | 'none';

  constructor(rule: (instructions: string, input: string) => number, model: DecisionModel | 'none' = { model: 'decide-model', provider: 'test', threshold: 0.5 }) {
    this.#rule = rule;
    this.#model = model;
  }

  model(): ReturnType<Decider['model']> {
    return Promise.resolve(this.#model === 'none' ? { problem: 'No decision model is set.' } : this.#model);
  }

  ask(request: Parameters<Decider['ask']>[0]): Promise<DecidedAnswers> {
    this.calls.push({ input: request.input, questions: request.questions });
    const input = typeof request.input === 'string' ? request.input : JSON.stringify(request.input);
    const answers: Record<string, DecisionAnswer> = {};
    for (const [name, question] of Object.entries(request.questions)) answers[name] = { type: 'predicate', probability: this.#rule(question.instructions, input) };
    return Promise.resolve({ answers, calls: [], cost: 0 });
  }
}

/** A search that finds the store's context items in name order (or the order given), applying the query's `keep`. */
export function storeSearch(store: HubStore, order?: () => readonly QualifiedName[]): { search(query: SearchQuery): Promise<SearchHit[]> } {
  return {
    async search(query) {
      const names = order?.() ?? (await store.table('context').find({ limit: 1000, order: [['name', 'asc']] })).items.map((record: ContextRecord) => record.name);
      const out: SearchHit[] = [];
      for (const [index, name] of names.entries()) {
        const hit: SearchHit = { kind: 'context', key: name, rank: 1 - index / 100, similarity: 0.9 - index / 100, matched: 'meaning', text: name };
        if (query.keep !== undefined && !(await query.keep(hit))) continue;
        out.push(hit);
        if (out.length >= query.limit) break;
      }
      return out;
    },
  };
}

/** Parse a name in tests. */
export const qn = (name: string): QualifiedName => QualifiedName.parse(name);

/**
 * Runs kept in memory for plans' tests: a finished run's result can be read and updated one change at a time, as
 * `RunService.updateResult` does (the real one also checks the fn's result type; its own tests cover that).
 */
export class MemoryRuns implements Pick<RunService, 'get' | 'updateResult'> {
  readonly runs = new Map<RunId, Run>();
  readonly updates: Array<{ run: RunId; by: ActorId }> = [];
  #chain: Promise<unknown> = Promise.resolve();
  #next = 1;
  readonly #clock: () => number;

  constructor(clock: () => number) {
    this.#clock = clock;
  }

  /** A run of `fn`, done with `result` (or still running without one). */
  add(fn: QualifiedName, args: Json, result?: Json): Run {
    const id = RunId.parse(`run_t${String(this.#next++).padStart(4, '0')}`);
    const turn = TurnId.parse('trn_t1');
    const run: Run = {
      id, fn, fnVersion: '1', kind: 'native', system: SystemName.parse('hub'), root: id, turn, key: id, actor: ActorId.parse('act_ann'), caller: ActorId.parse('act_ann'), args,
      status: result === undefined ? 'running' : 'done', ...(result === undefined ? {} : { outcome: { status: 'done', result } }), allowed: { cancel: true, pause: false, background: true },
      cost: 0, totalCost: 0, priority: 'normal', background: false, attempt: 1, errors: [], stateChanges: [], createdAt: this.#clock(),
    };
    this.runs.set(id, run);
    return run;
  }

  get(run: RunId): Promise<Run | undefined> {
    return Promise.resolve(this.runs.get(run));
  }

  updateResult(id: RunId, update: (current: Json, run: Run) => Promise<Json> | Json, by: ActorId): Promise<{ readonly run: Run; readonly result: Json }> {
    const next = this.#chain.catch(() => undefined).then(async () => {
      const run = this.runs.get(id);
      if (run?.outcome?.status !== 'done') throw new Error(`run ${id} is not done`);
      const result = await update(run.outcome.result, run);
      const updated: Run = { ...run, outcome: { ...run.outcome, result }, resultRevision: (run.resultRevision ?? 0) + 1, resultUpdatedBy: by, resultUpdatedAt: this.#clock() };
      this.runs.set(id, updated);
      this.updates.push({ run: id, by });
      return { run: updated, result };
    });
    this.#chain = next;
    return next;
  }
}
