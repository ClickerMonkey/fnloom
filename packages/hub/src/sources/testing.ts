/**
 * The context sources' test rig: the real sources service over the resources rig (real store, library, forms, context
 * and owners), a scripted decision model and chat model, imports run on this process, and helpers that make a zip and
 * walk a "folder" the way the browser does. Tests only.
 */
import JSZip from 'jszip';
import { ActorId, SystemName, type ContentRef, type ContextSourceAddArgs, type DecisionAnswer, type ListedFile, type UserActor } from '@fnloom/core';
import type { NotificationInput } from '../chat/index.ts';
import type { Decider, DecidedAnswers, DecisionModel } from '../models/index.ts';
import { ALICE, BOB, HUB_ACTOR, resourcesRig } from '../resources/testing.ts';
import { InlineImportQueue } from './imports.ts';
import { SourceKinds } from './kinds.ts';
import { SourcePicker } from './pick.ts';
import { AbsoluteRemoval } from './removal.ts';
import { ContextSources } from './service.ts';

/** An admin. */
export const ADMIN = ActorId.parse('act_admin');

/** A decision model that answers each file by a rule over its question, costs what it is told, and keeps every call. */
export class FileDecider implements Pick<Decider, 'model' | 'ask'> {
  /** Each call's questions (their instructions), in order. */
  readonly calls: string[][] = [];
  /** Where each ask was made (its attribution and shares). */
  readonly sites: Array<Parameters<Decider['ask']>[0]['site']> = [];
  cost = 0;
  model_: DecisionModel | undefined;
  rule: (question: string) => number;

  constructor(rule: (question: string) => number, model: DecisionModel = { model: 'pick-model', provider: 'test', threshold: 0.5 }) {
    this.rule = rule;
    this.model_ = model;
  }

  model(): ReturnType<Decider['model']> {
    return Promise.resolve(this.model_ ?? { problem: 'No decision model is set.' });
  }

  ask(request: Parameters<Decider['ask']>[0]): Promise<DecidedAnswers> {
    this.sites.push(request.site);
    const questions = Object.entries(request.questions);
    // what the real decider does: calls of at most the model's questions
    const most = request.model.maxQuestions ?? questions.length;
    const answers: Record<string, DecisionAnswer> = {};
    let calls = 0;
    for (let i = 0; i < questions.length; i += most) {
      const batch = questions.slice(i, i + most);
      this.calls.push(batch.map(([, question]) => question.instructions));
      for (const [name, question] of batch) answers[name] = { type: 'predicate', probability: this.rule(question.instructions) };
      calls += 1;
    }
    return Promise.resolve({ answers, calls: [], cost: this.cost * calls });
  }
}

/** The sources service over the resources rig. */
export async function sourcesRig(options: { readonly decider?: FileDecider; readonly maxFiles?: number; readonly zipMaxBytes?: number } = {}) {
  const r = await resourcesRig({ owners: true });
  for (const [id, name, role] of [[ALICE, 'Alice', 'member'], [BOB, 'Bob', 'member'], [ADMIN, 'Ada', 'admin']] as const) {
    const person: UserActor = { id, kind: 'user', name, email: `${name.toLowerCase()}@example.test`, role, about: '', createdAt: 0, disabled: false };
    await r.store.table('actors').put(person);
  }
  await r.store.table('actors').put({ id: HUB_ACTOR, kind: 'system', system: SystemName.parse('hub'), name: 'hub', about: '', createdAt: 0, disabled: false });
  const decider = options.decider ?? new FileDecider(() => 1);
  const llmModel: { model: { model: string; provider: string } | undefined } = { model: { model: 'meta-model', provider: 'test' } };
  const picker = new SourcePicker({ decider: () => decider, llm: () => r.chat, llmModel: () => Promise.resolve(llmModel.model), pickChoice: () => Promise.resolve(undefined) });
  const removal = new AbsoluteRemoval({ store: r.store, graph: () => r.graph, indexer: () => r.indexer, content: r.content, clock: r.clock, log: r.log });
  const queue = new InlineImportQueue(r.log, 2);
  const notices: NotificationInput[] = [];
  const kinds = new SourceKinds();
  const sources = new ContextSources({
    store: r.store, clock: r.clock, log: r.log, bus: r.bus, hubActor: HUB_ACTOR, owners: () => r.owners, library: () => r.library, forms: () => r.forms, context: () => r.context,
    content: r.content, picker, removal, queue, kinds, notify: (input) => { notices.push(input); return Promise.resolve(); },
    settings: { maxFiles: options.maxFiles ?? 100_000, maxBytes: 50 * 1024 * 1024, ...(options.zipMaxBytes === undefined ? {} : { zipMaxBytes: options.zipMaxBytes }) },
  });
  return { ...r, sources, decider, picker, removal, queue, notices, kinds, llmModel };
}

export type SourcesRig = Awaited<ReturnType<typeof sourcesRig>>;

/** The rig's people: who an upload counts as uploaded by unless a test says. */
const EVERYONE: readonly ActorId[] = [ALICE, BOB, ADMIN];

/** Bytes put in the rig's content store as uploaded by these people (a finished browser upload of theirs). */
export async function putUploaded(r: Pick<SourcesRig, 'content'>, bytes: Uint8Array, mime: string, by: readonly ActorId[] = EVERYONE): Promise<ContentRef> {
  const ref = await r.content.put(bytes, mime);
  for (const actor of by) await r.content.markUploaded(ref.hash, actor);
  return ref;
}

/** A zip of these files (`path → text`), uploaded to the rig's content store. */
export async function zipOf(r: Pick<SourcesRig, 'content'>, files: Readonly<Record<string, string>>, by?: readonly ActorId[]): Promise<ContentRef> {
  const zip = new JSZip();
  for (const [path, text] of Object.entries(files)) zip.file(path, text, { date: new Date(Date.UTC(2026, 10, 1)) });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return putUploaded(r, bytes, 'application/zip', by);
}

/** Bytes kept in the rig's content store, as the browser's upload would leave them. */
export async function uploaded(r: Pick<SourcesRig, 'content'>, text: string, mime = 'text/markdown', by?: readonly ActorId[]): Promise<ContentRef> {
  return putUploaded(r, new TextEncoder().encode(text), mime, by);
}

/** A folder's listing as the browser sends it: its folders, then its files with their sizes. */
export function listing(files: Readonly<Record<string, string>>): ListedFile[] {
  const dirs = new Set<string>();
  for (const path of Object.keys(files)) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  return [
    ...[...dirs].map((path) => ({ path, dir: true, size: 0 })),
    ...Object.entries(files).map(([path, text]) => ({ path, size: new TextEncoder().encode(text).length, modified: Date.UTC(2026, 10, 1) })),
  ];
}

/** A source's add arguments with defaults. */
export function sourceArgs(fields: Partial<ContextSourceAddArgs> = {}): ContextSourceAddArgs {
  return { name: 'Handbook', group: 'shared', kind: 'zip', ...fields };
}

export { ALICE, BOB, HUB_ACTOR };
