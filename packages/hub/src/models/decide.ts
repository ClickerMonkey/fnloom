/**
 * The hub's own decisions by a decision model (`HubDecider`), and asking one more questions than it takes in a call.
 * A decision model may cap the questions per call (aeye's `ModelInfo.maxQuestions`; Ollama's System One models take
 * 64) and the bytes of input and questions per call (`ModelInfo.maxRequestBytes`; System One takes 64 KiB), and aeye
 * refuses a call over a cap without splitting it (`DecisionLimitError`). So every hub caller that asks questions
 * (suggestions, systems' `decide`, `ctx_crawl`) goes through `HubDecider.ask`, which splits them here, in order,
 * one call per batch, up to `FNLOOM_DECIDE_PARALLEL` calls at once (each still waits its turn on the hub's LLM queue),
 * and gets every answer back by name. The model is the `decide` role's unless the job chose one,
 * and the role's threshold says how likely a yes/no answer must be to count as yes.
 */
import { DecisionLimitError, type DecisionAnswer, type DecisionQuestion, type DecisionRequest, type DecisionResponse } from '@aeye/ai';
import { DEFAULT_DECIDE_THRESHOLD, mapConcurrent, type ModelCallId, type RoleModel } from '@fnloom/core';
import { decisionInputFromWire } from '@fnloom/sdk/server';
import type { LlmGateway } from '../execution/index.ts';
import type { DecidedAnswers, Decider, DecisionModel, ModelRoles, ModelSite } from './index.ts';

/** A batch's site: the call's own shares only (those naming one of its questions, and those naming none). */
export function batchSite(site: ModelSite, questions: readonly string[]): ModelSite {
  if (site.shares === undefined) return site;
  const asked = new Set(questions);
  return { ...site, shares: site.shares.filter((share) => share.question === undefined || asked.has(share.question)) };
}

/** What a batch of questions stays within: a model's caps (an absent cap is none). */
export type DecisionLimits = Pick<DecisionModel, 'maxQuestions' | 'maxRequestBytes'>;

/** UTF-8 bytes of a text. */
const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

/**
 * The bytes a call's input counts against `maxRequestBytes`: its text, or its conversation as JSON. Each question adds
 * its own (`questionBytes`). aeye has no shared measure (each provider counts its own wire form), so this is the input
 * and questions as the hub sends them; a provider that counts more still refuses the call.
 */
export function decisionInputBytes(input: DecisionRequest['input']): number {
  return bytesOf(typeof input === 'string' ? input : JSON.stringify(input));
}

/** The bytes one named question adds to a call: its entry in the questions object, with the comma between. */
function questionBytes(name: string, question: DecisionQuestion): number {
  return bytesOf(JSON.stringify({ [name]: question })) - 1;
}

/**
 * The questions in batches the model takes, in order: at most `maxQuestions` each, and at most `maxRequestBytes` of
 * input and questions each. One batch when the model has no cap. A question that can't fit beside the input even
 * alone is refused here with aeye's `DecisionLimitError`, as the model would refuse it.
 */
export function questionBatches(questions: Readonly<Record<string, DecisionQuestion>>, limits: DecisionLimits, inputBytes = 0, model = 'the decision model'): Record<string, DecisionQuestion>[] {
  const most = limits.maxQuestions === undefined || limits.maxQuestions < 1 ? Number.POSITIVE_INFINITY : Math.floor(limits.maxQuestions);
  const room = limits.maxRequestBytes === undefined ? Number.POSITIVE_INFINITY : limits.maxRequestBytes - inputBytes;
  const batches: Record<string, DecisionQuestion>[] = [];
  let batch: Array<[string, DecisionQuestion]> = [];
  // the braces of the questions object
  let bytes = 2;
  for (const [name, question] of Object.entries(questions)) {
    const size = questionBytes(name, question);
    if (batch.length > 0 && (batch.length >= most || bytes + size > room)) {
      batches.push(Object.fromEntries(batch));
      batch = [];
      bytes = 2;
    }
    if (bytes + size > room) { throw new DecisionLimitError(model, 'maxRequestBytes', limits.maxRequestBytes ?? 0, inputBytes + bytes + size); }
    batch.push([name, question]);
    bytes += size;
  }
  if (batch.length > 0) batches.push(Object.fromEntries(batch));
  return batches;
}

/** Every answer by question name, and each call's response (for usage and cost), in batch order. */
export interface BatchedDecision {
  readonly answers: Record<string, DecisionAnswer>;
  readonly responses: readonly DecisionResponse[];
}

/**
 * Ask `questions` about `input` in calls the model takes (`questionBatches`), through `ask` (an `ai.decide.get` with
 * the caller's input, model and signal): at most `parallel` calls at once (1, one after another, by default; each call
 * still waits its turn on the hub's LLM queue). Answers and responses come back in batch order whatever order the
 * calls finish in; the first call to fail fails the whole decision, after the calls already made have settled.
 */
export async function decideInBatches(
  questions: Readonly<Record<string, DecisionQuestion>>,
  limits: DecisionLimits & { readonly input: DecisionRequest['input']; readonly model?: string },
  ask: (batch: Record<string, DecisionQuestion>, index: number) => Promise<DecisionResponse>,
  parallel = 1,
): Promise<BatchedDecision> {
  const batches = questionBatches(questions, limits, decisionInputBytes(limits.input), limits.model);
  const responses = await mapConcurrent(batches, (batch, index) => ask(batch, index), { limit: parallel });
  const answers: Record<string, DecisionAnswer> = {};
  for (const response of responses) Object.assign(answers, response.answers);
  return { answers, responses };
}

/** What the decider uses: the roles (the `decide` role and a job's own choice) and the gateway that makes the calls. */
export interface HubDeciderDeps {
  readonly roles: Pick<ModelRoles, 'get' | 'resolveModel'>;
  readonly llm: Pick<LlmGateway, 'decide' | 'models'>;
  /** How many of one decision's calls run at once (`FNLOOM_DECIDE_PARALLEL`); one at a time when unset. */
  readonly parallel?: number;
}

/** The hub's decisions, through the execution module's gateway: budgeted, rate-limited and recorded per call. */
export class HubDecider implements Decider {
  readonly #deps: HubDeciderDeps;

  constructor(deps: HubDeciderDeps) {
    this.#deps = deps;
  }

  async model(choice?: RoleModel): Promise<DecisionModel | { readonly problem: string }> {
    const { roles, llm } = this.#deps;
    const view = await roles.get('decide');
    const threshold = view.choice?.role === 'decide' ? view.choice.threshold : DEFAULT_DECIDE_THRESHOLD;
    const resolved = choice === undefined ? view.resolved : await roles.resolveModel('decide', choice);
    if (resolved === undefined) return { problem: 'No decision model is set (an admin sets the Decide role).' };
    if ('problem' in resolved) return resolved;
    const info = (await llm.models()).find((model) => model.provider === resolved.provider && model.id === resolved.model);
    return {
      model: resolved.model, provider: resolved.provider, threshold,
      ...(info?.maxQuestions === undefined ? {} : { maxQuestions: info.maxQuestions }), ...(info?.maxRequestBytes === undefined ? {} : { maxRequestBytes: info.maxRequestBytes }),
    };
  }

  async ask(request: Parameters<Decider['ask']>[0]): Promise<DecidedAnswers> {
    const { input, questions, model, site, signal } = request;
    const metadata = { model: model.model, provider: model.provider };
    const wanted = decisionInputFromWire(input);
    const limits = { input: wanted, model: model.model, ...(model.maxQuestions === undefined ? {} : { maxQuestions: model.maxQuestions }), ...(model.maxRequestBytes === undefined ? {} : { maxRequestBytes: model.maxRequestBytes }) };
    // each call's record and cost by its batch, so the calls are listed in batch order however they finish
    // a batch's slot is empty until it answers (and stays empty when it fails)
    const made: Array<{ readonly call: ModelCallId; readonly cost: number; readonly questions: readonly string[] } | undefined> = [];
    const { answers } = await decideInBatches(questions, limits, async (batch, index) => {
      const out = await this.#deps.llm.decide({ input: wanted, questions: batch, metadata }, batchSite(site, Object.keys(batch)), signal);
      made[index] = { call: out.call, cost: out.cost, questions: Object.keys(batch) };
      return out.value;
    }, this.#deps.parallel);
    const each = made.filter((one) => one !== undefined);
    return { answers, calls: each.map((one) => one.call), cost: each.reduce((sum, one) => sum + one.cost, 0), byCall: each };
  }
}
