/**
 * Files staged in the composer: each is uploaded as soon as it is added (the hub presigns a URL, the bytes go
 * there with progress, then the hub hashes them into a content ref), shown as a chip with a progress ring, and sent
 * as a `file` part. Send waits while any is still uploading. `sendFile` is the one upload path, shared with voice.
 *
 * A picture already in the hub is staged ready, with no upload (`stage`: "Add to chat" on a picture, a system's
 * `ChatHost.attach`). A picture can carry marks (`mark`): the browser then makes the marked copy (the picture with its
 * marks drawn in) and uploads it, and the part carries both, so the model sees the marks.
 */
import type { ContentRef, Markup, OutgoingPart, ResourceUri } from '@fnloom/core';
import { computed, shallowRef } from 'vue';
import { problemText } from '../../state/problems.ts';
import { markedCopy } from '../../ui/markup/render.ts';
import type { ChatApi, FileSender } from '../api.ts';

/** The callers an upload uses. */
export type UploadApi = Pick<ChatApi, 'upload' | 'uploaded'>;

/** Upload one file and return its content ref. */
export async function sendFile(api: UploadApi, sender: FileSender, file: Blob, name: string, progress: (fraction: number) => void, signal: AbortSignal): Promise<ContentRef> {
  const mime = file.type === '' ? 'application/octet-stream' : file.type;
  const { url, upload } = await api.upload.call({ name, mime, size: file.size });
  await sender.put(url, file, progress, signal);
  return api.uploaded.call({ upload });
}

/** A file in the composer. */
export interface StagedFile {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  readonly mime: string;
  readonly status: 'uploading' | 'ready' | 'failed';
  /** 0 to 1. */
  readonly progress: number;
  readonly ref?: ContentRef;
  readonly problem?: string;
  /** A local preview URL for images (or the hub's address of a staged picture). */
  readonly preview?: string;
  /** The hub resource a staged picture is (it was never uploaded from here). */
  readonly uri?: ResourceUri;
  /** Marks drawn on a picture. */
  readonly markup?: Markup;
  /** The marked copy's content ref, once made and uploaded. */
  readonly marked?: ContentRef;
  /** The marked copy is being made (the file is not ready to send until it is). */
  readonly marking?: boolean;
}

/** A picture already in the hub, staged without an upload. */
export interface StagedPicture {
  readonly ref: ContentRef;
  readonly name: string;
  /** Where to draw its thumbnail from. */
  readonly preview?: string;
  readonly uri?: ResourceUri;
  readonly markup?: Markup;
}

/** Make a picture's marked copy (the browser's canvas, unless a test passes one); undefined when it can't. */
export type MarkedCopier = (src: string, markup: Markup) => Promise<Blob | undefined>;

/** Make and revoke local preview URLs (the browser's object URLs; tests pass their own). */
export interface Previews {
  make(file: Blob): string | undefined;
  revoke(url: string): void;
}

/** Object URLs for image previews. */
export const browserPreviews: Previews = {
  make: (file) => (file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined),
  revoke: (url) => { URL.revokeObjectURL(url); },
};

interface Entry {
  readonly file: File;
  readonly abort: AbortController;
}

/** The composer's staged files. */
export class UploadQueue {
  readonly #api: UploadApi;
  readonly #sender: FileSender;
  readonly #previews: Previews;
  readonly #entries = new Map<number, Entry>();
  #next = 1;

  readonly items = shallowRef<readonly StagedFile[]>([]);
  /** Whether any file is still uploading. */
  readonly busy = computed(() => this.items.value.some((f) => f.status === 'uploading'));
  /** The files ready to send, as parts (a marked picture with its marks and its marked copy). */
  readonly parts = computed<OutgoingPart[]>(() => this.items.value.flatMap((f) => (f.ref === undefined ? [] : [{
    type: 'file' as const, ref: f.ref, name: f.name,
    ...(f.markup === undefined || f.markup.shapes.length === 0 ? {} : { markup: f.markup, ...(f.marked === undefined ? {} : { marked: f.marked }) }),
  }])));

  readonly #copier: MarkedCopier | undefined;

  constructor(api: UploadApi, sender: FileSender, previews: Previews = browserPreviews, copier?: MarkedCopier) {
    this.#api = api;
    this.#sender = sender;
    this.#previews = previews;
    this.#copier = copier;
  }

  /**
   * Stage a picture that is already in the hub as a ready file (no upload), with its marks when it has some (their
   * marked copy is made and uploaded first). Gives the staged file's id.
   */
  stage(picture: StagedPicture): number {
    const id = this.#next++;
    this.items.value = [...this.items.value, {
      id, name: picture.name, size: picture.ref.size, mime: picture.ref.mime, status: 'ready', progress: 1, ref: picture.ref,
      ...(picture.preview === undefined ? {} : { preview: picture.preview }), ...(picture.uri === undefined ? {} : { uri: picture.uri }),
    }];
    if (picture.markup !== undefined) { void this.mark(id, picture.markup); }
    return id;
  }

  /**
   * Put marks on a staged picture (none clears them). Its marked copy is made in the browser and uploaded while the
   * file shows as busy; a copy that can't be made leaves the marks to go alone (the model still reads their notes).
   */
  async mark(id: number, markup: Markup | undefined): Promise<void> {
    const file = this.items.value.find((f) => f.id === id);
    if (file === undefined) { return; }
    if (markup === undefined || markup.shapes.length === 0) {
      this.items.value = this.items.value.map((f) => {
        if (f.id !== id) { return f; }
        const { markup: _m, marked: _c, marking: _k, ...rest } = f;
        return rest;
      });
      return;
    }
    const { marked: _old, ...kept } = file;
    this.items.value = this.items.value.map((f) => (f.id === id ? { ...kept, markup, marking: true, status: 'uploading', progress: f.ref === undefined ? f.progress : 0 } : f));
    const copier = this.#copier ?? markedCopy;
    const blob = file.preview === undefined ? undefined : await copier(file.preview, markup);
    let marked: ContentRef | undefined;
    if (blob !== undefined) {
      try {
        const abort = new AbortController();
        marked = await sendFile(this.#api, this.#sender, blob, `${file.name.replace(/\.[^.]+$/, '')}.marked.png`, () => undefined, abort.signal);
      } catch (error) {
        console.warn('chat.marked-copy.upload-failed', { name: file.name, error });
      }
    }
    // the marks changed again (or the file went) while this copy was made: the newer one wins
    const now = this.items.value.find((f) => f.id === id);
    if (now === undefined || now.markup !== markup) { return; }
    // a file still uploading its own bytes stays busy until they are in
    this.#patch(id, { status: now.ref === undefined ? 'uploading' : 'ready', progress: now.ref === undefined ? now.progress : 1, marking: false, ...(marked === undefined ? {} : { marked }) });
  }

  /** Stage files and start uploading them; gives their ids. */
  add(files: Iterable<File>): number[] {
    const ids: number[] = [];
    for (const file of files) {
      const id = this.#next++;
      ids.push(id);
      const preview = this.#previews.make(file);
      this.#entries.set(id, { file, abort: new AbortController() });
      this.items.value = [...this.items.value, {
        id, name: file.name === '' ? 'pasted file' : file.name, size: file.size, mime: file.type, status: 'uploading', progress: 0,
        ...(preview === undefined ? {} : { preview }),
      }];
      void this.#upload(id);
    }
    return ids;
  }

  /** Remove a staged file, stopping its upload. */
  remove(id: number): void {
    this.#entries.get(id)?.abort.abort();
    this.#entries.delete(id);
    const gone = this.items.value.find((f) => f.id === id);
    if (gone?.preview !== undefined) { this.#previews.revoke(gone.preview); }
    this.items.value = this.items.value.filter((f) => f.id !== id);
  }

  /** Try a failed upload again. */
  retry(id: number): void {
    const entry = this.#entries.get(id);
    if (entry === undefined) { return; }
    this.#entries.set(id, { file: entry.file, abort: new AbortController() });
    this.#patch(id, { status: 'uploading', progress: 0 });
    void this.#upload(id);
  }

  /** Forget every staged file (after a send), keeping nothing uploading. */
  clear(): void {
    // staged pictures have no upload entry: go by the files shown
    for (const id of [...new Set([...this.#entries.keys(), ...this.items.value.map((f) => f.id)])]) { this.remove(id); }
  }

  async #upload(id: number): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined) { return; }
    try {
      const ref = await sendFile(this.#api, this.#sender, entry.file, entry.file.name === '' ? 'pasted file' : entry.file.name, (progress) => { this.#patch(id, { progress }); }, entry.abort.signal);
      // a picture whose marked copy is still being made stays busy until it is
      const marking = this.items.value.find((f) => f.id === id)?.marking === true;
      this.#patch(id, { status: marking ? 'uploading' : 'ready', progress: 1, ref });
    } catch (error) {
      if (!this.#entries.has(id)) { return; }
      this.#patch(id, { status: 'failed', problem: problemText(error, error instanceof Error ? error.message : 'Upload failed.') });
    }
  }

  #patch(id: number, change: Partial<Omit<StagedFile, 'id'>>): void {
    this.items.value = this.items.value.map((f) => (f.id === id ? { ...f, ...change } : f));
  }
}
