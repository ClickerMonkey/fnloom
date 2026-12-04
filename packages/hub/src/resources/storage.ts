/**
 * The files store seam: where the hub keeps raw content and forms, chosen by `FNLOOM_CONTENT_AT`. The public
 * backends are `files` (`fsFiles`, under the data folder, the default) and `database` (`SqliteFiles`, the hub's
 * database). An extension adds another (`HubExtension.filesStores`), such as S3-compatible storage through
 * `@ayepi/files`; it needs its capability on. Everything above it (`FileContentStore`, `mountFiles`, presigned
 * downloads with Range) takes any `FileStore`, so the choice is made here once, at boot, and nothing else changes.
 */
import { fsFiles } from '@ayepi/files/fs';
import type { FileStore } from '@ayepi/files';
import type { CapabilityName } from '@fnloom/core';
import type { ResourcesEnv } from './env.ts';
import { SqliteFiles } from './sqlite-files.ts';

/** What choosing the content store needs. */
export interface ContentFilesOptions {
  readonly at: ResourcesEnv['FNLOOM_CONTENT_AT'];
  /** The files folder (`FNLOOM_FILES_DIR`). */
  readonly dir: string;
  /** The hub's database file (`FNLOOM_DB_FILE`). */
  readonly database: string;
  /** The store driver the hub's database runs on (`FNLOOM_STORE`): `database` keeps content in it only on SQLite. */
  readonly store?: string;
  readonly busyTimeout: number;
  readonly clock: () => number;
  /** Told about an I/O failure of the files store (it is thrown too). */
  readonly onError?: (error: unknown, op: string, key: string) => void;
}

/** The chosen store, and how to let go of it when the hub stops. */
export interface ContentFiles {
  readonly files: FileStore;
  close(): void;
}

/** A files store backend. */
export interface FilesBackend {
  /** What `FNLOOM_CONTENT_AT` names: `files`, `database`, `s3`. */
  readonly name: string;
  /** The capability that must be on to use it (`files.<name>`; the public ones need `files.local`). */
  readonly capability: CapabilityName;
  open(options: ContentFilesOptions): ContentFiles;
}

/** Files under the data folder. */
export const fsFilesBackend: FilesBackend = {
  name: 'files',
  capability: 'files.local',
  open: (options) => ({ files: fsFiles({ dir: options.dir, ...(options.onError === undefined ? {} : { onError: options.onError }) }), close: () => undefined }),
};

/** The hub's database, on SQLite only (a table in the same file). */
export const databaseFilesBackend: FilesBackend = {
  name: 'database',
  capability: 'files.local',
  open: (options) => {
    const store = options.store ?? 'sqlite';
    if (store !== 'sqlite') throw new Error(`FNLOOM_CONTENT_AT=database keeps content in the hub's SQLite database, but FNLOOM_STORE=${store}: use files, or a files store an extension adds`);
    const files = new SqliteFiles({ file: options.database, busyTimeout: options.busyTimeout, clock: options.clock });
    return { files, close: () => { files.close(); } };
  },
};

/** The public backends. */
export const PUBLIC_FILES_BACKENDS: readonly FilesBackend[] = [fsFilesBackend, databaseFilesBackend];

/**
 * Open the content store `FNLOOM_CONTENT_AT` names, among the public backends and any given. Refused for a name no
 * backend has, or one whose capability is off.
 */
export function openContentFiles(options: ContentFilesOptions, more: readonly FilesBackend[] = [], has: (capability: CapabilityName) => boolean = () => true): ContentFiles {
  const backend = [...PUBLIC_FILES_BACKENDS, ...more].find((one) => one.name === options.at);
  if (backend === undefined) throw new Error(`FNLOOM_CONTENT_AT=${options.at}: no files store by that name (${[...PUBLIC_FILES_BACKENDS, ...more].map((one) => one.name).join(', ')})`);
  if (!has(backend.capability)) throw new Error(`FNLOOM_CONTENT_AT=${options.at} needs the capability ${backend.capability}, which is off`);
  return backend.open(options);
}
