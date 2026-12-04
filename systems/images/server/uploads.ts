/**
 * Moving a run's bytes to and from the hub's content store. A run's services share files only from disk, so `RunUploads`
 * (as the artifacts and web systems') is the files factory that also hands each run its content transfer, keyed by the
 * run's signal: pictures made here are uploaded and kept as hub resources, and pictures a model made are read back to
 * learn their size.
 */
import type { ContentRef } from '@fnloom/core';
import type { Files } from '@fnloom/sdk';
import { NodeFiles, type FilesFactory, type FilesScope } from '@fnloom/sdk/server';

/** Uploading and downloading a run's bytes. */
export interface Transfers {
  upload(signal: AbortSignal, bytes: Uint8Array, mime: string): Promise<ContentRef>;
  download(signal: AbortSignal, ref: ContentRef): Promise<Uint8Array>;
}

/** The `FilesFactory` for `serve` that also lets fns move bytes for their run. */
export class RunUploads implements Transfers {
  readonly #transfers = new WeakMap<AbortSignal, FilesScope['content']>();
  readonly #files: FilesFactory;

  /** `base` is where `ctx.files` works (the system's state folder). */
  constructor(base: string) {
    this.#files = NodeFiles.at(base);
  }

  /** The factory to pass as `serve`'s `files`. */
  readonly factory: FilesFactory = (scope: FilesScope): Files => {
    this.#transfers.set(scope.signal, scope.content);
    return this.#files(scope);
  };

  #transfer(signal: AbortSignal): FilesScope['content'] {
    const transfer = this.#transfers.get(signal);
    if (transfer === undefined) { throw new Error('No content transfer for this run: the system was not served with RunUploads.factory.'); }
    return transfer;
  }

  upload(signal: AbortSignal, bytes: Uint8Array, mime: string): Promise<ContentRef> {
    try { return this.#transfer(signal).upload(bytes, mime, signal); } catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
  }

  download(signal: AbortSignal, ref: ContentRef): Promise<Uint8Array> {
    try { return this.#transfer(signal).download(ref, signal); } catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
  }
}
