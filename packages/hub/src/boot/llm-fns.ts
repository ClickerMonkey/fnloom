/**
 * Saved llm fns: the hub natives that make, check and remove them, and the
 * authoring agent that writes one with the person.
 *
 * - `hub/llm_save` keeps a `hub/llm` fn whose payload carries its own signature, under system `hub` (`hub/<name>`),
 *   owned by the run's person and private unless shared: versioned, undoable, described by `HubKindDescriber`. Every
 *   problem comes back at once as invalid input, so a model fixes them all and saves again.
 * - `hub/llm_try` is a dry run: the prompt rendered with sample args, the fns it would get, the model and the answer's
 *   type, and the problems a save would refuse. No model is called and no fn runs.
 * - `hub/llm_remove` removes one, for its owner or an admin; undoing it brings it back.
 * - `hub/make_llm` is the authoring agent (after `code/make_code`): it searches the fns the new one may call, loads
 *   their signatures, declares the args and the answer, drafts the prompt, checks each draft with `hub/llm_try` (a
 *   child run) and saves the clean one with `hub/llm_save` (a child run, so undoing the turn takes it back). It runs on
 *   the hub's own models through the LLM gateway, charged to its run.
 *
 * Who a save asks (`asks`): a private save asks no one, sharing asks the person, sharing with everyone an admin.
 */
import { Prompt } from '@aeye/core';
import { a } from '@aeye/schema';
import {
  declaredArgs, FnDecl, ModelChoice, fnOfModelNameByRule, ginTypeProblem, Json, LLM_FN_DEFAULT_ITERATIONS, LLM_FN_KIND, llmFnNameProblem, LlmFnSaved, LlmFnSpec, LlmFnTry, LlmFnTryArgs, MakeLlmArgs,
  namesModel, promptProblems, QualifiedName, qualify, splitName, SystemName, type ActorId, type Approver, type FnRecord, type GinTypeDef, type HubModelInfo, type ImageEstimate, type ImageForwardEvent, type ImageForwardRequest,
  type LlmForward, type LlmForwardChunk, type ModelForward, type ModelForwardResult, type RunId, type RunSettled, type UserInfo,
} from '@fnloom/core';
import { hub, LlmPayloadType, parseValue, RemovedFn, sampleArgs, SavedFn, type AuthoredFn, type LlmPayload } from '@fnloom/sdk';
import { AuthoringError, authoringAgent, authoringTool, hubAiOf, type ModelLink, type ShowArgs } from '@fnloom/sdk/server';
import type { AccessScope, AccessService } from '../access/index.ts';
import type { Catalog } from '../catalog/index.ts';
import { fnError, RunRefused } from '../execution/errors.ts';
import { InvalidArgs, type HubFnCtx, type HubFns } from '../execution/executors.ts';
import type { LlmGateway, RunService } from '../execution/index.ts';
import type { EngineModel } from '../execution/ports.ts';
import type { FnsServices } from '../fns/index.ts';
import type { HubStore } from '../store/index.ts';
import { itemVersionCount } from '../catalog/versions.ts';
import { fnRefusal, readsAsMissing } from '../contextor/views.ts';
import { undoRemove, undoSave } from './hub-fns.ts';

const HUB = SystemName.parse('hub');

/** What the llm fns read, each looked up when a fn runs. */
export interface LlmFnDeps {
  readonly store: () => HubStore;
  readonly catalog: () => Pick<Catalog, 'fn' | 'declare' | 'remove' | 'signature'>;
  readonly access: (actor: ActorId) => Promise<AccessScope>;
  readonly sharing: () => Pick<AccessService, 'sharing' | 'own'>;
  /** The chat models the hub can call now, with their ZDR marks. */
  readonly models: () => Promise<readonly EngineModel[]>;
  /** Fns search, for `hub/make_llm`'s `search`. */
  readonly fns: () => Pick<FnsServices, 'search'>;
  /** The runs `hub/make_llm` starts (its `hub/llm_try` and `hub/llm_save` calls). */
  readonly runs: () => Pick<RunService, 'start' | 'get'>;
  /** The LLM gateway `hub/make_llm`'s agent calls models through, charged to its run. */
  readonly gateway: () => Pick<LlmGateway, 'forward'>;
}

/** The error code of a save over an llm fn that isn't the person's (or isn't an llm fn). */
export const NOT_YOURS = 'not-yours';

/** A saved llm fn's payload from its spec: the agent settings a saved fn has (no injected context, no loading). */
export function payloadOf(spec: LlmFnSpec): LlmPayload {
  return {
    instructions: spec.instructions,
    ...(spec.model === undefined ? {} : { model: spec.model }),
    tools: [...new Set(spec.fns)],
    canLoad: 'none',
    maxTools: Math.max(1, spec.fns.length),
    context: [],
    hooks: [],
    toolExecution: 'sequential',
    maxIterations: spec.maxIterations ?? LLM_FN_DEFAULT_ITERATIONS,
    // it isn't a chat: it sees only its args and its prompt
    injected: 'none',
    args: spec.args,
    returns: spec.returns ?? { name: 'text' },
    ...(spec.selfCalls === undefined ? {} : { selfCalls: spec.selfCalls }),
    ...(spec.limits === undefined ? {} : { limits: spec.limits }),
  };
}

/** A saved llm fn's spec back from its record (for editing it): undefined for a fn that isn't one. */
export function specOf(fn: Pick<FnRecord, 'name' | 'decl'>): LlmFnSpec | undefined {
  if (fn.decl.kind !== LLM_FN_KIND || fn.decl.payload === undefined) return undefined;
  let payload: LlmPayload;
  try {
    payload = parseValue(LlmPayloadType, fn.decl.payload);
  } catch {
    return undefined;
  }
  if (payload.args === undefined) return undefined;
  return LlmFnSpec.parse({
    name: splitName(fn.name).local, description: fn.decl.description, ...(fn.decl.instructions === undefined ? {} : { usage: fn.decl.instructions }),
    args: payload.args, returns: payload.returns ?? { name: 'text' }, instructions: payload.instructions, fns: payload.tools,
    ...(payload.model === undefined ? {} : { model: ModelChoice.parse(payload.model) }), maxIterations: payload.maxIterations,
    ...(payload.limits === undefined ? {} : { limits: payload.limits }), ...(payload.selfCalls === undefined ? {} : { selfCalls: payload.selfCalls }),
    ...(fn.decl.examples === undefined ? {} : { examples: fn.decl.examples }),
  });
}

/** Whether a fn is a saved llm fn (a `hub/llm` fn whose payload carries its signature). */
export function isSavedLlmFn(fn: Pick<FnRecord, 'name' | 'decl'>): boolean {
  return specOf(fn) !== undefined;
}

/** A model choice in words, for a dry run. */
function modelText(spec: Pick<LlmFnSpec, 'model'>): string {
  const model = spec.model;
  if (model === undefined) return 'the chat model (the hub\'s chat role)';
  if ('model' in model) return model.model;
  if ('category' in model) return `the hub's ${model.category} models`;
  return 'chosen automatically';
}

/** What a pinned model can't do now: unknown to the hub, or ruled out by zero data retention. */
function modelProblem(spec: Pick<LlmFnSpec, 'model'>, offered: readonly EngineModel[]): string | undefined {
  const model = spec.model;
  if (model === undefined || !('model' in model)) return undefined;
  const matches = offered.filter((one) => namesModel(model.model, one));
  if (matches.length === 0) return `The hub has no model ${model.model}: pick one it offers, or leave the model out to use the chat model.`;
  if (matches.every((one) => one.blocked !== undefined)) return `${model.model} can't keep zero data retention, which this hub requires: pick another model.`;
  return undefined;
}

/** A gin type's problem, as a save reports it. */
function typeProblem(def: GinTypeDef, what: string): string | undefined {
  const problem = ginTypeProblem(def);
  return problem === undefined ? undefined : `${what} is not a gin type: ${problem}`;
}

/** What a spec's dry run and save check: problems (a save refuses) and warnings (it allows). */
export interface SpecCheck {
  readonly problems: string[];
  readonly warnings: string[];
  readonly fns: LlmFnTry['fns'];
}

/** Check a spec as the person: its name, types, prompt, fns and model. `named`: a save, so the name must be usable. */
export async function checkSpec(deps: LlmFnDeps, spec: Omit<LlmFnSpec, 'name' | 'description'> & { name?: string | undefined; description?: string | undefined }, person: Pick<UserInfo, 'id' | 'role'>, named: boolean): Promise<SpecCheck> {
  const problems: string[] = [];
  const access = await deps.access(person.id);
  const own = spec.name === undefined ? undefined : qualify(HUB, spec.name);
  if (spec.name !== undefined) {
    const nameProblem = llmFnNameProblem(spec.name);
    if (nameProblem !== undefined) problems.push(nameProblem);
  }
  if (named) {
    if (spec.name === undefined) problems.push('Give it a name (snake_case, like triage_ticket).');
    if (spec.description === undefined || spec.description.trim() === '') problems.push('Give it a description: one sentence saying what it gives back.');
  }
  if (own !== undefined && named) {
    const existing = await deps.catalog().fn(own);
    if (existing?.origin === 'contract') problems.push(`${own} is one of the hub's own fns: pick another name.`);
    else if (existing !== undefined && spec.replace !== true) problems.push(`${own} is taken: pick another name, or save over it with replace.`);
    else if (existing !== undefined && !isSavedLlmFn(existing)) problems.push(`${own} is not an llm fn, so it can't be saved over: pick another name.`);
  }
  const argsProblem = typeProblem(spec.args, 'args');
  if (argsProblem !== undefined) problems.push(argsProblem);
  else if (spec.args.name !== 'obj') problems.push('args must be an obj type: each of its props is one arg ({"name":"obj","props":{"message":{"type":{"name":"text"}}}}).');
  if (spec.returns !== undefined) {
    const returnsProblem = typeProblem(spec.returns, 'returns');
    if (returnsProblem !== undefined) problems.push(returnsProblem);
  }
  const prompt = promptProblems(spec.instructions, spec.args);
  problems.push(...prompt.problems);
  const fns: LlmFnTry['fns'] = [];
  for (const name of [...new Set(spec.fns)]) {
    if (name === own) {
      fns.push({ fn: name, available: true });
      if ((spec.selfCalls ?? 0) < 1) problems.push(`It lists itself (${name}) among its fns: set selfCalls to 1 or more to let it call itself, or take it out.`);
      continue;
    }
    const record = await deps.catalog().fn(name);
    const blocked = fnRefusal(record, undefined, access);
    if (record === undefined || blocked !== undefined && readsAsMissing(blocked)) {
      fns.push({ fn: name, available: false, blocked: 'no such fn' });
      problems.push(`There is no fn ${name} that you can use: find one with hub/fns_search.`);
      continue;
    }
    const signature = await deps.catalog().signature(record.name).then((one) => `${record.name}(${one.args.toCode()}) → ${one.returns.toCode()}`, () => undefined);
    fns.push({ fn: name, available: blocked === undefined, ...(signature === undefined ? {} : { signature }), ...(blocked === undefined ? {} : { blocked: blocked.reason }) });
  }
  const model = modelProblem(spec, await deps.models());
  if (model !== undefined) problems.push(model);
  return { problems, warnings: prompt.warnings, fns };
}

/** The prompt as a run would render it with these args (no model called). */
export function renderPrompt(instructions: string, args: Json, maxIterations: number): string {
  try {
    // aeye's own template compiler (the one every agent prompt goes through); its Handlebars types aren't the hub's
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- returns the rendered string
    return Prompt.compileContent(instructions, false)({ args, context: '', injectedContext: '', maxIterations });
  } catch (error) {
    return `(the prompt does not render: ${error instanceof Error ? error.message : String(error)})`;
  }
}

/** A dry run of a spec (`hub/llm_try`): nothing is sent to a model and no fn runs. */
export async function tryLlmFn(deps: LlmFnDeps, given: LlmFnTryArgs, person: Pick<UserInfo, 'id' | 'role'>): Promise<LlmFnTry> {
  const check = await checkSpec(deps, given, person, false);
  const typed = check.problems.every((problem) => !problem.startsWith('args'));
  const sample = given.sample ?? (typed ? sampleArgs(given.args) : {});
  return {
    prompt: renderPrompt(given.instructions, sample, given.maxIterations ?? LLM_FN_DEFAULT_ITERATIONS),
    args: sample, fns: check.fns, model: modelText(given), returns: given.returns ?? { name: 'text' },
    problems: check.problems, warnings: check.warnings,
  };
}

/** Who a save asks (`HubFns.registerAsks`): no one when private, the person when shared, an admin when everyone may use it. */
export function saveAsks(spec: Pick<LlmFnSpec, 'share'>): Approver | 'allow' {
  const visibility = spec.share?.visibility ?? 'private';
  if (visibility === 'private') return 'allow';
  return visibility === 'public' ? { by: 'admins' } : { by: 'turn-user' };
}

/** Save an llm fn as the person: refused with every problem at once. */
export async function saveLlmFn(deps: LlmFnDeps, spec: LlmFnSpec, person: Pick<UserInfo, 'id' | 'role' | 'name'>): Promise<{ fn: QualifiedName; version: number; created: boolean; warnings: string[] }> {
  const check = await checkSpec(deps, spec, person, true);
  const [first, ...rest] = check.problems;
  if (first !== undefined) throw new InvalidArgs([{ path: '', message: first }, ...rest.map((message) => ({ path: '', message }))]);
  const name = qualify(HUB, spec.name);
  const existing = await deps.catalog().fn(name);
  if (existing !== undefined) {
    const { owner } = await deps.sharing().sharing({ kind: 'fn', fn: name });
    if (owner !== person.id && person.role !== 'admin') throw new RunRefused(fnError('caller', `${name} is not ${person.name}'s: only its owner or an admin may save over it.`, NOT_YOURS));
  }
  const returns = spec.returns ?? { name: 'text' };
  const decl: FnDecl = FnDecl.parse({
    name: spec.name, description: spec.description, ...(spec.usage === undefined || spec.usage.trim() === '' ? {} : { instructions: spec.usage }), kind: LLM_FN_KIND,
    payload: Json.parse(payloadOf(spec)), args: spec.args, returns, deps: [], handlers: {}, progress: { type: 'linear' },
    operations: { cancel: true, pause: true, undo: false, background: true }, display: 'card', limits: {}, visibility: 'both', tags: ['llm'],
    ...(spec.examples === undefined || spec.examples.length === 0 ? {} : { examples: spec.examples }),
  });
  const report = await deps.catalog().declare(HUB, decl, person.id);
  const refused = report.refused[0];
  if (refused !== undefined) throw new InvalidArgs(refused.problems.join('; ') || `${name} was refused`);
  const share = spec.share ?? (existing === undefined ? { visibility: 'private' as const, with: [] } : undefined);
  if (share !== undefined) await deps.sharing().own({ kind: 'fn', fn: name }, existing === undefined ? person.id : (await deps.sharing().sharing({ kind: 'fn', fn: name })).owner, share);
  const version = Math.max(1, await itemVersionCount(deps.store(), HUB, 'fns', name));
  return { fn: name, version, created: existing === undefined, warnings: check.warnings };
}

/** Remove a saved llm fn as the person: its owner or an admin. */
export async function removeLlmFn(deps: LlmFnDeps, fnName: string, person: Pick<UserInfo, 'id' | 'role' | 'name'>): Promise<{ fn: QualifiedName; version: number }> {
  const name = QualifiedName.safeParse(fnName);
  const fn = name.success ? await deps.catalog().fn(name.data) : undefined;
  if (fn === undefined || !(await deps.access(person.id)).seesFn(fn)) throw new InvalidArgs([{ path: 'fn', message: `no such fn: ${fnName}` }]);
  if (fn.origin === 'contract' || !isSavedLlmFn(fn)) throw new RunRefused(fnError('caller', `${fn.name} is not a saved llm fn, so it can't be removed here.`, 'not-saved'));
  const { owner } = await deps.sharing().sharing({ kind: 'fn', fn: fn.name });
  if (owner !== person.id && person.role !== 'admin') throw new RunRefused(fnError('caller', `${fn.name} is not ${person.name}'s: only its owner or an admin may remove it.`, NOT_YOURS));
  const version = Math.max(1, await itemVersionCount(deps.store(), fn.system, 'fns', fn.name));
  const report = await deps.catalog().remove(fn.system, fn.name, person.id);
  const refused = report.refused[0];
  if (refused !== undefined) throw new RunRefused(fnError('caller', refused.problems.join('; '), 'refused'));
  return { fn: fn.name, version };
}

/** Register the llm fns. */
export function registerLlmFns(fns: HubFns, deps: LlmFnDeps): void {
  fns.register(hub.fns.llm_save, async (args, ctx) => {
    // gin reads an absent optional as undefined: the spec is read from its JSON
    const saved = await saveLlmFn(deps, LlmFnSpec.parse(plainJson(args)), ctx.request.run.user);
    ctx.undoWith({ fn: saved.fn, version: saved.version, created: saved.created });
    return saved;
  });
  fns.registerUndo(hub.fns.llm_save, SavedFn, (payload, ctx) => undoSave(deps, payload, ctx));
  fns.registerAsks(hub.fns.llm_save, (args) => saveAsks(LlmFnSpec.parse(plainJson(args))));

  fns.register(hub.fns.llm_try, (args, ctx) => tryLlmFn(deps, LlmFnTryArgs.parse(plainJson(args)), ctx.request.run.user));

  fns.register(hub.fns.llm_remove, async (args, ctx) => {
    const removed = await removeLlmFn(deps, args.fn, ctx.request.run.user);
    ctx.undoWith(removed);
    return removed;
  });
  fns.registerUndo(hub.fns.llm_remove, RemovedFn, (payload, ctx) => undoRemove(deps, payload, ctx));

  fns.register(hub.fns.make_llm, (args, ctx) => makeLlm(deps, MakeLlmArgs.parse(plainJson(args)), ctx));
}

// ─── hub/make_llm: the authoring agent ──────────────────────────────────────

/** A draft as the agent writes it. */
export interface LlmDraft {
  readonly name: string;
  readonly description: string;
  /** For callers: when to use it and what it gives back. */
  readonly usage: string;
  /** The prompt; reads args as {{args.<name>}}. */
  readonly instructions: string;
  /** The fns it may call. */
  readonly fns: string[];
  /** Args to try it with, by name. */
  readonly sample: Record<string, Json>;
}

/** The signature the agent declared. */
export interface LlmSignature {
  readonly args: GinTypeDef;
  readonly returns: GinTypeDef;
}

/** What one authoring run works with: the hub, its run, and the fn being changed. */
export interface LlmAuthoringState {
  signature?: LlmSignature;
  readonly editing?: { readonly fn: QualifiedName; readonly spec: LlmFnSpec } | undefined;
  /** Search the fns it may call: lines for the model. */
  search(text: string): Promise<{ lines: string[]; names: QualifiedName[] }>;
  /** Fns' signatures and what they do, for the model. */
  load(names: readonly string[]): Promise<{ lines: string[]; loaded: QualifiedName[] }>;
  /** `hub/llm_try`, as a child run. */
  tryDraft(spec: LlmFnTryArgs): Promise<LlmFnTry>;
  /** `hub/llm_save`, as a child run. */
  save(spec: LlmFnSpec): Promise<{ fn: QualifiedName; version: number }>;
  /** An existing saved llm fn's spec, for `reuse`. */
  existing(name: string): Promise<{ fn: QualifiedName; version: number; spec: LlmFnSpec } | string>;
}

const text = { name: 'text' } as const;
const TRIAGE_SIGNATURE: LlmSignature = {
  args: { name: 'obj', props: { message: { type: text } } },
  returns: { name: 'obj', props: { category: { type: { name: 'enum', generic: { V: text }, options: { values: { billing: 'billing', bug: 'bug', question: 'question' } } } }, urgency: { type: { name: 'num', options: { min: 1, max: 5, whole: true } } } } },
};
const TRIAGE_DRAFT: LlmDraft = {
  name: 'triage_ticket', description: 'Sorts a support message into billing, bug or question and rates how urgent it is from 1 to 5.',
  usage: 'Use it for each support message a person wants sorted. It returns category and urgency.',
  instructions: 'You sort support messages. Read the message below, decide whether it is about billing, a bug or a question, and rate how urgent it is from 1 (can wait) to 5 (on fire).\n\nMessage:\n{{args.message}}',
  fns: [], sample: { message: 'I was charged twice this month and need the extra charge refunded today.' },
};

/** The agent's job, step by step, with its example calls written for the model it goes to. */
const INSTRUCTIONS = (show: ShowArgs): string => [
  'You make one llm fn for the request below: a saved prompt with typed args and a typed answer, which a person, a program or a schedule will call again with new input. Another model runs the prompt each time, seeing only the args and the prompt (never this conversation), and may call the fns you list. You work only through the steps below (search, load, signature, draft, save), in order, and finish by calling save (or reuse).',
  '',
  `1. search ${show('search', { text: '<what it needs, in a few words>' })}: lists fns it may call and llm fns that may already do it. If a saved llm fn already does the whole request, call reuse ${show('reuse', { fn: '<its name>' })} and stop. Search once or twice; an llm fn often needs no fns at all.`,
  `2. load ${show('load', { fns: ['<system/name>'] })} each fn it will call, to see its signature. Then signature: the args (an obj type, one prop per input the request names) and returns (text for a free answer; an obj of named fields for a structured one: enums for a fixed set of choices, num with min and max for a score).`,
  `   Gin types: text {"name":"text"}, number {"name":"num"} (options min, max, whole), yes/no {"name":"bool"}, a choice {"name":"enum","generic":{"V":{"name":"text"}},"options":{"values":{"a":"a","b":"b"}}}, a list {"name":"list","generic":{"V":<type>}}, an optional arg {"name":"optional","generic":{"T":<type>}}, an object {"name":"obj","props":{"<field>":{"type":<type>,"docs":"<what it holds>"}}}.`,
  '3. draft the whole fn. The draft step takes ONE arg, draft, holding: name (snake_case, after what it does), description (one sentence: what it gives back), usage (for callers: when to use it and what it returns), instructions (the prompt), fns (the qualified names it may call; [] for none) and sample (a realistic value for every required arg).',
  '   The prompt: say what to do and how to judge it, then put each arg where it belongs as {{args.<name>}}; every placeholder must be a declared arg. Don\'t describe the answer\'s format: the returns type is sent to the model for you. If it calls fns, say when to call each and with which args.',
  '   Each draft is checked at once (the prompt rendered with the sample, its fns and model): fix exactly what it lists and send the whole draft again. Never send the same draft twice.',
  `4. When the check is clean, call save ${show('save', {})}, then answer in one line.`,
  'If the request can\'t be an llm fn (a calculation is a code fn; stored data is a table), stop and answer in one line saying so.',
  '',
  `Example. For "sort a support message into billing, bug or question and rate its urgency 1-5": search ${show('search', { text: 'support message triage' })} finds nothing that fits;`,
  `signature ${show('signature', TRIAGE_SIGNATURE)};`,
  `draft ${show('draft', { draft: TRIAGE_DRAFT })};`,
  `then save ${show('save', {})}.`,
].join('\n');

/** `search`: fns it may call, and llm fns that may already do it. */
const searchTool = authoringTool<LlmAuthoringState, LlmDraft, { text: string }>({
  name: 'search', stage: 'find',
  description: 'Search the fns the new llm fn may call, and saved llm fns that may already do the whole request.',
  schema: a.object({ text: a.string().min(1).describe('What to look for, in a few words.') }),
  call: async ({ text: query }, session) => {
    const found = await session.state.search(query);
    session.disclosure.markSearched('fn');
    session.disclosure.markAware('fn', found.names);
    return found.lines.length === 0 ? 'Nothing found. An llm fn often needs no fns: go on with signature.' : `Found:\n${found.lines.join('\n')}`;
  },
});

/** `load`: what each fn takes and gives. */
const loadTool = authoringTool<LlmAuthoringState, LlmDraft, { fns: string[] }>({
  name: 'load', stage: 'inspect',
  description: 'Load fns the new llm fn will call: each one\'s signature and what it does.',
  schema: a.object({ fns: a.array(a.string().min(1)).min(1).describe('Qualified fn names, as search listed them.') }),
  call: async ({ fns }, session) => {
    const loaded = await session.state.load(fns);
    session.disclosure.markLoaded('fn', loaded.loaded);
    return loaded.lines.join('\n');
  },
});

/** `signature`: the args and the answer's type. */
const signatureTool = authoringTool<LlmAuthoringState, LlmDraft, { args: Json; returns: Json }>({
  name: 'signature', stage: 'inspect',
  description: 'Declare the new llm fn\'s args (an obj type) and the type of its answer (text, or an obj of named fields).',
  strict: false,
  schema: a.object({
    args: a.json().describe('An obj gin type: {"name":"obj","props":{"<arg>":{"type":<type>,"docs":"<what it is>"}}}.'),
    returns: a.json().describe('The answer\'s gin type: {"name":"text"} for free text, or an obj of named fields.'),
  }),
  call: ({ args, returns }, session) => {
    const problems: string[] = [];
    const isDef = (value: unknown): value is GinTypeDef => typeof value === 'object' && value !== null && !Array.isArray(value) && 'name' in value && typeof value.name === 'string';
    if (!isDef(args)) problems.push('args must be a gin type: {"name":"obj","props":{…}}.');
    else {
      const problem = ginTypeProblem(args);
      if (problem !== undefined) problems.push(`args: ${problem}`);
      else if (args.name !== 'obj') problems.push('args must be an obj type: one prop per arg.');
    }
    if (!isDef(returns)) problems.push('returns must be a gin type, like {"name":"text"}.');
    else {
      const problem = ginTypeProblem(returns);
      if (problem !== undefined) problems.push(`returns: ${problem}`);
    }
    if (problems.length > 0 || !isDef(args) || !isDef(returns)) throw new Error(`Not declared: ${problems.join(' ')} Fix it and call signature again.`);
    session.state.signature = { args, returns };
    return `Declared. The args are ${declaredArgs(args).join(', ') || '(none)'}: the prompt reads each as {{args.<name>}}. Now write the draft.`;
  },
});

/** The spec a draft makes with the declared signature. */
function draftSpec(draft: LlmDraft, state: LlmAuthoringState): LlmFnSpec {
  const signature = state.signature;
  if (signature === undefined) throw new Error('Declare the signature first.');
  const editing = state.editing?.spec;
  return LlmFnSpec.parse({
    name: draft.name, description: draft.description, usage: draft.usage, args: signature.args, returns: signature.returns, instructions: draft.instructions, fns: draft.fns,
    ...(editing?.model === undefined ? {} : { model: editing.model }), ...(editing?.maxIterations === undefined ? {} : { maxIterations: editing.maxIterations }),
    ...(editing?.limits === undefined ? {} : { limits: editing.limits }), ...(editing?.selfCalls === undefined ? {} : { selfCalls: editing.selfCalls }),
    examples: [{ args: draft.sample, note: 'The example it was written with.' }],
    ...(state.editing === undefined ? {} : { replace: true }),
  });
}

/** The authored answer for a saved or reused llm fn. */
function authoredOf(fn: QualifiedName, version: number, spec: LlmFnSpec, sample: Json, reused: boolean): AuthoredFn {
  const props = declaredArgs(spec.args);
  return {
    fn, version, about: spec.description, reused,
    signature: `${fn}(${props.join(', ')}) → ${spec.returns === undefined || spec.returns.name === 'text' ? 'text' : JSON.stringify(spec.returns)}`,
    call: `${fn}(${JSON.stringify(sample)})`,
  };
}

/** The llm fn authoring agent. Run it with an AI on the hub and an `LlmAuthoringState`. */
export const llmAuthoring = authoringAgent<LlmAuthoringState, LlmDraft>({
  name: 'llm_author',
  description: 'Find or write one llm fn (a prompt with typed args and answer, and the fns it may call) for a request.',
  instructions: INSTRUCTIONS,
  tools: [searchTool, loadTool, signatureTool],
  toolNames: { draft: 'draft', save: 'save' },
  draft: {
    description: 'an llm fn: name, description, usage, the prompt, its fns and sample args.',
    schema: a.object({
      name: a.string().pattern(/^[a-z][a-z0-9_]*$/).describe('snake_case, after what it does.'),
      description: a.string().min(1).describe('One sentence: what it gives back.'),
      usage: a.string().min(1).describe('For callers: when to use it and what it returns.'),
      instructions: a.string().min(1).describe('The prompt; reads args as {{args.<name>}}.'),
      fns: a.array(a.string()).describe('Qualified names of the fns it may call; [] for none.'),
      sample: a.record(a.json()).describe('A realistic value for every required arg, by name.'),
    }),
  },
  async check(draft, session) {
    const state = session.state;
    if (state.signature === undefined) return { problems: ['Declare the signature first (signature), then send the draft again.'] };
    const local = state.editing === undefined ? undefined : splitName(state.editing.fn).local;
    const problems: string[] = [];
    if (local !== undefined && draft.name !== local) problems.push(`Keep the name "${local}": this changes ${state.editing?.fn ?? local}.`);
    const spec = draftSpec(draft, state);
    const tried = await state.tryDraft({ ...spec, sample: draft.sample });
    problems.push(...tried.problems);
    // a new fn's name must be free; the try doesn't check it
    if (state.editing === undefined) {
      const taken = await state.existing(qualify(HUB, draft.name));
      if (typeof taken !== 'string') problems.push(`hub/${draft.name} is taken: pick another name (or reuse it if it does the whole request).`);
    }
    const note = [`The prompt as the model will read it with the sample:\n${tried.prompt}`, ...tried.warnings.map((warning) => `Note: ${warning}`), `Model: ${tried.model}.`].join('\n');
    return { problems, note };
  },
  async save(draft, session) {
    const state = session.state;
    const spec = draftSpec(draft, state);
    const saved = await state.save(spec);
    return authoredOf(saved.fn, saved.version, spec, draft.sample, false);
  },
  async reuse(fn, session) {
    const found = await session.state.existing(fn.includes('/') ? fn : fnOfModelNameByRule(fn) ?? fn);
    if (typeof found === 'string') return found;
    return authoredOf(found.fn, found.version, found.spec, sampleArgs(found.spec.args), true);
  },
});

/** A model link inside the hub: `hub/make_llm`'s model calls go through the LLM gateway, charged to its run. */
export class GatewayModelLink implements ModelLink {
  readonly #gateway: Pick<LlmGateway, 'forward'>;
  readonly #run: RunId;
  readonly #signal: AbortSignal;

  constructor(gateway: Pick<LlmGateway, 'forward'>, run: RunId, signal: AbortSignal) {
    this.#gateway = gateway;
    this.#run = run;
    this.#signal = signal;
  }

  llm(forward: LlmForward, signal?: AbortSignal): AsyncIterable<LlmForwardChunk> {
    return this.#gateway.forward({ ...forward, run: this.#run, system: HUB }, signal === undefined ? this.#signal : AbortSignal.any([signal, this.#signal]));
  }

  model(_forward: ModelForward): Promise<ModelForwardResult> {
    return Promise.reject(new Error('hub/make_llm makes only chat calls.'));
  }

  image(_forward: ImageForwardRequest): AsyncIterable<ImageForwardEvent> {
    return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('hub/make_llm makes only chat calls.')) }) };
  }

  estimate(_forward: ImageForwardRequest): Promise<ImageEstimate> {
    return Promise.reject(new Error('hub/make_llm makes only chat calls.'));
  }

  models(): Promise<HubModelInfo[]> {
    // none listed: every call goes to `hub/auto`, which the hub resolves to its chat model
    return Promise.resolve([]);
  }

  connected(): boolean {
    return true;
  }
}

/** A value as JSON, without the keys whose value is undefined (a parsed spec's absent optionals). */
function plainJson(value: unknown): Json {
  return Json.parse(JSON.parse(JSON.stringify(value)));
}

/** Start a hub fn as a child of `hub/make_llm`'s run and wait for it. */
async function childRun(deps: LlmFnDeps, ctx: HubFnCtx, fn: QualifiedName, args: Json, key: string): Promise<Extract<RunSettled, { status: 'done' }>['result']> {
  const run = ctx.request.run;
  const { settled } = await deps.runs().start({
    fn, args, turn: run.turn, parent: run.id, key, actor: run.user.id, caller: run.user.id, priority: run.priority,
    background: false, handlers: [], ...(run.session === undefined ? {} : { session: run.session }),
  });
  const outcome = await settled;
  if (outcome.status === 'done') return outcome.result;
  if (outcome.status === 'failed') throw new Error(outcome.error.message);
  throw new Error(`${fn} did not finish (${outcome.status}).`);
}

/** `hub/make_llm`: the authoring agent on the hub's models, saving through `hub/llm_save`. */
async function makeLlm(deps: LlmFnDeps, args: MakeLlmArgs, ctx: HubFnCtx): Promise<AuthoredFn> {
  const person = ctx.request.run.user;
  const access = await deps.access(person.id);
  let editing: LlmAuthoringState['editing'];
  if (args.fn !== undefined) {
    const fn = await deps.catalog().fn(args.fn);
    const spec = fn === undefined || !access.seesFn(fn) ? undefined : specOf(fn);
    if (fn === undefined || spec === undefined) throw new RunRefused(fnError('caller', `${args.fn} is not a saved llm fn, so make_llm can't change it.`, 'not-saved'));
    editing = { fn: fn.name, spec };
  }
  let tries = 0;
  const state: LlmAuthoringState = {
    ...(editing === undefined ? {} : { editing, signature: { args: editing.spec.args, returns: editing.spec.returns ?? { name: 'text' } } }),
    search: async (query) => {
      const page = await deps.fns().search.search({ text: query, items: ['fn'], limit: 8 }, { actor: person.id, access, forModel: true, run: ctx.request.run.id });
      const hits = page.items.filter((hit) => hit.item === 'fn' && hit.name !== hub.fns.make_llm.name && !hit.name.startsWith('hub/llm_'));
      return { names: hits.map((hit) => hit.name), lines: hits.map((hit) => `- ${hit.signature ?? hit.name}${hit.kind === LLM_FN_KIND ? ' [llm fn]' : ''}${hit.mode === undefined ? '' : ` (${hit.mode})`}: ${hit.description}`) };
    },
    load: async (names) => {
      const lines: string[] = [];
      const loaded: QualifiedName[] = [];
      for (const given of names) {
        const parsed = QualifiedName.safeParse(given.includes('/') ? given : fnOfModelNameByRule(given) ?? given);
        const record = parsed.success ? await deps.catalog().fn(parsed.data) : undefined;
        if (record === undefined || fnRefusal(record, undefined, access) !== undefined) { lines.push(`${given}: no fn you can use has that name.`); continue; }
        const signature = await deps.catalog().signature(record.name);
        lines.push(`${record.name}(${signature.args.toCode()}) → ${signature.returns.toCode()}: ${record.decl.description}${record.decl.instructions === undefined ? '' : ` ${record.decl.instructions}`}`);
        loaded.push(record.name);
      }
      return { lines, loaded };
    },
    tryDraft: async (spec) => {
      tries += 1;
      return LlmFnTry.parse(await childRun(deps, ctx, hub.fns.llm_try.name, plainJson(spec), `llm_try#${String(tries)}`));
    },
    save: async (spec) => {
      const saved = LlmFnSaved.parse(await childRun(deps, ctx, hub.fns.llm_save.name, plainJson(spec), 'llm_save'));
      return { fn: saved.fn, version: saved.version };
    },
    existing: async (name) => {
      const parsed = QualifiedName.safeParse(name);
      const fn = parsed.success ? await deps.catalog().fn(parsed.data) : undefined;
      const spec = fn === undefined || !access.seesFn(fn) ? undefined : specOf(fn);
      if (fn === undefined || spec === undefined) return `${name} is not a saved llm fn: only an llm fn can be reused.`;
      return { fn: fn.name, version: Math.max(1, await itemVersionCount(deps.store(), fn.system, 'fns', fn.name)), spec };
    },
  };
  let request = args.request;
  if (editing !== undefined) {
    request = `${args.request}\n\nChange ${editing.fn} (keep its name ${splitName(editing.fn).local}). Its signature is declared: args ${JSON.stringify(editing.spec.args)}, returns ${JSON.stringify(editing.spec.returns ?? { name: 'text' })} (declare it again only to change it). Its prompt: ${JSON.stringify(editing.spec.instructions)}. Its fns: ${JSON.stringify(editing.spec.fns)}.`;
  }
  const ai = await hubAiOf({ hub: new GatewayModelLink(deps.gateway(), ctx.request.run.id, ctx.signal) });
  try {
    const { result } = await llmAuthoring.run(ai, request, state);
    return result;
  } catch (error) {
    if (!(error instanceof AuthoringError)) throw error;
    const last = error.problems.length === 0 ? '' : ` Its last problems: ${error.problems.join(' ')}`;
    throw new RunRefused(fnError('caller', `No llm fn was written: ${error.message}${last} Say more exactly what it should do.`, 'not-written'));
  }
}

