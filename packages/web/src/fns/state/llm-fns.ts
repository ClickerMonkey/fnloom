/**
 * Saved llm fns as the web works with them: reading one to edit (`get`), whether a `hub/llm` fn is a saved one the
 * person may edit or only view (`savedOf`, asked once per fn and kept, for the Edit buttons), a dry run (`tryIt`),
 * saving (`save`: the hub's refusal lists every problem, one per line, and sharing with everyone may wait for an
 * admin), running one with args (`run`), any agent run's transcript (`transcript`), and the fns it may call found by
 * the hub's fn search (`fnSource`, for the fn picker), the model categories anyone may pick (`categories`), and the
 * fns the person saved (`mine`, their My fns page). Failures
 * become plain words.
 */
import { ApiError } from '@ayepi/core/client';
import { QualifiedName, type PickOption, type Json, type LlmFnSaved, type LlmFnSpec, type LlmFnSpecInput, type LlmFnTry, type LlmFnTryArgs, type ModelCategoryView, type MyFn, type RunId, type RunTranscript, type TurnId } from '@fnloom/core';
import { problemText } from '../../state/problems.ts';
import type { PickerSource } from '../../ui/picker.ts';
import type { FnsApi } from '../api.ts';

/** The callers the llm fn pages use. */
export type LlmFnsApi = Pick<FnsApi, 'searchFns' | 'llmFnGet' | 'llmFnTry' | 'llmFnSave' | 'llmFnRemove' | 'llmFnRun' | 'runTranscript' | 'modelCategoryList' | 'myFns'>;

/** A saved llm fn as the editor opens it: its spec, its owner, and whether this person may change it. */
export interface LlmFnOpened {
  readonly spec: LlmFnSpec;
  readonly owner: string;
  readonly editable: boolean;
}

/** What saving answered: saved (with its version and warnings), waiting for an approval, or refused with its problems. */
export type LlmFnSaveOutcome =
  | { readonly ok: true; readonly saved: LlmFnSaved }
  | { readonly ok: true; readonly waiting: { readonly run: RunId; readonly message: string } }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Something asked of the hub: its answer, or why not in plain words. */
export type LlmFnOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/** The problems a refusal lists: a 400's message is one problem per line; anything else is one sentence. */
export function refusalProblems(error: unknown, failure: string): string[] {
  if (error instanceof ApiError && error.status === 400 && error.message.trim() !== '') {
    return error.message.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  }
  return [problemText(error, failure)];
}

/** Saved llm fns: read, try, save, run, and transcripts. */
export class LlmFnsStore {
  readonly #api: LlmFnsApi;
  /** Whether each `hub/llm` fn asked about is a saved one, and editable; undefined when it isn't one this person may see. */
  readonly #saved = new Map<QualifiedName, Promise<{ readonly editable: boolean } | undefined>>();
  #categories: Promise<ModelCategoryView[]> | undefined;

  constructor(api: LlmFnsApi) {
    this.#api = api;
  }

  /**
   * The fn picker's source: fns found by the hub's fn search (words and meaning), each with its description; the
   * fns already picked are labelled by name, and one the person can no longer see reads as missing.
   */
  fnSource(): PickerSource {
    const option = (hit: { name: string; description: string }): PickOption => ({ value: hit.name, label: hit.name, hint: hit.description });
    return {
      search: async (text) => (await this.#api.searchFns.call({ items: ['fn'], limit: 20, ...(text.trim() === '' ? {} : { text: text.trim() }) })).items.map(option),
      label: async (values) => {
        if (values.length === 0) { return []; }
        const names = values.slice(0, 100).flatMap((value) => QualifiedName.safeParse(value).data ?? []);
        if (names.length === 0) { return values.map((value) => ({ value, label: value, missing: true })); }
        const page = await this.#api.searchFns.call({ items: ['fn'], names, available: false, limit: names.length });
        return values.map((value) => {
          const hit = page.items.find((item) => item.name === value);
          return hit === undefined ? { value, label: value, missing: true } : option(hit);
        });
      },
    };
  }

  /**
   * The model categories everyone may pick from (their names, what each is for and their models, in order), for the
   * editor's category picker; asked once, and again after a failure. Undefined when they can't be read.
   */
  async categories(): Promise<readonly ModelCategoryView[] | undefined> {
    this.#categories ??= this.#api.modelCategoryList.call({});
    try {
      return await this.#categories;
    } catch {
      this.#categories = undefined;
      return undefined;
    }
  }

  /** The fns this person saved (llm fns, code fns, api fns, …), newest change first, for their My fns page. */
  async mine(): Promise<LlmFnOutcome<readonly MyFn[]>> {
    try {
      return { ok: true, value: await this.#api.myFns.call({}) };
    } catch (error) {
      return { ok: false, problem: problemText(error, "Couldn't load your fns.") };
    }
  }

  /** A saved llm fn to edit, or why it can't be opened. */
  async get(fn: QualifiedName): Promise<LlmFnOutcome<LlmFnOpened>> {
    try {
      const opened = await this.#api.llmFnGet.call({ fn });
      return { ok: true, value: opened };
    } catch (error) {
      return { ok: false, problem: problemText(error, `Couldn't open ${fn}.`) };
    }
  }

  /** Whether a `hub/llm` fn is a saved llm fn (and whether this person may edit it); asked once per fn. */
  savedOf(fn: QualifiedName): Promise<{ readonly editable: boolean } | undefined> {
    let known = this.#saved.get(fn);
    if (known === undefined) {
      known = this.#api.llmFnGet.call({ fn }).then((opened) => ({ editable: opened.editable }), () => undefined);
      this.#saved.set(fn, known);
    }
    return known;
  }

  /** A dry run: the prompt rendered, the fns it would get, the model, problems and warnings. Calls no model. */
  async tryIt(args: LlmFnTryArgs): Promise<LlmFnOutcome<LlmFnTry>> {
    try {
      return { ok: true, value: await this.#api.llmFnTry.call(args) };
    } catch (error) {
      return { ok: false, problem: refusalProblems(error, "Couldn't try it.").join(' ') };
    }
  }

  /** Save it (`replace` saves over the one of its name). The hub lists every problem at once when it refuses. */
  async save(spec: LlmFnSpecInput): Promise<LlmFnSaveOutcome> {
    try {
      const answer = await this.#api.llmFnSave.call(spec);
      if (answer.saved !== undefined) {
        this.#saved.delete(answer.saved.fn);
        return { ok: true, saved: answer.saved };
      }
      if (answer.waiting !== undefined) { return { ok: true, waiting: answer.waiting }; }
      return { ok: false, problems: ["The hub didn't say whether it was saved."] };
    } catch (error) {
      return { ok: false, problems: refusalProblems(error, "Couldn't save it.") };
    }
  }

  /** Remove a saved llm fn (its owner or an admin). */
  async remove(fn: QualifiedName): Promise<LlmFnOutcome<{ readonly version: number }>> {
    try {
      const removed = await this.#api.llmFnRemove.call({ fn });
      this.#saved.delete(fn);
      return { ok: true, value: { version: removed.version } };
    } catch (error) {
      return { ok: false, problem: refusalProblems(error, "Couldn't remove it.").join(' ') };
    }
  }

  /** Run a saved llm fn with args, in a turn of the person's (its spend is recorded): its run and turn. */
  async run(fn: QualifiedName, args: Json): Promise<LlmFnOutcome<{ readonly run: RunId; readonly turn: TurnId }>> {
    try {
      return { ok: true, value: await this.#api.llmFnRun.call({ fn, args }) };
    } catch (error) {
      return { ok: false, problem: refusalProblems(error, "Couldn't run it.").join(' ') };
    }
  }

  /** An agent run's transcript: its prompt, messages, fn calls and answer. */
  async transcript(run: RunId): Promise<LlmFnOutcome<RunTranscript>> {
    try {
      return { ok: true, value: await this.#api.runTranscript.call({ run }) };
    } catch (error) {
      return { ok: false, problem: problemText(error, "Couldn't load the transcript.") };
    }
  }
}
