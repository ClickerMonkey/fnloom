/**
 * A sync the browser runs for a source it lists (a folder on this computer, or picked files): it starts the sync, sends
 * the walk's names a page at a time, and uploads each file the hub wants (the answer to a page, or a `wanted` event as
 * the decider decides), a few at a time, handing each over with `sourceFileReady`. It ends once the walk is sent,
 * nothing is left to upload, and the hub says it has nothing more to ask (the source is no longer listing or deciding,
 * and `sourceWanted` lists nothing). A tab closed part-way leaves the hub's ledger knowing what is still wanted:
 * `resume` uploads those without listing again. A dry run (`preview`) sends the names to `previewSourceList` instead,
 * which keeps nothing, and adds the pages up.
 */
import type { ContentRef, ContextSourceId, SourcePreview, SourceState, SourceSyncId } from '@fnloom/core';
import { shallowRef } from 'vue';
import type { FileSender } from '../../../chat/api.ts';
import { problemText } from '../../../state/problems.ts';
import type { SourceEvents, SourcesApi } from '../api.ts';
import { addPreviews, emptyPreview } from './sources.ts';
import { pages, type WalkedFile } from './walk.ts';

/** The callers a browser sync uses. */
export type SyncApi = Pick<SourcesApi, 'sync' | 'preview' | 'listPage' | 'wanted' | 'ready' | 'upload' | 'uploaded'>;

/** Where a browser sync is. */
export interface SyncProgress {
  readonly source: ContextSourceId;
  readonly phase: 'starting' | 'listing' | 'uploading' | 'waiting' | 'done' | 'failed' | 'cancelled';
  readonly sync?: SourceSyncId | undefined;
  /** Names sent. */
  readonly listed: number;
  /** Files the hub asked for, uploaded, and failed (with the last problem). */
  readonly wanted: number;
  readonly uploaded: number;
  readonly failed: number;
  /** Wanted files this walk didn't find (gone since, or picked from elsewhere). */
  readonly missing: number;
  readonly problem?: string | undefined;
}

/** What a browser sync needs. */
export interface ClientSyncDeps {
  readonly api: SyncApi;
  readonly sender: FileSender;
  readonly events: SourceEvents;
  /** How many uploads run at once (default 3). */
  readonly concurrency?: number;
}

/** How often a sync that waits on the hub asks again what is wanted (ms), in case a live event was missed. */
const RECHECK = 5_000;

/** States in which the hub may still decide files, so more may be wanted. */
const BUSY: ReadonlySet<SourceState> = new Set(['listing', 'deciding']);

/** Upload one file and return its content ref (the hub presigns, the bytes go there, the hub hashes them). */
export async function uploadBlob(api: Pick<SyncApi, 'upload' | 'uploaded'>, sender: FileSender, blob: Blob, name: string, signal: AbortSignal): Promise<ContentRef> {
  const mime = blob.type === '' ? 'application/octet-stream' : blob.type;
  const { url, upload } = await api.upload.call({ name, mime, size: blob.size });
  await sender.put(url, blob, () => undefined, signal);
  return api.uploaded.call({ upload });
}

/** One browser sync (or resume) of one source. */
export class ClientSync {
  readonly #deps: ClientSyncDeps;
  readonly progress = shallowRef<SyncProgress | undefined>(undefined);
  #abort: AbortController | undefined;

  constructor(deps: ClientSyncDeps) {
    this.#deps = deps;
  }

  /** Whether one is running now. */
  get running(): boolean {
    const phase = this.progress.value?.phase;
    return phase !== undefined && phase !== 'done' && phase !== 'failed' && phase !== 'cancelled';
  }

  /** Stop the running sync (the hub keeps what was sent; a resume picks up the rest). */
  cancel(): void {
    this.#abort?.abort();
  }

  /** Start a sync and send the walk, uploading what the hub wants. */
  run(source: ContextSourceId, rows: AsyncIterable<WalkedFile>): Promise<SyncProgress> {
    return this.#go(source, async (state) => {
      const started = await this.#deps.api.sync.call({ source });
      if (started.sync === undefined) { throw new Error('The hub didn’t start a sync.'); }
      state.sync = started.sync.id;
      this.#set(state, { phase: 'listing', sync: state.sync });
      for await (const page of pages(rows)) {
        state.signal.throwIfAborted();
        for (const row of page.rows) { if (row.read !== undefined) { state.readers.set(row.listed.path, row.read); } }
        const answer = await this.#deps.api.listPage.call({ source, sync: state.sync, files: page.rows.map((row) => row.listed), done: page.done });
        this.#set(state, { listed: (this.progress.value?.listed ?? 0) + page.rows.length });
        state.want(answer.wanted);
      }
    });
  }

  /** Upload what the hub still wants from an earlier sync (the tab was closed part-way), finding the files in `rows`. */
  resume(source: ContextSourceId, rows: AsyncIterable<WalkedFile>): Promise<SyncProgress> {
    return this.#go(source, async (state) => {
      const wanted = await this.#deps.api.wanted.call({ source });
      if (wanted.sync === undefined || wanted.paths.length === 0) { return; }
      state.sync = wanted.sync;
      const asked = new Set(wanted.paths);
      for await (const row of rows) { if (row.read !== undefined && asked.has(row.listed.path)) { state.readers.set(row.listed.path, row.read); } }
      this.#set(state, { phase: 'uploading', sync: state.sync });
      state.want(wanted.paths);
    });
  }

  /** A dry run of the walk: each page previewed (nothing kept), added up. `sample` asks the decider about the first page. */
  async preview(source: ContextSourceId, rows: AsyncIterable<WalkedFile>, sample = false): Promise<SourcePreview> {
    let total = emptyPreview();
    let first = true;
    for await (const page of pages(rows)) {
      if (page.rows.length === 0 && !first) { continue; }
      const one = await this.#deps.api.preview.call({ source, files: page.rows.map((row) => row.listed), ...(sample && first ? { sample: true } : {}) });
      total = addPreviews(total, one);
      first = false;
    }
    return total;
  }

  /** Run a sync's listing (`list`), then upload until the hub wants nothing more. */
  async #go(source: ContextSourceId, list: (state: RunState) => Promise<void>): Promise<SyncProgress> {
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    this.progress.value = { source, phase: 'starting', listed: 0, wanted: 0, uploaded: 0, failed: 0, missing: 0 };
    const state = new RunState(abort.signal, (paths) => { this.#set(state, { wanted: (this.progress.value?.wanted ?? 0) + paths }); });
    const stop = this.#deps.events((event) => {
      if (event.source !== source) { return; }
      const change = event.change;
      if (change.type === 'wanted' && change.sync === state.sync) { state.want(change.paths); }
      if (change.type === 'progress') { state.hubState(change.state); }
    });
    const workers: Promise<void>[] = [];
    try {
      const listing = list(state).then(() => { state.listed = true; state.wake(); });
      for (let i = 0; i < (this.#deps.concurrency ?? 3); i++) { workers.push(this.#worker(source, state)); }
      await listing;
      if (state.sync === undefined) { state.stopped = true; state.wake(); }
      await Promise.all(workers);
      return this.#finish(state, 'done');
    } catch (error) {
      state.stopped = true;
      state.wake();
      await Promise.allSettled(workers);
      if (abort.signal.aborted) { return this.#finish(state, 'cancelled'); }
      return this.#finish(state, 'failed', problemText(error, 'The sync stopped.'));
    } finally {
      stop();
    }
  }

  /** Upload wanted files one after another until nothing is left and the hub asks for nothing more. */
  async #worker(source: ContextSourceId, state: RunState): Promise<void> {
    for (;;) {
      const path = state.queue.shift();
      if (path === undefined) {
        if (state.stopped) { return; }
        if (state.listed && state.inFlight === 0 && state.sync !== undefined && !state.checking) {
          // nothing queued: ask the hub once whether anything is still wanted, then end when it is settled
          state.checking = true;
          const more = await this.#deps.api.wanted.call({ source, sync: state.sync }).catch((): { paths: string[] } => ({ paths: [] }));
          state.checking = false;
          const fresh = more.paths.filter((one) => !state.done.has(one) && !state.queued.has(one));
          if (fresh.length > 0) { state.want(fresh); continue; }
          if (!state.hubBusy) { state.stopped = true; state.wake(); return; }
          this.#set(state, { phase: 'waiting' });
        }
        await state.next();
        continue;
      }
      state.inFlight++;
      this.#set(state, { phase: 'uploading' });
      try {
        const read = state.readers.get(path);
        if (read === undefined) { this.#set(state, { missing: (this.progress.value?.missing ?? 0) + 1 }); continue; }
        const blob = await read();
        const content = await uploadBlob(this.#deps.api, this.#deps.sender, blob, path.slice(path.lastIndexOf('/') + 1), state.signal);
        if (state.sync === undefined) { return; }
        await this.#deps.api.ready.call({ source, sync: state.sync, path, content });
        this.#set(state, { uploaded: (this.progress.value?.uploaded ?? 0) + 1 });
      } catch (error) {
        if (state.signal.aborted) { throw error; }
        this.#set(state, { failed: (this.progress.value?.failed ?? 0) + 1, problem: problemText(error, `Couldn’t upload ${path}.`) });
      } finally {
        state.done.add(path);
        state.inFlight--;
        state.wake();
      }
    }
  }

  #set(state: RunState, patch: Partial<SyncProgress>): void {
    const now = this.progress.value;
    if (now === undefined) { return; }
    this.progress.value = { ...now, ...patch, ...(state.sync === undefined ? {} : { sync: state.sync }) };
  }

  #finish(state: RunState, phase: SyncProgress['phase'], problem?: string): SyncProgress {
    this.#set(state, { phase, ...(problem === undefined ? {} : { problem }) });
    const done = this.progress.value;
    if (done === undefined) { throw new Error('no sync'); }
    return done;
  }
}

/** One run's shared state: the queue, what was done, and a way for workers to wait for more. */
class RunState {
  readonly signal: AbortSignal;
  readonly readers = new Map<string, () => Promise<Blob>>();
  readonly queue: string[] = [];
  readonly queued = new Set<string>();
  readonly done = new Set<string>();
  sync: SourceSyncId | undefined;
  listed = false;
  stopped = false;
  checking = false;
  inFlight = 0;
  /** The hub may still decide files (it said it is listing or deciding, or hasn't said yet). */
  hubBusy = true;
  #waiters: (() => void)[] = [];
  readonly #counted: (added: number) => void;

  constructor(signal: AbortSignal, counted: (added: number) => void) {
    this.signal = signal;
    this.#counted = counted;
    signal.addEventListener('abort', () => { this.stopped = true; this.wake(); }, { once: true });
  }

  want(paths: readonly string[]): void {
    let added = 0;
    for (const path of paths) {
      if (this.queued.has(path) || this.done.has(path)) { continue; }
      this.queued.add(path);
      this.queue.push(path);
      added++;
    }
    if (added > 0) { this.#counted(added); this.wake(); }
  }

  hubState(state: SourceState): void {
    this.hubBusy = BUSY.has(state);
    this.wake();
  }

  /** Wait for a change (more wanted, the hub's state), or `RECHECK` ms, whichever comes first. */
  next(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#waiters = this.#waiters.filter((one) => one !== done); resolve(); }, RECHECK);
      const done = (): void => { clearTimeout(timer); resolve(); };
      this.#waiters.push(done);
    });
  }

  wake(): void {
    const waiting = this.#waiters;
    this.#waiters = [];
    for (const resolve of waiting) { resolve(); }
  }
}
