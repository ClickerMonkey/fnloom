/**
 * The llm fn page's model: a saved llm fn as its form holds it (`LlmFnDraft`: every field as typed, numbers as text),
 * read from a spec (`draftOf`) and written back as one (`specOf`), the `{{args.x}}` placeholders the prompt box offers
 * as it is typed (`completionAt`, `insertPlaceholder`), and what the page checks before asking the hub (`draftProblems`).
 * Pure, so it is tested alone.
 */
import {
  declaredArgs, Json, LLM_FN_DEFAULT_ITERATIONS, LLM_FN_MAX_ITERATIONS, llmFnNameProblem, type GinTypeDef, type LlmFnSpec, type LlmFnSpecInput,
  type ModelChoice, type QualifiedName, type ShareRule,
} from '@fnloom/core';

/** Where the model comes from: the chat's model (the default), a category's, or one pinned model. */
export type ModelMode = 'default' | 'category' | 'model';

/** Whether the answer is text or has a type of its own. */
export type AnswerMode = 'text' | 'structured';

/** A saved llm fn as its form holds it. */
export interface LlmFnDraft {
  readonly name: string;
  readonly description: string;
  readonly usage: string;
  readonly args: GinTypeDef;
  readonly answer: AnswerMode;
  /** The answer's type when it is structured (kept while text is picked, so switching back loses nothing). */
  readonly returns: GinTypeDef;
  readonly instructions: string;
  readonly fns: readonly QualifiedName[];
  readonly modelMode: ModelMode;
  readonly category: string;
  readonly model: string;
  /** The step limit, spend limit (USD) and timeout (seconds), as typed; '' leaves each to the hub. */
  readonly maxIterations: string;
  readonly maxSpend: string;
  readonly timeout: string;
  /** One example's args (and what it answered), when there is one. */
  readonly example: Json | undefined;
  readonly exampleResult: string;
  readonly share: ShareRule;
}

/** An args type with no args yet. */
export const NO_ARGS: GinTypeDef = { name: 'obj', props: {} };
/** A structured answer to start from: one text field. */
const STARTING_ANSWER: GinTypeDef = { name: 'obj', props: { answer: { type: { name: 'text' } } } };

/** A new llm fn's form: no args, a text answer, the chat's model, private. */
export function blankDraft(): LlmFnDraft {
  return {
    name: '', description: '', usage: '', args: NO_ARGS, answer: 'text', returns: STARTING_ANSWER, instructions: '', fns: [], modelMode: 'default', category: '', model: '',
    maxIterations: '', maxSpend: '', timeout: '', example: undefined, exampleResult: '', share: { visibility: 'private', with: [] },
  };
}

/** Whether a type is plain text (the default answer). */
function isText(def: GinTypeDef | undefined): boolean {
  return def === undefined || (def.name === 'text' && Object.keys(def).length === 1);
}

/** A saved llm fn's spec as its form holds it. */
export function draftOf(spec: LlmFnSpec): LlmFnDraft {
  const blank = blankDraft();
  const model = spec.model;
  const example = spec.examples?.[0];
  return {
    ...blank,
    name: spec.name, description: spec.description, usage: spec.usage ?? '', args: spec.args, instructions: spec.instructions, fns: spec.fns,
    answer: isText(spec.returns) ? 'text' : 'structured', returns: isText(spec.returns) || spec.returns === undefined ? blank.returns : spec.returns,
    modelMode: model === undefined ? 'default' : 'category' in model ? 'category' : 'model' in model ? 'model' : 'default',
    category: model !== undefined && 'category' in model ? model.category : '', model: model !== undefined && 'model' in model ? model.model : '',
    maxIterations: spec.maxIterations === undefined ? '' : String(spec.maxIterations),
    maxSpend: spec.limits?.maxSpend === undefined ? '' : String(spec.limits.maxSpend),
    timeout: spec.limits?.timeout === undefined ? '' : String(Math.round(spec.limits.timeout / 1000)),
    example: example?.args, exampleResult: example?.result === undefined ? '' : typeof example.result === 'string' ? example.result : JSON.stringify(example.result, null, 2),
    share: spec.share ?? blank.share,
  };
}

/** A number typed into a box, or undefined when the box is empty or isn't one. */
function numberOf(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') { return undefined; }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

/** The model choice the form stands for; undefined is the chat's model. */
export function modelChoiceOf(draft: Pick<LlmFnDraft, 'modelMode' | 'category' | 'model'>): ModelChoice | undefined {
  if (draft.modelMode === 'category' && draft.category.trim() !== '') { return { category: draft.category.trim() }; }
  if (draft.modelMode === 'model' && draft.model.trim() !== '') { return { model: draft.model.trim() }; }
  return undefined;
}

/** An example's result as typed: JSON when it reads as JSON, else the text itself. */
function resultOf(text: string): Json | undefined {
  if (text.trim() === '') { return undefined; }
  try {
    const parsed = Json.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : text;
  } catch {
    return text;
  }
}

/** The spec the form stands for; `replace` saves over the llm fn of its name (an edit). */
export function specOf(draft: LlmFnDraft, replace = false): LlmFnSpecInput {
  const maxIterations = numberOf(draft.maxIterations);
  const maxSpend = numberOf(draft.maxSpend);
  const timeout = numberOf(draft.timeout);
  const limits = { ...(maxSpend === undefined ? {} : { maxSpend }), ...(timeout === undefined ? {} : { timeout: Math.round(timeout * 1000) }) };
  const model = modelChoiceOf(draft);
  const result = resultOf(draft.exampleResult);
  return {
    name: draft.name.trim(), description: draft.description.trim(), args: draft.args, instructions: draft.instructions, fns: [...draft.fns],
    ...(draft.usage.trim() === '' ? {} : { usage: draft.usage.trim() }),
    ...(draft.answer === 'structured' ? { returns: draft.returns } : {}),
    ...(model === undefined ? {} : { model }),
    ...(maxIterations === undefined ? {} : { maxIterations: Math.round(maxIterations) }),
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
    ...(draft.example === undefined ? {} : { examples: [{ args: draft.example, ...(result === undefined ? {} : { result }) }] }),
    share: draft.share,
    ...(replace ? { replace: true } : {}),
  };
}

/**
 * What the form can say is wrong before the hub is asked (the hub checks it all again on save): the name, the
 * description and prompt being there, and the limits being numbers in range.
 */
export function draftProblems(draft: LlmFnDraft): string[] {
  const out: string[] = [];
  if (draft.name.trim() === '') { out.push('Give it a name (like triage_ticket).'); } else {
    const problem = llmFnNameProblem(draft.name.trim());
    if (problem !== undefined) { out.push(problem); }
  }
  if (draft.description.trim() === '') { out.push('Say what it does in the description.'); }
  if (draft.instructions.trim() === '') { out.push('Write its prompt.'); }
  const steps = numberOf(draft.maxIterations);
  if (draft.maxIterations.trim() !== '' && (steps === undefined || steps < 1 || steps > LLM_FN_MAX_ITERATIONS || !Number.isInteger(steps))) {
    out.push(`The step limit is a whole number from 1 to ${LLM_FN_MAX_ITERATIONS} (${LLM_FN_DEFAULT_ITERATIONS} when left empty).`);
  }
  const spend = numberOf(draft.maxSpend);
  if (draft.maxSpend.trim() !== '' && (spend === undefined || spend <= 0)) { out.push('The spend limit is an amount in dollars above 0.'); }
  const timeout = numberOf(draft.timeout);
  if (draft.timeout.trim() !== '' && (timeout === undefined || timeout < 1)) { out.push('The timeout is a number of seconds, 1 or more.'); }
  if (draft.modelMode === 'category' && draft.category.trim() === '') { out.push('Pick a model category, or use the chat\'s model.'); }
  if (draft.modelMode === 'model' && draft.model.trim() === '') { out.push('Pick a model, or use the chat\'s model.'); }
  return out;
}

/** The placeholder that reads an arg. */
export function placeholderOf(arg: string): string {
  return `{{args.${arg}}}`;
}

/** The prompt with an arg's placeholder put in at the caret (`start`..`end` replaced), and where the caret goes after it. */
export function insertPlaceholder(text: string, start: number, end: number, arg: string): { readonly text: string; readonly caret: number } {
  const placeholder = placeholderOf(arg);
  return { text: `${text.slice(0, start)}${placeholder}${text.slice(end)}`, caret: start + placeholder.length };
}

/** What the prompt box offers at the caret: the args that fit what is typed after an open `{{`, and the text they replace. */
export interface Completion {
  readonly from: number;
  readonly to: number;
  readonly args: readonly string[];
}

/**
 * The args to offer at the caret, when it sits in an unclosed `{{` (`{{`, `{{ar`, `{{args.ti`): each declared arg whose
 * name starts with what is typed after `args.`, replacing from the `{{` to the caret. Undefined anywhere else.
 */
export function completionAt(text: string, caret: number, args: GinTypeDef): Completion | undefined {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf('{{');
  if (open < 0 || before.slice(open).includes('}}')) { return undefined; }
  const typed = before.slice(open + 2).replace(/^\{/, '').trim();
  if (!/^[\w.]*$/.test(typed)) { return undefined; }
  const declared = declaredArgs(args);
  let word = typed;
  if ('args.'.startsWith(typed)) { word = ''; } else if (typed.startsWith('args.')) { word = typed.slice('args.'.length); }
  const found = declared.filter((name) => name.startsWith(word) && `args.${name}` !== typed);
  return found.length === 0 ? undefined : { from: open, to: caret, args: found };
}
