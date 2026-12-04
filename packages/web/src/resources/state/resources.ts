/**
 * The resources area's stores: the one browser (the `/resources` page), the file explorer (`/explore/…`), a search for each resource picker, and a viewer store for each resource viewer
 * on screen (the browser's panel, the chat's panel, a system renderer's `ResourceViewer`), each following live
 * resource changes while it is shown.
 */
import type { ContentRef, FormKind, ResourceRecord, ResourceUri } from '@fnloom/core';
import { getCurrentScope, onScopeDispose } from 'vue';
import type { FileSender } from '../../chat/api.ts';
import type { FetchUrl, ResourceEvents, ResourcesApi } from '../api/resources.ts';
import { ResourceBrowserStore } from './browser.ts';
import { ExplorerStore } from './explorer.ts';
import { ResourceSearchStore } from './search.ts';
import { ResourceViewerStore, type SystemViewers } from './viewer.ts';

/** What the resources area needs. */
export interface ResourcesDeps {
  readonly api: ResourcesApi;
  readonly events: ResourceEvents;
  readonly sender: FileSender;
  readonly fetch: FetchUrl;
  /** The systems' resource viewers, from the chat's loaded client builds. */
  readonly systems: SystemViewers;
  /** Load the systems' client builds, if they aren't yet, so their viewers are known. */
  readonly prepare: () => Promise<void>;
}

/** How long a picture's presigned address is reused before it is asked for again (ms). */
const URL_KEPT_MS = 10 * 60_000;

/** The resources area. */
export class ResourcesStore {
  readonly #deps: ResourcesDeps;
  readonly #urls = new Map<string, { readonly url: Promise<string>; readonly until: number }>();
  readonly browser: ResourceBrowserStore;
  /** A system instance's files, live, with nothing saved. */
  readonly explorer: ExplorerStore;

  constructor(deps: ResourcesDeps) {
    this.#deps = deps;
    this.browser = new ResourceBrowserStore({ api: deps.api, events: deps.events, sender: deps.sender });
    this.explorer = new ExplorerStore(deps.api);
  }

  /** A resource search for one picker on screen. */
  search(): ResourceSearchStore {
    return new ResourceSearchStore(this.#deps.api);
  }

  /**
   * A picture's address to draw it from (a presigned download of the resource, or of one of its forms such as
   * `thumbnail`), asked once and kept a while, so a thread of thumbnails asks the hub once each.
   */
  pictureUrl(uri: ResourceUri, form?: FormKind): Promise<string> {
    const key = `${uri} ${form ?? ''}`;
    const now = Date.now();
    const kept = this.#urls.get(key);
    if (kept !== undefined && kept.until > now) { return kept.url; }
    const url = this.#deps.api.download.call({ uri, ...(form === undefined ? {} : { form }) }).then((got) => got.url);
    this.#urls.set(key, { url, until: now + URL_KEPT_MS });
    url.catch(() => { this.#urls.delete(key); });
    return url;
  }

  /** A hub resource's record (its stored bytes are `raw`). */
  async record(uri: ResourceUri): Promise<ResourceRecord> {
    return (await this.#deps.api.forms.call({ uri })).record;
  }

  /** Bring a picture from another host into the hub (`hub/resource_import` by its URL), so actions work on a hub resource. */
  importUrl(url: string): Promise<ResourceRecord> {
    return this.#deps.api.importResource.call({ url });
  }

  /** Keep stored bytes as a hub upload, so they have a resource to show and act on. */
  importContent(content: ContentRef, name: string): Promise<ResourceRecord> {
    return this.#deps.api.importResource.call({ content, name });
  }

  /**
   * A viewer store for one viewer on screen, following resource changes until the calling component's scope ends
   * (or until `stop` when there is no scope).
   */
  viewer(): { readonly store: ResourceViewerStore; readonly stop: () => void } {
    const store = new ResourceViewerStore({ api: this.#deps.api, fetch: this.#deps.fetch, systems: this.#deps.systems });
    const stop = this.#deps.events((change) => { store.changed(change); });
    void this.#deps.prepare();
    if (getCurrentScope() !== undefined) { onScopeDispose(stop); }
    return { store, stop };
  }
}
