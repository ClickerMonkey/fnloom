/**
 * Deciding which files a context source imports, from their names only (never their content): by the Source file
 * picker role's decision model (`source_pick`, else the Decisions role's), one yes/no question per file, in calls of
 * as many files as the model takes (`maxQuestions`, at most 256); or by a chat model (an LLM: the Context metadata
 * role's, or the source's own choice) given the instructions and up to `llmBatch` names per call (256 by default),
 * answering include or not with a reason, as structured output.
 *
 * Each question names the file, its type, size and date, the folder it is in and a few other names in that folder, so
 * instructions like "skip generated files" or "only the final version" can work. Folders are asked about too when many
 * files wait under one: a folder decided out rules out everything under it without asking about each file.
 */
import { a } from '@aeye/schema';
import {
  crawlBatchSize, extensionOf, fileFamilyOf, SOURCE_LLM_BATCH, yesProbability,
  type AttributionShare, type ContextAttribution, type ContextReceiptId, type ContextSourceRecord, type DecisionQuestion, type ModelCallId, type ResolvedRole, type RoleModel, type SourceFileRecord, type Usd,
} from '@fnloom/core';
import type { LlmGateway } from '../execution/index.ts';
import type { Decider, DecisionModel, ModelSite } from '../models/index.ts';
import { structuredAnswer } from '../models/structured.ts';

/** The purposes the picker's model calls are recorded with. */
export const SOURCE_PICK_PURPOSE = 'source-pick';
export const SOURCE_LLM_PURPOSE = 'source-llm';

/** The most other names of a file's folder a question shows. */
const SIBLINGS = 10;

/** One file's answer: in or out, why (an LLM) or how sure (a decision model), and the call that gave it. */
export interface Picked {
  readonly include: boolean;
  readonly probability?: number;
  readonly reason?: string;
  readonly call?: ModelCallId;
}

/** A batch's answers by path, and what the batch cost. Files missing from an answer stay undecided. */
export interface PickedBatch {
  readonly answers: ReadonlyMap<string, Picked>;
  readonly cost: Usd;
  readonly calls: number;
  /** Who decided, as the ledger says it: `model:source_pick`, `llm:<model>`. */
  readonly by: string;
}

/** The picker that is set up for a source, or why none can decide now. */
export type PickerChoice =
  | { readonly by: 'model'; readonly model: DecisionModel; readonly batch: number }
  | { readonly by: 'llm'; readonly model: ResolvedRole; readonly batch: number }
  | { readonly problem: string };

/** What the picker uses. */
export interface PickDeps {
  readonly decider: () => Pick<Decider, 'model' | 'ask'>;
  /** The source file picker role's own model, when one is set (else the Decisions role's decides). */
  readonly pickChoice: () => Promise<RoleModel | undefined>;
  readonly llm: () => Pick<LlmGateway, 'chat'>;
  /** The chat model an LLM source uses when it names none: the Context metadata role's. */
  readonly llmModel: () => Promise<ResolvedRole | undefined>;
}

/** What a decision model reads in every call: what it decides, and the person's instructions. */
export function pickInput(source: Pick<ContextSourceRecord, 'name' | 'decide'>): string {
  return [
    `You decide which files from "${source.name}" an AI agent harness imports as context: knowledge agents can read later.`,
    'Each question names one file (or a folder), its type, size and date, the folder it is in and some other names in that folder. You never see the content: decide from the names alone.',
    'A folder question asks whether anything under that folder is worth importing; answering no leaves out everything under it.',
    '',
    'The person\'s instructions for what to import:',
    source.decide.logic.trim() === '' ? '(none given: import files that hold knowledge a person or agent would look up; leave out generated, temporary, duplicate and binary-only files)' : source.decide.logic.trim(),
  ].join('\n');
}

/** A file's line: its path, type, size and date. */
function fileLine(file: Pick<SourceFileRecord, 'path' | 'dir' | 'size' | 'modified'>): string {
  if (file.dir) return `folder "${file.path}/"`;
  const ext = extensionOf(file.path);
  const family = fileFamilyOf(file.path);
  const size = file.size >= 1024 * 1024 ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `${String(Math.max(1, Math.round(file.size / 1024)))} KB`;
  const date = file.modified === undefined ? '' : `, modified ${new Date(file.modified).toISOString().slice(0, 10)}`;
  return `"${file.path}" (${ext === '' ? 'no extension' : ext}${family === undefined ? '' : `, ${family}`}, ${size}${date})`;
}

/** The folder of a path ('' at the top). */
export function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** The question about one file or folder, with a few names beside it. */
export function pickQuestion(file: Pick<SourceFileRecord, 'path' | 'dir' | 'size' | 'modified'>, siblings: readonly string[]): DecisionQuestion {
  const folder = folderOf(file.path);
  const others = siblings.filter((name) => name !== file.path).slice(0, SIBLINGS).map((name) => name.slice(name.lastIndexOf('/') + 1));
  const where = folder === '' ? 'It is at the top of the source.' : `It is in the folder "${folder}/".`;
  const beside = others.length === 0 ? '' : ` Other names there: ${others.join(', ')}.`;
  const ask = file.dir ? 'Is anything under this folder worth importing as context, by the instructions?' : 'Should this file be imported as context, by the instructions?';
  return { type: 'predicate', instructions: `The ${fileLine(file)}. ${where}${beside}\n\n${ask}` };
}

/** What an LLM answers about a batch of names. */
const LlmPicks = structuredAnswer(a.object({
  files: a.array(a.object({
    path: a.string().describe('The file\'s path exactly as it was given.'),
    include: a.boolean().describe('Whether to import it as context, by the instructions.'),
    reason: a.string().describe('Why, in one short sentence.'),
  })).describe('One entry per file given, in the order given.'),
}));

/** What an LLM reads: the same task, every name in the batch. */
export function llmPrompt(source: Pick<ContextSourceRecord, 'name' | 'decide'>, files: ReadonlyArray<Pick<SourceFileRecord, 'path' | 'dir' | 'size' | 'modified'>>): string {
  return [pickInput(source), '', 'Decide each of these:', ...files.map((file) => `- ${fileLine(file)}`)].join('\n');
}

/** Choosing and asking the picker. */
export class SourcePicker {
  readonly #deps: PickDeps;

  constructor(deps: PickDeps) {
    this.#deps = deps;
  }

  /** The picker a source uses now, with its batch size, or why it can't decide. */
  async choose(source: ContextSourceRecord): Promise<PickerChoice> {
    if (source.decide.by === 'llm') {
      const own = source.decide.llmModel;
      const model = own === undefined ? await this.#deps.llmModel() : { model: own, provider: '' };
      if (model === undefined) return { problem: 'No chat model is set to decide with: set the Context metadata role, or choose a model for this source.' };
      return { by: 'llm', model, batch: source.decide.llmBatch };
    }
    if (source.decide.by === 'none') return { problem: 'This source imports every file its rules let through.' };
    const choice = await this.#deps.pickChoice();
    const model = await this.#deps.decider().model(choice);
    if ('problem' in model) return { problem: `${model.problem} (The Source file picker role uses the Decisions role's model when it has none of its own.)` };
    const threshold = source.decide.threshold ?? model.threshold;
    // batches of what the model takes in one call, at most 256
    return { by: 'model', model: { ...model, threshold }, batch: crawlBatchSize(model.maxQuestions ?? SOURCE_LLM_BATCH) };
  }

  /**
   * Ask about one batch. `siblings` gives the other names in each file's folder. Answers that miss a file leave it
   * undecided.
   */
  async ask(
    source: ContextSourceRecord, choice: Exclude<PickerChoice, { problem: string }>, files: readonly SourceFileRecord[], siblings: (folder: string) => readonly string[], signal: AbortSignal,
    receipt?: ContextReceiptId,
  ): Promise<PickedBatch> {
    // what the calls are for: this source's file decisions, each file's share by its question's characters
    const attribution = (op: 'source-decide' | 'source-llm'): ContextAttribution => ({ op, group: source.group, owner: source.owner, source: source.id, actor: source.owner, ...(receipt === undefined ? {} : { receipt }) });
    if (choice.by === 'model') {
      const questions: Record<string, DecisionQuestion> = {};
      const byKey = new Map<string, string>();
      const shares: AttributionShare[] = [];
      files.forEach((file, i) => {
        const key = `f${String(i)}`;
        const question = pickQuestion(file, siblings(folderOf(file.path)));
        questions[key] = question;
        byKey.set(key, file.path);
        shares.push({ source: source.id, group: source.group, owner: source.owner, sourceFile: file.path, question: key, weight: question.instructions.length });
      });
      const site: ModelSite = { purpose: SOURCE_PICK_PURPOSE, actor: source.owner, attribution: attribution('source-decide'), shares };
      const decided = await this.#deps.decider().ask({ input: pickInput(source), questions, model: { ...choice.model, maxQuestions: choice.batch }, site, signal });
      const answers = new Map<string, Picked>();
      const call = decided.calls[0];
      for (const [key, path] of byKey) {
        const answer = decided.answers[key];
        if (answer === undefined) continue;
        const probability = yesProbability(answer);
        answers.set(path, { include: probability >= choice.model.threshold, probability, ...(call === undefined ? {} : { call }) });
      }
      return { answers, cost: decided.cost, calls: decided.calls.length, by: 'model:source_pick' };
    }
    const site: ModelSite = {
      purpose: SOURCE_LLM_PURPOSE, actor: source.owner, attribution: attribution('source-llm'),
      shares: files.map((file) => ({ source: source.id, group: source.group, owner: source.owner, sourceFile: file.path, weight: file.path.length + 40 })),
    };
    const answer = await this.#deps.llm().chat({
      request: { messages: [{ role: 'user', content: llmPrompt(source, files) }], responseFormat: LlmPicks.responseFormat },
      model: { model: choice.model.model }, ...(choice.model.provider === '' ? {} : { provider: choice.model.provider }),
    }, site, signal);
    const read = LlmPicks.read(answer.value);
    const wanted = new Set(files.map((file) => file.path));
    const answers = new Map<string, Picked>();
    for (const entry of read?.files ?? []) {
      if (!wanted.has(entry.path)) continue;
      answers.set(entry.path, { include: entry.include, reason: entry.reason.trim().slice(0, 500), call: answer.call });
    }
    return { answers, cost: answer.cost, calls: 1, by: `llm:${answer.model}` };
  }
}
