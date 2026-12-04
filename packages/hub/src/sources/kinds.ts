/**
 * Source kinds: what each kind of context source is, who lists its files, and (for kinds the hub lists itself) how
 * to list and read them. The built-in kinds are `zip` (the hub lists an uploaded archive), `files` and `local-folder`
 * (the browser lists and uploads). Cloud kinds (Google Drive, SharePoint, GitLab, Dropbox) plug in here through an
 * extension's `sourceKinds` (`SourceKindDriver`): their listing reads the service's file list or change feed from the
 * source's cursor, their reads download a file, and `watch` (live sync) subscribes to the service's change feed. Until a
 * driver for a kind is registered, the add-source picker shows the kind as not available, with why.
 */
import JSZip from 'jszip';
import {
  detectMime, normalSourcePath, type CapabilityName, type ContentRef, type ContextSourceRecord, type ListedFile, type SourceFileRecord, type SourceKind, type SourceKindInfo,
} from '@fnloom/core';

/** One page of a hub-listed source's files, and the change token to start from next time (cloud kinds). */
export interface SourceListingPage {
  readonly files: readonly ListedFile[];
  readonly cursor?: string;
}

/** A source opened for one sync: its listing, its files' bytes, and (cloud kinds) the cursor to keep. */
export interface SourceSession {
  /** Every file and folder, page by page (an incremental listing when the driver was given a cursor it accepts). */
  list(signal: AbortSignal): AsyncIterable<SourceListingPage> | Iterable<SourceListingPage>;
  /** A file's bytes. */
  read(file: Pick<SourceFileRecord, 'path' | 'externalId'>, signal: AbortSignal): Promise<{ readonly bytes: Uint8Array; readonly mime: string }>;
  /** Whether the listing was incremental (only changes): a full listing marks what it didn't list as gone. */
  readonly incremental?: boolean;
  close?(): Promise<void>;
}

/** What opening a session is given: the upload (a zip), the source's cursor (cloud kinds), and the content store. */
export interface SourceOpenInput {
  readonly upload?: ContentRef | undefined;
  readonly cursor?: string | undefined;
  readonly read: (ref: ContentRef) => Promise<Uint8Array>;
}

/**
 * A kind of source. `listing: 'client'` kinds (a local folder, picked files) are listed by the browser and need no
 * `open`; `listing: 'hub'` kinds open a session the hub lists and reads.
 */
export interface SourceKindDriver {
  readonly kind: SourceKind;
  readonly label: string;
  readonly about: string;
  readonly listing: 'client' | 'hub';
  readonly schedules: ReadonlyArray<'manual' | 'periodic' | 'live'>;
  /** A capability the hub must have on for this kind (an edition's); none: every hub. */
  readonly capability?: CapabilityName;
  /** Open the source for a sync (hub-listed kinds). */
  open?(source: ContextSourceRecord, input: SourceOpenInput, signal: AbortSignal): Promise<SourceSession>;
  /** Live sync: watch the service's change feed and call `changed` on a change; returns the stop. */
  watch?(source: ContextSourceRecord, changed: () => void): () => void;
}

/** What a kind without a driver says in the picker. */
const LATER: Readonly<Partial<Record<SourceKind, { readonly label: string; readonly about: string; readonly why: string }>>> = {
  'google-drive': { label: 'Google Drive', about: 'A Drive folder, kept in step through its change feed.', why: 'Coming in a later build, for Pro and Enterprise.' },
  sharepoint: { label: 'SharePoint', about: 'A SharePoint library or OneDrive folder.', why: 'Coming in a later build, for Enterprise.' },
  gitlab: { label: 'GitLab', about: 'A repository\'s files at a branch, updated on every push.', why: 'Coming in a later build, for Pro and Enterprise.' },
  dropbox: { label: 'Dropbox', about: 'A Dropbox folder, kept in step through its change feed.', why: 'Coming in a later build, for Pro and Enterprise.' },
};

/** A zip upload: the hub reads its entries, then imports the ones decided in. */
export const ZIP_KIND: SourceKindDriver = {
  kind: 'zip', label: 'Zip file', about: 'Upload a .zip; upload it again to bring the source up to date.', listing: 'hub', schedules: ['manual'],
  async open(_source, input) {
    if (input.upload === undefined) throw new Error('A zip source syncs from an uploaded .zip file; upload one.');
    const zip = await JSZip.loadAsync(await input.read(input.upload));
    const entries = Object.values(zip.files);
    return {
      // every entry once, folders too (a folder may be decided for everything under it); paths that climb out are dropped
      *list() {
        const files: ListedFile[] = [];
        for (const entry of entries) {
          const path = normalSourcePath(entry.name);
          if (path === undefined) continue;
          // jszip keeps the size it read in its private data; a folder has none
          const size = entry.dir ? 0 : sizeOf(entry);
          files.push({ path, ...(entry.dir ? { dir: true } : {}), size, modified: entry.date.getTime() });
        }
        for (let i = 0; i < files.length; i += 1000) yield { files: files.slice(i, i + 1000) };
      },
      async read(file) {
        const entry = entries.find((one) => normalSourcePath(one.name) === file.path && !one.dir);
        if (entry === undefined) throw new Error(`${file.path} is not in the zip`);
        const bytes = await entry.async('uint8array');
        return { bytes, mime: detectMime(bytes, file.path) };
      },
    };
  },
};

/** An entry's uncompressed size, from what jszip read of its header (0 when it doesn't say). */
function sizeOf(entry: JSZip.JSZipObject): number {
  const data: unknown = Reflect.get(entry, '_data');
  const size: unknown = typeof data === 'object' && data !== null ? Reflect.get(data, 'uncompressedSize') : undefined;
  return typeof size === 'number' && Number.isFinite(size) ? size : 0;
}

/** Files picked in the browser: it lists them and uploads the ones decided in. */
export const FILES_KIND: SourceKindDriver = {
  kind: 'files', label: 'Files', about: 'Pick files in the browser; pick them again to bring the source up to date.', listing: 'client', schedules: ['manual'],
};

/** A folder on the person's computer, walked by the browser (the tab stays open while it syncs). */
export const LOCAL_FOLDER_KIND: SourceKindDriver = {
  kind: 'local-folder', label: 'Folder on this computer', about: 'Pick a folder; the browser walks it and uploads only the files decided in. Keep the tab open while it syncs.',
  listing: 'client', schedules: ['manual', 'periodic'],
};

/** The kinds a hub has: the built-in ones and those extensions add. */
export class SourceKinds {
  readonly #drivers = new Map<SourceKind, SourceKindDriver>();
  readonly #has: (capability: CapabilityName) => boolean;

  constructor(has: (capability: CapabilityName) => boolean = () => true, drivers: readonly SourceKindDriver[] = [ZIP_KIND, FILES_KIND, LOCAL_FOLDER_KIND]) {
    this.#has = has;
    for (const driver of drivers) this.add(driver);
  }

  /** Add a kind's driver (an extension's cloud kind); the last one added for a kind wins. */
  add(driver: SourceKindDriver): void {
    this.#drivers.set(driver.kind, driver);
  }

  /** A kind's driver when this hub can use it now. */
  get(kind: SourceKind): SourceKindDriver | undefined {
    const driver = this.#drivers.get(kind);
    if (driver === undefined || (driver.capability !== undefined && !this.#has(driver.capability))) return undefined;
    return driver;
  }

  /** Every kind as the picker shows it, in build order. */
  list(order: readonly SourceKind[]): SourceKindInfo[] {
    return order.map((kind): SourceKindInfo => {
      const driver = this.#drivers.get(kind);
      if (driver === undefined) {
        const later = LATER[kind];
        return { kind, label: later?.label ?? kind, about: later?.about ?? '', listing: 'hub', schedules: ['manual', 'periodic', 'live'], available: false, unavailable: later?.why ?? 'Not on this hub.' };
      }
      const on = driver.capability === undefined || this.#has(driver.capability);
      return {
        kind, label: driver.label, about: driver.about, listing: driver.listing, schedules: [...driver.schedules], available: on,
        ...(on ? {} : { unavailable: 'This hub\'s edition doesn\'t include it.' }),
      };
    });
  }
}
