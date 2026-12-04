/**
 * A local folder source's folder, remembered in this browser: the File System Access API's directory handle
 * (`showDirectoryPicker`, Chrome and Edge) kept in IndexedDB by source, so a later sync opens the same folder with one
 * permission prompt instead of picking it again. Browsers without the API pick the folder each time
 * (`<input webkitdirectory>`). Nothing here leaves the browser.
 */
import type { ContextSourceId } from '@fnloom/core';
import type { DirectoryLike } from './walk.ts';

/** A directory handle as the browser gives it: walkable, and asked for permission again later. */
export interface FolderHandle extends DirectoryLike {
  queryPermission?(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
}

/** The browser's folder picker, where it has one. */
type Picker = (options?: { id?: string; mode?: 'read' }) => Promise<FolderHandle>;

/** The folder picker of this browser, or undefined (then a folder is picked with `<input webkitdirectory>`). */
export function folderPicker(win: object = globalThis): Picker | undefined {
  if (!('showDirectoryPicker' in win)) { return undefined; }
  const picker: unknown = win.showDirectoryPicker;
  return typeof picker === 'function' ? (options) => Promise.resolve(Reflect.apply(picker, win, [options])) : undefined;
}

const DB = 'fnloom-sources';
const STORE = 'folders';

/** Open the database (undefined where the browser has no IndexedDB, or refuses it). */
function open(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') { return Promise.resolve(undefined); }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
      request.onsuccess = () => { resolve(request.result); };
      request.onerror = () => { resolve(undefined); };
    } catch {
      resolve(undefined);
    }
  });
}

/** Keep a source's folder handle. */
export async function keepFolder(source: ContextSourceId, handle: FolderHandle): Promise<void> {
  const db = await open();
  if (db === undefined) { return; }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(handle, source);
      tx.oncomplete = () => { resolve(); };
      tx.onerror = () => { resolve(); };
    } catch {
      resolve();
    }
  });
  db.close();
}

/** A source's kept folder handle, or undefined. */
export async function keptFolder(source: ContextSourceId): Promise<FolderHandle | undefined> {
  const db = await open();
  if (db === undefined) { return undefined; }
  const found = await new Promise<unknown>((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(source);
      request.onsuccess = () => { resolve(request.result); };
      request.onerror = () => { resolve(undefined); };
    } catch {
      resolve(undefined);
    }
  });
  db.close();
  return isFolder(found) ? found : undefined;
}

/** Forget a source's folder (the source was removed). */
export async function forgetFolder(source: ContextSourceId): Promise<void> {
  const db = await open();
  if (db === undefined) { return; }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(source);
      tx.oncomplete = () => { resolve(); };
      tx.onerror = () => { resolve(); };
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Whether we may read a kept folder now, asking once if we must (a click must have started this). */
export async function mayRead(handle: FolderHandle): Promise<boolean> {
  if (handle.queryPermission === undefined) { return true; }
  if ((await handle.queryPermission({ mode: 'read' })) === 'granted') { return true; }
  return (await handle.requestPermission?.({ mode: 'read' })) === 'granted';
}

function isFolder(value: unknown): value is FolderHandle {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'directory' && 'values' in value;
}
