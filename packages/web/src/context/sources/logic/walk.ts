/**
 * Walking what the person picked, in the browser, for a source the browser lists (a folder on this computer, or picked
 * files): each folder and file becomes a listed row (`ListedFile`: path from the source's top, size, time, a hash when
 * cheap), with a way to read its bytes later if the hub wants it. The source's rules are applied here with the hub's own
 * matcher (`ruledOutBy`): a folder the rules drop (hidden, or excluded) is listed itself but never walked into, so its
 * files' names never leave the machine; files the rules drop are listed by name (the ledger keeps every file seen) and
 * never hashed or read. Rows go to the hub in pages (`pages`), at most `LISTING_PAGE_MAX` each.
 */
import { LISTING_PAGE_MAX, normalSourcePath, parentDirs, ruledOutBy, type ListedFile, type SourceRules } from '@fnloom/core';

/** A file found by a walk: what is sent, and how to read it. */
export interface WalkedFile {
  readonly listed: ListedFile;
  /** Its bytes (a file; folders have none). */
  readonly read?: () => Promise<Blob>;
}

/** The parts of the File System Access API a walk uses (a test passes its own). */
export interface DirectoryLike {
  readonly kind: 'directory';
  readonly name: string;
  values(): AsyncIterable<DirectoryLike | FileLike>;
}
export interface FileLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<Blob & { readonly lastModified?: number }>;
}

/** Make a file's hash (SHA-256, hex), or undefined to skip it. */
export type Hasher = (blob: Blob) => Promise<string | undefined>;

/** The largest file hashed while listing (bigger ones go without; renames of them are new files). */
export const HASH_MAX = 10 * 1024 * 1024;

/** SHA-256 of a blob in hex, with the browser's crypto (undefined where it has none). */
export const sha256Hex: Hasher = async (blob) => {
  const subtle: SubtleCrypto | undefined = 'crypto' in globalThis ? globalThis.crypto.subtle : undefined;
  if (subtle === undefined) { return undefined; }
  const digest = await subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

/** What a walk is told. */
export interface WalkOptions {
  readonly rules: SourceRules;
  /** Hash files the rules let through (default: SHA-256 for files up to `HASH_MAX`); `false` skips hashing. */
  readonly hash?: Hasher | false;
  readonly signal?: AbortSignal;
}

/** A file row, hashed when the rules let it through and it is small enough. */
async function fileRow(path: string, blob: Blob & { readonly lastModified?: number }, options: WalkOptions): Promise<WalkedFile> {
  const base: ListedFile = { path, size: blob.size, ...(blob.lastModified === undefined ? {} : { modified: blob.lastModified }) };
  const kept = ruledOutBy(base, options.rules) === undefined;
  const hasher = options.hash === undefined ? sha256Hex : options.hash;
  const hash = kept && hasher !== false && blob.size <= HASH_MAX ? await hasher(blob) : undefined;
  return { listed: hash === undefined ? base : { ...base, hash }, ...(kept ? { read: () => Promise.resolve(blob) } : {}) };
}

/** Walk a picked folder (`showDirectoryPicker`): folders first by name, then their files, never into a ruled-out folder. */
export async function* walkDirectory(root: DirectoryLike, options: WalkOptions, under = ''): AsyncGenerator<WalkedFile> {
  const entries: (DirectoryLike | FileLike)[] = [];
  for await (const entry of root.values()) { entries.push(entry); }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1));
  for (const entry of entries) {
    options.signal?.throwIfAborted();
    const path = normalSourcePath(under === '' ? entry.name : `${under}/${entry.name}`);
    if (path === undefined) { continue; }
    if (entry.kind === 'directory') {
      yield { listed: { path, dir: true, size: 0 } };
      if (ruledOutBy({ path, dir: true, size: 0 }, options.rules) === undefined) { yield* walkDirectory(entry, options, path); }
      continue;
    }
    yield await fileRow(path, await entry.getFile(), options);
  }
}

/** A picked file with where it sits in a picked folder (`webkitRelativePath`, from an `<input webkitdirectory>`). */
export interface PickedFile extends Blob {
  readonly name: string;
  readonly lastModified?: number;
  readonly webkitRelativePath?: string;
}

/**
 * Walk picked files: with `folder`, the files of an `<input webkitdirectory>` (their paths under the picked folder,
 * which is left out, with each folder listed once and ruled-out folders' files left out); without, files picked one by
 * one (each by its name).
 */
export async function* walkPicked(files: readonly PickedFile[], options: WalkOptions & { readonly folder?: boolean }): AsyncGenerator<WalkedFile> {
  const seenDirs = new Set<string>();
  const sorted = [...files].sort((a, b) => pathOf(a, options.folder === true).localeCompare(pathOf(b, options.folder === true)));
  for (const file of sorted) {
    options.signal?.throwIfAborted();
    const path = normalSourcePath(pathOf(file, options.folder === true));
    if (path === undefined) { continue; }
    let blocked = false;
    for (const dir of parentDirs(path)) {
      if (!seenDirs.has(dir)) {
        seenDirs.add(dir);
        yield { listed: { path: dir, dir: true, size: 0 } };
      }
      if (ruledOutBy({ path: dir, dir: true, size: 0 }, options.rules) !== undefined) { blocked = true; break; }
    }
    if (blocked) { continue; }
    yield await fileRow(path, file, options);
  }
}

/** A picked file's path: under its picked folder (the folder's own name left out), or its name. */
function pathOf(file: PickedFile, folder: boolean): string {
  const relative = file.webkitRelativePath ?? '';
  if (!folder || relative === '') { return file.name; }
  const slash = relative.indexOf('/');
  return slash === -1 ? relative : relative.slice(slash + 1);
}

/** Rows in pages of at most `size`, the last one marked. */
export async function* pages<T>(rows: AsyncIterable<T>, size = LISTING_PAGE_MAX): AsyncGenerator<{ readonly rows: readonly T[]; readonly done: boolean }> {
  let page: T[] = [];
  for await (const row of rows) {
    if (page.length === size) {
      yield { rows: page, done: false };
      page = [];
    }
    page.push(row);
  }
  yield { rows: page, done: true };
}
