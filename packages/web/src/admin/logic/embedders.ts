/**
 * The index's embedders, pure: the pair an admin picks (a document and a query embedder in one vector space), the
 * embedders as select options with why one can't be picked, the pair checked as the hub checks it
 * (`embedderPairProblem`), the space being built in words, and each pool's instances.
 */
import { embedderPairProblem, type EmbedderChoice, type EmbedderOption, type EmbedderView, type PoolMemberStatus, type QualifiedName } from '@fnloom/core';
import type { SelectOption } from '../../ui/index.ts';

/** The form as chosen: a document and a query embedder ('' for none yet). */
export interface EmbedderDraft {
  readonly document: string;
  readonly query: string;
}

/** The form filled from the setting. */
export function embedderDraft(view: EmbedderView | undefined): EmbedderDraft {
  return { document: view?.value.document ?? '', query: view?.value.query ?? '' };
}

/** What a choice reads as: its name, size and instances. */
function optionLabel(option: EmbedderOption): string {
  const name = option.name === option.embedder ? option.name : `${option.name} (${option.embedder})`;
  const pool = option.providers.length > 1 ? ` · ${option.providers.length} instances` : '';
  return `${name} · ${option.dimensions} dims${pool}${option.unavailable === undefined ? '' : ` · ${option.unavailable}`}`;
}

/** The embedders to pick from (text ones first), keeping a chosen one that isn't connected. */
export function embedderChoices(options: readonly EmbedderOption[], chosen: string): SelectOption<string>[] {
  const listed = [...options].sort((a, b) => Number(a.unavailable !== undefined) - Number(b.unavailable !== undefined) || a.embedder.localeCompare(b.embedder))
    .map((option) => ({ value: option.embedder, label: optionLabel(option), ...(option.unavailable === undefined ? {} : { disabled: true }) }));
  const missing = chosen !== '' && !options.some((option) => option.embedder === chosen) ? [{ value: chosen, label: `${chosen} · not connected` }] : [];
  return [{ value: '', label: 'Pick a model' }, ...missing, ...listed];
}

/** The form read into the pair, or its one problem (the hub's own check, against the embedders connected now). */
export function embedderChoiceOf(draft: EmbedderDraft, options: readonly EmbedderOption[]): { readonly ok: true; readonly value: EmbedderChoice } | { readonly ok: false; readonly problem: string } {
  if (draft.document === '' || draft.query === '') { return { ok: false, problem: 'Pick the model for documents and for searches (usually the same one).' }; }
  const value: EmbedderChoice = { document: qualified(draft.document), query: qualified(draft.query) };
  const problem = embedderPairProblem(value, options);
  return problem === undefined ? { ok: true, value } : { ok: false, problem };
}

/** A picked option's name, as the options hold it. */
function qualified(name: string): QualifiedName {
  const at = name.indexOf('/');
  return `${name.slice(0, at)}/${name.slice(at + 1)}`;
}

/** The setting in words, for its row. */
export function embedderText(view: EmbedderView | undefined): string {
  if (view === undefined) { return 'Not loaded yet'; }
  const { document, query } = view.value;
  const pair = document === query ? document : `${document} for documents, ${query} for searches`;
  if (view.building !== undefined) { return `${pair} · embedding everything: ${buildText(view)}`; }
  if (view.problem !== undefined) { return `${pair} · ${view.problem}`; }
  return `${pair} · ${view.meaning ? 'search finds things by meaning' : 'not connected: search finds words only'}`;
}

/** How far the space being built has got, in words. */
export function buildText(view: Pick<EmbedderView, 'building'>): string {
  const build = view.building;
  if (build === undefined) { return ''; }
  return `${build.items - build.pending} of ${build.items}`;
}

/** Whether the chosen pair is the one searching now. */
export function embedderWorks(view: EmbedderView | undefined): boolean {
  return view !== undefined && view.problem === undefined && view.meaning && view.building === undefined;
}

/** One instance of a pool in words: its state, what it did, and how fast. */
export function memberText(member: PoolMemberStatus): string {
  const state = member.state === 'up' ? 'up' : member.state === 'probing' ? 'being tried again' : 'left out after a failure';
  const speed = member.throughput === undefined ? '' : ` · ${member.throughput}/s`;
  const busy = member.inFlight > 0 ? ` · ${member.inFlight} running` : '';
  return `${state} · ${member.done} embedded${speed}${busy}${member.failed > 0 ? ` · ${member.failed} failed` : ''}`;
}

/** The link to the Ollama page with its setup of local search open. */
export const LOCAL_SEARCH_SETUP = '/s/ollama/servers?setup=search';

/** The system that runs Ollama, which local search is set up with. */
export const OLLAMA_SYSTEM_NAME = 'ollama';

/**
 * How far the Ollama system is on this hub, for setting up local search: not added (`absent`), added and on its way to
 * connecting (`starting`), connected and waiting for an admin to approve what it can do (`review`), or live (`ready`,
 * its page sets up the rest).
 */
export type OllamaStage = 'absent' | 'starting' | 'review' | 'ready';

/** The stage from the system's status (absent: never added) and its review's stage (absent: not paired yet). */
export function ollamaStage(status: string | undefined, review: 'installed' | 'live' | undefined): OllamaStage {
  if (status === undefined || status === 'removed') { return 'absent'; }
  if (review === 'live') { return status === 'connected' ? 'ready' : 'starting'; }
  return review === 'installed' && status !== 'pairing' ? 'review' : 'starting';
}

/** The first steps of local search, done or not: the Ollama system added, then approved (the rest is on its page). */
export function localSearchSteps(stage: OllamaStage): ReadonlyArray<{ readonly id: 'add' | 'approve' | 'continue'; readonly label: string; readonly done: boolean }> {
  const at = ['absent', 'starting', 'review', 'ready'].indexOf(stage);
  return [
    { id: 'add', label: 'Add the Ollama system to this hub', done: at >= 1 },
    { id: 'approve', label: 'Approve what it can do', done: at >= 3 },
    { id: 'continue', label: 'Install Ollama and EmbeddingGemma on its page, each step approved there', done: false },
  ];
}

/** The config the Ollama system is added with: an Ollama it installs in its own data folder, started only on request. */
export const OLLAMA_SETUP_CONFIG = { server: { mode: 'managed', autoStart: false } } as const;
