/**
 * Rendering script-built pages: `PageTabs` is what `@aeye/resources`' url loader calls when a fetched html page looks
 * built by scripts (`looksScriptRendered`) or the mode says `always`. One headless browser is shared and launched on
 * the first render (and again if it crashes); each render gets its own private browser context and tab, so cookies
 * and storage never carry from one page to the next. At most `concurrency` pages render at once. Images, fonts and
 * media are never downloaded, and every request a page makes passes the address guard. Each tab's network also goes
 * through its own proxy (`tabProxy`), which connects only to the address the guard checked a host at: requests that
 * skip the page's interception (WebSocket handshakes, service workers) are held to the same rules, and a name that
 * resolves elsewhere after its check (DNS rebinding) can't move a connection. A page is taken once its network goes
 * quiet, or when the idle wait runs out, whichever is first.
 */
import { AllowlistProxy } from '@fnloom/sdk/server';
import type { PageRenderer, RenderRequest, RenderedHtml } from '@aeye/resources';
import { redactUrl } from '../shared/urls.ts';
import type { AddressCheck } from './guard.ts';
import { WebProblem, isAbort, messageOf } from './problem.ts';

/** Request types a rendered page never downloads. */
export const BLOCKED_REQUESTS: ReadonlySet<string> = new Set(['image', 'font', 'media', 'texttrack', 'eventsource', 'websocket', 'manifest', 'ping', 'cspviolationreport']);

/** Request types a page shot never downloads: its pictures and fonts load (they are what it looks like), the rest don't. */
export const SHOT_BLOCKED_REQUESTS: ReadonlySet<string> = new Set(['media', 'texttrack', 'eventsource', 'websocket', 'manifest', 'ping', 'cspviolationreport']);

/** The tallest a whole-page shot is, in CSS pixels (a longer page is cut there). */
export const SHOT_HEIGHT_MAX = 8000;

/** What a tab is asked to load. */
export interface TabLoad {
  readonly url: string;
  /** Headers sent with every request the page makes (the User-Agent is set apart). */
  readonly headers: Readonly<Record<string, string>>;
  readonly userAgent: string;
  /** How long the document may take to load. */
  readonly timeout: number;
  /** How long to wait for the network to go quiet afterwards. */
  readonly idle: number;
  /** Whether a request the page makes may go out. */
  allow(url: string, type: string): Promise<boolean>;
}

/** What a tab is asked to take a picture of: a real page, loaded as `TabLoad` says, at a viewport. */
export interface TabShot extends TabLoad {
  readonly width: number;
  readonly height: number;
  /** The whole page (up to `SHOT_HEIGHT_MAX`), not only what the viewport shows. */
  readonly fullPage: boolean;
  /** Pixels per CSS pixel. */
  readonly scale: number;
}

/** A page's picture: its PNG, its size in pixels, its title and where it ended up. */
export interface ShotTab {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly url: string;
}

/** What a page shot is asked for (`Renderers.screenshot`). */
export interface ShotRequest {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly fullPage: boolean;
  readonly scale: number;
}

/** A page after it was loaded and its scripts ran. */
export interface LoadedTab {
  readonly html: string;
  readonly url: string;
}

/** Where a tab's network goes: its own proxy, which connects only to checked addresses. */
export interface TabNetwork {
  /** The proxy's URL (`http://127.0.0.1:<port>`). */
  readonly proxy: string;
}

/** What a tab is asked to draw: a page of our own, with no network at all. */
export interface TabDraw {
  readonly html: string;
  readonly width: number;
  readonly height: number;
  readonly format: 'png' | 'pdf' | 'svg';
  /** The element to capture; the whole page when absent. */
  readonly selector?: string | undefined;
  /** A selector to wait for before capturing. */
  readonly waitFor?: string | undefined;
  /** Pixels per CSS pixel for a PNG. */
  readonly scale: number;
  readonly timeout: number;
}

/** A drawn page: SVG markup, or PNG/PDF bytes, its size, and what its console said. */
export interface DrawnTab {
  readonly svg?: string;
  readonly bytes?: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly console: string[];
}

/** What a draw asks of a browser page, one step each (`chrome.ts` does them with puppeteer). */
export interface DrawPage {
  /** Report what the page writes to its console (its kind and text) and its uncaught errors. */
  heard(said: (kind: string, text: string) => void): void;
  /** Refuse every request but the page's own (`pageOnly`), block WebSockets and bypass service workers. */
  shutOff(): Promise<void>;
  load(html: string, viewport: { width: number; height: number; deviceScaleFactor: number }, timeout: number): Promise<void>;
  waitFor(selector: string, timeout: number): Promise<void>;
  /** An element's markup (`outerHTML`); throws when nothing matches. */
  markup(selector: string): Promise<string>;
  box(selector: string): Promise<{ width: number; height: number } | undefined>;
  pdf(timeout: number): Promise<Uint8Array>;
  /** A PNG of an element (undefined when nothing matches), or of the whole page. */
  shot(selector?: string): Promise<Uint8Array | undefined>;
  /** The page's whole size in CSS pixels. */
  size(): Promise<{ width: number; height: number }>;
}

/** Whether a draw's page may load a URL: its own HTML and `data:` URLs only. */
export function pageOnly(url: string): boolean {
  return url.startsWith('data:') || url === 'about:blank';
}

/** Draw a page: no network, its console heard, then its SVG markup, PDF or PNG as asked. */
export async function drawOn(page: DrawPage, request: TabDraw): Promise<DrawnTab> {
  const said: string[] = [];
  page.heard((kind, text) => { if (kind === 'error' || kind === 'warn' || kind === 'warning') { said.push(text.slice(0, 500)); } });
  await page.shutOff();
  await page.load(request.html, { width: request.width, height: request.height, deviceScaleFactor: request.format === 'png' ? request.scale : 1 }, request.timeout);
  if (request.waitFor !== undefined) { await page.waitFor(request.waitFor, request.timeout); }
  if (request.format === 'svg') {
    const selector = request.selector ?? 'svg';
    const svg = await page.markup(selector);
    const box = await page.box(selector);
    return { svg, width: box?.width ?? request.width, height: box?.height ?? request.height, console: said };
  }
  if (request.format === 'pdf') {
    return { bytes: await page.pdf(request.timeout), width: request.width, height: request.height, console: said };
  }
  const bytes = await page.shot(request.selector);
  if (bytes === undefined) { throw new Error(`Nothing on the page matches ${request.selector ?? 'the page'}.`); }
  const size = (request.selector === undefined ? undefined : await page.box(request.selector)) ?? await page.size();
  return { bytes, width: Math.round(size.width * request.scale), height: Math.round(size.height * request.scale), console: said };
}

/** One tab in its own browser context. */
export interface BrowserTab {
  load(request: TabLoad): Promise<LoadedTab>;
  /** Load a real page (its requests checked as `load`'s are) and take its picture. */
  shoot(request: TabShot): Promise<ShotTab>;
  /** Draw a page given as HTML; every request it makes is refused. */
  draw(request: TabDraw): Promise<DrawnTab>;
  /** Close the tab and its context. Safe to call twice. */
  close(): Promise<void>;
}

/** A running headless browser. */
export interface HeadlessBrowser {
  /** False once the browser has crashed or been closed. */
  readonly connected: boolean;
  /** A tab in a new private context whose every connection goes through `network`'s proxy. */
  open(network: TabNetwork): Promise<BrowserTab>;
  close(): Promise<void>;
}

/** Starts a headless browser. */
export type LaunchBrowser = () => Promise<HeadlessBrowser>;

/** How pages are rendered. */
export interface RendererOptions {
  readonly launch: LaunchBrowser;
  /** Pages rendered at once. */
  readonly concurrency: number;
  readonly timeout: number;
  readonly idle: number;
  readonly userAgent: string;
}

/** Runs work with at most `limit` at once, in the order asked. */
export class Slots {
  readonly #limit: number;
  readonly #waiting: Array<() => void> = [];
  #busy = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** How many are running now. */
  get busy(): number { return this.#busy; }
  /** How many are waiting for a slot. */
  get waiting(): number { return this.#waiting.length; }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.#acquire(signal);
    try {
      return await work();
    } finally {
      this.#release();
    }
  }

  #acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.#busy < this.#limit) {
      this.#busy += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const go = () => {
        signal?.removeEventListener('abort', give);
        this.#busy += 1;
        resolve();
      };
      const give = () => {
        const at = this.#waiting.indexOf(go);
        if (at >= 0) { this.#waiting.splice(at, 1); }
        reject(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
      };
      this.#waiting.push(go);
      signal?.addEventListener('abort', give, { once: true });
    });
  }

  #release(): void {
    this.#busy -= 1;
    this.#waiting.shift()?.();
  }
}

/** A guard over a page's requests: blocked types never go out, and each host is checked once per page. */
export function requestFilter(guard: AddressCheck, signal?: AbortSignal, blocked: ReadonlySet<string> = BLOCKED_REQUESTS): (url: string, type: string) => Promise<boolean> {
  const hosts = new Map<string, Promise<boolean>>();
  return (url, type) => {
    if (blocked.has(type)) { return Promise.resolve(false); }
    if (url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') { return Promise.resolve(true); }
    if (!URL.canParse(url)) { return Promise.resolve(false); }
    const parsed = new URL(url);
    const key = `${parsed.protocol}//${parsed.host}`;
    const known = hosts.get(key);
    if (known !== undefined) { return known; }
    const verdict = guard.check(parsed, signal).then(() => true, () => false);
    hosts.set(key, verdict);
    return verdict;
  };
}

/**
 * The proxy a tab's network goes through: any host, connected at the one address `guard` checked it at (private ones
 * refused unless the guard allows them), so nothing the page does reaches an address the guard didn't pass.
 */
export function tabProxy(guard: AddressCheck, signal?: AbortSignal): AllowlistProxy {
  return new AllowlistProxy({ allow: ['*'], onRefused: () => undefined, route: (target) => guard.address(target.host, signal) });
}

/** Hands out page renderers that share one browser, each checking its pages' requests with its own address guard. */
export interface Renderers {
  /** A renderer (`@aeye/resources`' `PageRenderer`) whose pages' requests pass `guard`. */
  renderer(guard: AddressCheck): PageRenderer;
  /**
   * Draw a page of our own (`web/render`) in a fresh context whose proxy refuses every connection and whose requests
   * are all refused, stopped at its time limit.
   */
  draw(request: TabDraw, signal?: AbortSignal): Promise<DrawnTab>;
  /**
   * Take a picture of a real page (`web/screenshot`) in a fresh context whose every connection passes `guard`, as a
   * rendered page's do; its pictures and fonts load.
   */
  screenshot(request: ShotRequest, guard: AddressCheck, signal?: AbortSignal): Promise<ShotTab>;
  /** Close the shared browser, if one was launched. */
  close(): Promise<void>;
}

/** The renderer's id in a fetched source's metadata (`renderedBy`). */
export const RENDERER_ID = 'puppeteer';

/** Pages rendered in tabs of one shared headless browser. */
export class PageTabs implements Renderers {
  readonly #options: RendererOptions;
  readonly #slots: Slots;
  #browser: Promise<HeadlessBrowser> | undefined;

  constructor(options: RendererOptions) {
    this.#options = options;
    this.#slots = new Slots(options.concurrency);
  }

  /** Pages rendering now and waiting. */
  get load(): { busy: number; waiting: number } {
    return { busy: this.#slots.busy, waiting: this.#slots.waiting };
  }

  renderer(guard: AddressCheck): PageRenderer {
    return { id: RENDERER_ID, render: (request) => this.#slots.run(() => this.#render(request, guard), request.signal) };
  }

  draw(request: TabDraw, signal?: AbortSignal): Promise<DrawnTab> {
    return this.#slots.run(() => this.#draw(request, signal), signal);
  }

  screenshot(request: ShotRequest, guard: AddressCheck, signal?: AbortSignal): Promise<ShotTab> {
    return this.#slots.run(() => this.#shoot(request, guard, signal), signal);
  }

  async #shoot(request: ShotRequest, guard: AddressCheck, signal?: AbortSignal): Promise<ShotTab> {
    const browser = await this.#shared();
    const proxy = tabProxy(guard, signal);
    let tab: BrowserTab;
    try {
      tab = await browser.open({ proxy: await proxy.start() });
    } catch (error) {
      await proxy.close();
      throw error;
    }
    const closeTab = () => { void tab.close(); };
    signal?.addEventListener('abort', closeTab, { once: true });
    try {
      return await tab.shoot({
        url: request.url, headers: {}, userAgent: this.#options.userAgent, timeout: this.#options.timeout, idle: this.#options.idle,
        allow: requestFilter(guard, signal, SHOT_BLOCKED_REQUESTS),
        width: request.width, height: request.height, fullPage: request.fullPage, scale: request.scale,
      });
    } catch (error) {
      if (signal?.aborted === true || isAbort(error) || error instanceof WebProblem) { throw error; }
      throw new WebProblem('render-failed', `The browser couldn't take a picture of ${redactUrl(request.url)}: ${messageOf(error)}`, { cause: error });
    } finally {
      signal?.removeEventListener('abort', closeTab);
      await tab.close();
      await proxy.close();
    }
  }

  async #draw(request: TabDraw, signal?: AbortSignal): Promise<DrawnTab> {
    const browser = await this.#shared();
    // a proxy that lets nothing through: what request interception doesn't see can't reach anything either
    const proxy = new AllowlistProxy({ allow: [], onRefused: () => undefined });
    let tab: BrowserTab;
    try {
      tab = await browser.open({ proxy: await proxy.start() });
    } catch (error) {
      await proxy.close();
      throw error;
    }
    const closeTab = () => { void tab.close(); };
    signal?.addEventListener('abort', closeTab, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void tab.close();
          reject(new WebProblem('render-failed', `The page took longer than ${String(Math.round(request.timeout / 1000))} s to draw and was stopped.`));
        }, request.timeout);
      });
      return await Promise.race([tab.draw(request), late]);
    } catch (error) {
      if (signal?.aborted === true || isAbort(error) || error instanceof WebProblem) { throw error; }
      throw new WebProblem('render-failed', `The browser couldn't draw the page: ${messageOf(error)}`, { cause: error });
    } finally {
      if (timer !== undefined) { clearTimeout(timer); }
      signal?.removeEventListener('abort', closeTab);
      await tab.close();
      await proxy.close();
    }
  }

  async close(): Promise<void> {
    const browser = this.#browser;
    this.#browser = undefined;
    if (browser !== undefined) { await (await browser.catch(() => undefined))?.close(); }
  }

  async #render(request: RenderRequest, guard: AddressCheck): Promise<RenderedHtml> {
    const browser = await this.#shared();
    const proxy = tabProxy(guard, request.signal);
    let tab: BrowserTab;
    try {
      tab = await browser.open({ proxy: await proxy.start() });
    } catch (error) {
      await proxy.close();
      throw error;
    }
    const closeTab = () => { void tab.close(); };
    request.signal?.addEventListener('abort', closeTab, { once: true });
    try {
      const { 'user-agent': agent, ...headers } = Object.fromEntries(Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
      const loaded = await tab.load({
        url: request.url,
        headers,
        userAgent: agent ?? this.#options.userAgent,
        timeout: this.#options.timeout,
        idle: this.#options.idle,
        allow: requestFilter(guard, request.signal),
      });
      return { html: loaded.html, url: loaded.url };
    } catch (error) {
      if (request.signal?.aborted === true || isAbort(error) || error instanceof WebProblem) { throw error; }
      throw new WebProblem('render-failed', `The browser couldn't render ${redactUrl(request.url)}: ${messageOf(error)}`, { cause: error });
    } finally {
      request.signal?.removeEventListener('abort', closeTab);
      await tab.close();
      await proxy.close();
    }
  }

  /** The shared browser, launched on first use and again after it disconnected. */
  async #shared(): Promise<HeadlessBrowser> {
    const pending = this.#browser;
    if (pending !== undefined) {
      const browser = await pending.catch(() => undefined);
      if (browser?.connected === true) { return browser; }
      // another render already started a new one while this waited
      if (this.#browser !== pending) { return this.#shared(); }
    }
    const launching = this.#options.launch().catch((error: unknown) => {
      throw new WebProblem('render-failed', `The headless browser didn't start: ${messageOf(error)}`, { cause: error });
    });
    this.#browser = launching;
    try {
      return await launching;
    } catch (error) {
      if (this.#browser === launching) { this.#browser = undefined; }
      throw error;
    }
  }
}
