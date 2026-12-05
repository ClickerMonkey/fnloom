/**
 * Settings › License on the hub: the license an admin enters (kept in the data folder, so it outlives restarts and
 * updates), the issuer's list of licenses it took back, and the extension packages installed for the license.
 *
 * - **The license** is `<FNLOOM_DATA>/extensions/license.json`. It is read before extensions load, and given to each
 *   one's `license.token(settings, entered)`: an extension's own setting, when set, wins over it while it is good (one
 *   that ended, was refused or was taken back gives way to a good entered one: the loader's `checkLicense`). Entering
 *   one checks it against the issuer keys this hub trusts (`ISSUER_KEYS`, and `FNLOOM_LICENSE_KEYS`); one no trusted
 *   issuer signed is refused. A key in `FNLOOM_LICENSE_KEYS` is trusted as fully as fnloom.com's: for licenses, for the
 *   packages installed (code the hub runs) and for lists of licenses taken back.
 * - **Taken back** (`checkRevocations`): when online, the hub fetches the issuer's signed list of licenses it took back
 *   (refunded, or revoked by hand) from `<FNLOOM_LICENSE_SERVICE>/revoked`: a plain GET that sends nothing about this hub
 *   or its license. It checks at most once a day (and when an admin asks), keeps the last good list in
 *   `revocations.json`, and a license on it turns nothing on. A list issued before the one in use is refused (an old
 *   copy served again can't bring a license back). Offline, or the service unreachable, the hub keeps the last
 *   list it had (fail open: it never turns anything off for not reaching the service). `FNLOOM_LICENSE_REVOCATIONS=false`
 *   turns the check off.
 * - **Packages** (`releases`, `install`): the issuer lists its releases for the license at `<service>/releases`
 *   (`Authorization: Bearer <license>`): each one's version, release day, file, SHA-256, the fnloom versions it runs on,
 *   and the issuer's signature over all of those. The hub picks the newest release the license covers that runs on this
 *   fnloom and is signed by a trusted issuer (what the license covers is worked out here, from the
 *   release's signed day and the license's `updatesUntil`; the issuer's `covered` can only take one away), downloads it from `<service>/download/<version>` (the license again as the
 *   bearer), checks its SHA-256, unpacks it into `<FNLOOM_DATA>/extensions/packages/<name>@<version>`, and lists it in
 *   `installed.json`. The hub loads installed packages at start, after `FNLOOM_EXTENSIONS` (which wins on a name both
 *   have), and skips one whose fnloom versions don't include the running one, with a notice.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Logger } from '@ayepi/log';
import { reject } from '@ayepi/core';
import {
  compareVersions, ExtensionRelease, LicenseDetails, peekLicense, verifyLicense, verifyRelease, verifyRevocationList, versionInRange,
  type EnteredLicenseView, type HubLicenseView, type LicenseReleasesView, type RevocationList,
} from '@fnloom/core';
import { z } from 'zod';
import { unpackTarGz } from '../updates/tar.ts';

/**
 * The issuers this hub trusts for licenses entered in Settings › License, the packages it installs for them and their
 * lists of licenses taken back: each an Ed25519 public key (32 raw bytes, base64url). fnloom.com's issuer is the one
 * that signs fnloom Pro. `FNLOOM_LICENSE_KEYS` adds more (a mirror, a test).
 */
export const ISSUER_KEYS: readonly string[] = ['w88iZOthdkjj8Ly6u3lmpNFcjJ0Et_YXtXq_mW66hL4'];

/** How often the list of licenses taken back is fetched, at most: once a day. */
export const REVOCATION_EVERY = 24 * 3_600_000;
/** How long a fetch from the license service may take. */
const FETCH_TIMEOUT = 20_000;
/** The largest package the hub downloads. */
const MAX_PACKAGE = 200 * 1024 * 1024;
/** The most a package may unpack to. */
const MAX_PACKAGE_UNPACKED = 1024 * 1024 * 1024;
/** A package's name as a folder: npm's names, with the scope's `/` made `+`. */
const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

/** An installed package, as `installed.json` lists it. */
export const InstalledExtension = z.object({
  /** The package's name (its package.json). */
  name: z.string().regex(PACKAGE_NAME),
  version: z.string(),
  released: z.string().optional(),
  /** The fnloom versions it runs on. */
  fnloom: z.string().optional(),
  sha256: z.string(),
  /** Its folder, under `packages/`. */
  dir: z.string(),
  /** The module the hub loads, inside its folder. */
  entry: z.string(),
  installedAt: z.number(),
});
export type InstalledExtension = z.infer<typeof InstalledExtension>;

const EnteredFile = z.object({ license: z.string(), at: z.number(), by: z.string().optional() });
const RevocationsFile = z.object({ at: z.number(), ok: z.boolean(), problem: z.string().optional(), list: z.string().optional(), listAt: z.number().optional() });
type RevocationsFile = z.infer<typeof RevocationsFile>;

/** What the license place reads of the license an extension's own setting holds, and of what was loaded. */
export interface LicenseHost {
  /** The extensions loaded, by name and version. */
  readonly running: () => ReadonlyArray<{ readonly name: string; readonly version: string }>;
  /** Whether an extension's own setting holds a license (it wins over the one entered here). */
  readonly fromSettings: () => boolean;
  /** Whether this hub can stop and start itself (a launcher). */
  readonly canRestart: () => boolean;
}

/** How to fetch (tests give their own). */
export type LicenseFetch = (url: string, init: { readonly headers: Record<string, string>; readonly signal: AbortSignal }) => Promise<Response>;

/** What the service is made with. */
export interface HubLicenseOptions {
  /** `FNLOOM_DATA`. */
  readonly data: string;
  /** `FNLOOM_LICENSE_SERVICE`: where releases, downloads and the list of licenses taken back are. */
  readonly service: string;
  /** `FNLOOM_LICENSE_KEYS`: more issuer keys, comma-separated. */
  readonly extraKeys?: string;
  /** `FNLOOM_LICENSE_REVOCATIONS`. */
  readonly revocations: boolean;
  /** This hub's fnloom version. */
  readonly version: string;
  readonly log: Logger;
  readonly clock?: () => number;
  readonly fetch?: LicenseFetch;
}

/** The SHA-256 of a license's text (trimmed), hex: how a list names a license without an id. */
export function licenseHash(token: string): string {
  return createHash('sha256').update(token.trim()).digest('hex');
}

/** The license place's state and what it does. One per hub process, made before extensions load (`main.ts`). */
export class HubLicense {
  readonly #o: HubLicenseOptions;
  readonly #clock: () => number;
  readonly #keys: readonly string[];
  readonly #home: string;
  #entered: z.infer<typeof EnteredFile> | undefined;
  #revocations: RevocationsFile | undefined;
  #revoked: { readonly ids: ReadonlySet<string>; readonly hashes: ReadonlySet<string> } = { ids: new Set(), hashes: new Set() };
  /** When the list in use was issued: a list issued before it is refused. */
  #listIssued: number | undefined;
  #checking: Promise<void> | undefined;
  #host: LicenseHost | undefined;
  /** Installed packages the hub running now didn't load, and why. */
  readonly #skipped = new Map<string, string>();
  /** Installed packages the hub running now loaded: their versions, by package name. */
  readonly #loaded = new Map<string, string>();
  /** An install or removal waits for a restart. */
  #restartNeeded = false;

  constructor(options: HubLicenseOptions) {
    this.#o = options;
    this.#clock = options.clock ?? Date.now;
    this.#keys = [...ISSUER_KEYS, ...(options.extraKeys ?? '').split(',').map((key) => key.trim()).filter((key) => key !== '')];
    this.#home = join(options.data, 'extensions');
  }

  /** The folder it keeps everything in. */
  get home(): string {
    return this.#home;
  }

  /** The issuer keys trusted here. */
  get keys(): readonly string[] {
    return this.#keys;
  }

  /** Read what is kept (the license, the last list); call once before extensions load. */
  async load(): Promise<void> {
    this.#entered = this.#readJson('license.json', EnteredFile);
    this.#revocations = this.#readJson('revocations.json', RevocationsFile);
    if (this.#revocations?.list !== undefined) await this.#useList(this.#revocations.list);
  }

  /** Give it what the running hub knows (the loaded extensions, a launcher); the hub calls it once it is built. */
  attach(host: LicenseHost): void {
    this.#host = host;
  }

  /** The license entered here, if any. */
  entered(): string | undefined {
    return this.#entered?.license;
  }

  /** Why a license was taken back by its issuer (on the last list this hub has), or undefined. */
  revoked(token: string): string | undefined {
    const id = peekLicense(token)?.licenseId;
    if ((id !== undefined && this.#revoked.ids.has(id)) || this.#revoked.hashes.has(licenseHash(token))) {
      return 'its issuer took it back (refunded or revoked)';
    }
    return undefined;
  }

  /** Mark an installed package as loaded by this hub (the loader). */
  loaded(name: string, version: string): void {
    this.#loaded.set(name, version);
  }

  /** Mark an installed package as not loaded by this hub, and why (the loader). */
  skipped(name: string, why: string): void {
    this.#skipped.set(name, why);
  }

  // ─── Entering ─────────────────────────────────────────────────────────────

  /** Check a license against the trusted issuers: the first good (or expired) answer, or the refusal. */
  async #check(token: string): Promise<Awaited<ReturnType<typeof verifyLicense>>> {
    let last: Awaited<ReturnType<typeof verifyLicense>> = { ok: false, reason: 'bad-signature', problem: 'no issuer this hub trusts signed it' };
    for (const key of this.#keys) {
      const check = await verifyLicense(token, key, this.#clock());
      if (check.ok || check.reason === 'expired' || check.reason === 'not-yet-issued' || check.reason === 'malformed') return check;
      last = check;
    }
    return last;
  }

  /** Enter a license: it must be one a trusted issuer signed (an expired one is kept, and says so). */
  async enter(text: string, by: string): Promise<void> {
    const token = text.trim().split(/\s+/).find((part) => part.startsWith('fl1.')) ?? text.trim();
    const check = await this.#check(token);
    if (!check.ok && check.reason !== 'expired') {
      throw reject(400, 'LICENSE_REFUSED', check.reason === 'malformed'
        ? 'That isn’t a license: a license is one line that starts with fl1. Paste it whole, or choose its file.'
        : check.reason === 'not-yet-issued' ? 'That license is dated later than this computer’s clock. Check the clock, then try again.'
        : 'That license wasn’t signed by an issuer this hub trusts. Check that it was copied whole.');
    }
    this.#entered = { license: token, at: this.#clock(), by };
    this.#writeJson('license.json', this.#entered);
    this.#o.log.info('license.entered', { by, ...(peekLicense(token)?.licenseId === undefined ? {} : { licenseId: peekLicense(token)?.licenseId }) });
  }

  /** Remove the license entered here. */
  remove(by: string): void {
    this.#entered = undefined;
    rmSync(join(this.#home, 'license.json'), { force: true });
    this.#o.log.info('license.removed', { by });
  }

  // ─── Taken back ───────────────────────────────────────────────────────────

  /** Check the issuer's list now when it is due (once a day) or `force`; never throws, never turns anything off for failing. */
  async checkRevocations(force = false, tokens: readonly string[] = []): Promise<void> {
    if (!this.#o.revocations) return;
    const inUse = [this.entered(), ...tokens].some((token) => token !== undefined && token.trim() !== '');
    if (!inUse) return;
    if (!force && this.#revocations !== undefined && this.#clock() - this.#revocations.at < REVOCATION_EVERY) return;
    this.#checking ??= this.#fetchRevocations().finally(() => { this.#checking = undefined; });
    await this.#checking;
  }

  async #fetchRevocations(): Promise<void> {
    const at = this.#clock();
    const kept = this.#revocations === undefined ? {} : { ...(this.#revocations.list === undefined ? {} : { list: this.#revocations.list }), ...(this.#revocations.listAt === undefined ? {} : { listAt: this.#revocations.listAt }) };
    try {
      const response = await this.#fetch(`${this.#service()}/revoked`, {});
      if (!response.ok) throw new Error(`the license service answered ${String(response.status)}`);
      const body = z.object({ list: z.string() }).parse(await response.json());
      const used = await this.#useList(body.list);
      if (used !== undefined) throw new Error(used);
      this.#revocations = { at, ok: true, list: body.list, listAt: at };
      this.#o.log.info('license.revocations.checked', { ids: this.#revoked.ids.size, hashes: this.#revoked.hashes.size });
    } catch (error) {
      // fail open: the last list stays, nothing turns off for not reaching the service
      const problem = error instanceof Error ? error.message : String(error);
      this.#revocations = { at, ok: false, problem, ...kept };
      this.#o.log.warn('license.revocations.unreachable', { problem });
    }
    this.#writeJson('revocations.json', this.#revocations);
  }

  /**
   * Verify a list with the trusted keys and use it; why not, when it isn't trusted or is older than the newest list this
   * hub has used (an old copy served again would bring back a license taken back since).
   */
  async #useList(token: string): Promise<string | undefined> {
    let problem = 'the list was not signed by an issuer this hub trusts';
    for (const key of this.#keys) {
      const checked = await verifyRevocationList(token, key);
      if (checked.ok) {
        const issued = Date.parse(checked.list.issued);
        if (this.#listIssued !== undefined && issued < this.#listIssued) {
          return `the list is older (${checked.list.issued}) than the one this hub already has (${new Date(this.#listIssued).toISOString()})`;
        }
        this.#setList(checked.list);
        this.#listIssued = issued;
        return undefined;
      }
      problem = checked.problem;
    }
    return problem;
  }

  #setList(list: RevocationList): void {
    this.#revoked = { ids: new Set(list.ids), hashes: new Set(list.hashes) };
  }

  // ─── Packages ─────────────────────────────────────────────────────────────

  #service(): string {
    return this.#o.service.replace(/\/+$/, '');
  }

  #fetch(url: string, headers: Record<string, string>): Promise<Response> {
    const fetcher: LicenseFetch = this.#o.fetch ?? ((u, init) => fetch(u, init));
    return fetcher(url, { headers: { 'user-agent': `fnloom-hub/${this.#o.version}`, ...headers }, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  }

  /** The license to ask the issuer with: the one entered here. */
  #bearer(): string {
    const token = this.entered();
    if (token === undefined) throw reject(409, 'NO_LICENSE', 'Enter a license first.');
    return token;
  }

  /** What the issuer offers this license, and the release this hub would install. */
  async releases(): Promise<LicenseReleasesView> {
    const token = this.#bearer();
    let response: Response;
    try {
      response = await this.#fetch(`${this.#service()}/releases`, { authorization: `Bearer ${token}` });
    } catch (error) {
      return { releases: [], problem: `The license service couldn’t be reached (${error instanceof Error ? error.message : String(error)}). Check this computer is online, then try again.` };
    }
    const body: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const said = z.object({ error: z.string() }).safeParse(body);
      return { releases: [], problem: said.success ? said.data.error : `The license service answered ${String(response.status)}.` };
    }
    const listed = z.object({ releases: z.array(z.unknown()) }).safeParse(body);
    const releases: LicenseReleasesView['releases'] = [];
    // the license's own end of updates decides what it covers, by each release's signed day; the issuer's `covered`
    // (not signed) can only take one away
    const until = peekLicense(token)?.updatesUntil;
    const ends = until === undefined ? undefined : new Date(until).toISOString().slice(0, 10);
    for (const raw of listed.success ? listed.data.releases : []) {
      const release = ExtensionRelease.safeParse(raw);
      if (!release.success) continue;
      const compatible = release.data.fnloom !== undefined && versionInRange(this.#o.version, release.data.fnloom);
      const covered = release.data.covered !== false && (ends === undefined || release.data.released <= ends);
      releases.push({ ...release.data, covered, compatible, trusted: await this.#trusted(release.data) });
    }
    releases.sort((a, b) => compareVersions(b.version, a.version));
    const pick = releases.find((release) => release.covered !== false && release.compatible && release.trusted);
    if (pick !== undefined) return { releases, pick: pick.version };
    const covered = releases.filter((release) => release.covered !== false);
    const problem = releases.length === 0 ? 'There is nothing to install for this license yet.'
      : covered.length === 0 ? 'This license’s updates ended before the first release. Renew its updates to get one.'
      : !covered.some((release) => release.compatible) ? `None of the releases this license covers runs on fnloom ${this.#o.version}. Renew the license’s updates to get the one for it; until then fnloom runs without it.`
      : 'None of the releases this license covers is signed by an issuer this hub trusts.';
    return { releases, problem };
  }

  async #trusted(release: ExtensionRelease): Promise<boolean> {
    for (const key of this.#keys) if (await verifyRelease(release, key)) return true;
    return false;
  }

  /** Download, check and install a release (the one `releases` picks when none is named). */
  async install(version: string | undefined, by: string): Promise<InstalledExtension> {
    const token = this.#bearer();
    const offered = await this.releases();
    const release = version === undefined ? offered.releases.find((one) => one.version === offered.pick) : offered.releases.find((one) => one.version === version);
    if (release === undefined) throw reject(409, 'NO_RELEASE', version === undefined ? offered.problem ?? 'There is nothing to install.' : `There is no release ${version} for this license.`);
    if (release.covered === false) throw reject(409, 'NOT_COVERED', `${release.version} came out after this license’s updates ended. Renew its updates to get it.`);
    if (!release.compatible) throw reject(409, 'NOT_COMPATIBLE', `${release.version} doesn’t run on fnloom ${this.#o.version} (it runs on ${release.fnloom ?? 'no version it names'}).`);
    if (!release.trusted || release.sha256 === undefined) throw reject(409, 'NOT_SIGNED', `${release.version} isn’t signed by an issuer this hub trusts, so it isn’t installed.`);
    const response = await this.#fetch(`${this.#service()}/download/${encodeURIComponent(release.version)}`, { authorization: `Bearer ${token}` }).catch((error: unknown) => {
      throw reject(502, 'DOWNLOAD_FAILED', `The download couldn’t start: ${error instanceof Error ? error.message : String(error)}.`);
    });
    if (!response.ok) {
      const said = z.object({ error: z.string() }).safeParse(await response.json().catch(() => ({})));
      throw reject(502, 'DOWNLOAD_FAILED', said.success ? said.data.error : `The download answered ${String(response.status)}.`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_PACKAGE) throw reject(502, 'DOWNLOAD_FAILED', 'The download is larger than any package should be.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== release.sha256) throw reject(502, 'DOWNLOAD_DAMAGED', 'The download doesn’t match what its issuer signed, so it wasn’t installed. Try again.');
    const installed = this.#unpack(bytes, release, sha256);
    this.#restartNeeded = true;
    this.#o.log.info('extension.installed', { name: installed.name, version: installed.version, by });
    return installed;
  }

  /** Unpack a checked package into its own folder and list it, replacing an earlier version of the same package. */
  #unpack(bytes: Buffer, release: ExtensionRelease, sha256: string): InstalledExtension {
    const packages = join(this.#home, 'packages');
    const part = join(packages, `.part-${randomUUID()}`);
    try {
      unpackTarGz(bytes, part, MAX_PACKAGE_UNPACKED);
      const root = join(part, 'package');
      const manifest = z.object({
        name: z.string().regex(PACKAGE_NAME), version: z.string(), fnloom: z.object({ extension: z.string().min(1) }),
      }).safeParse(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')));
      if (!manifest.success) throw reject(422, 'NOT_AN_EXTENSION', 'The package isn’t an extension package (its package.json names no fnloom.extension).');
      if (manifest.data.version !== release.version) throw reject(422, 'WRONG_PACKAGE', `The package is ${manifest.data.version}, not ${release.version}.`);
      const entry = resolve(root, manifest.data.fnloom.extension);
      if (isAbsolute(manifest.data.fnloom.extension) || !entry.startsWith(root + sep) || !existsSync(entry)) throw reject(422, 'NOT_AN_EXTENSION', 'The package’s entry isn’t inside it.');
      const dir = `${manifest.data.name.replace('/', '+')}@${manifest.data.version}`;
      const target = join(packages, dir);
      rmSync(target, { recursive: true, force: true });
      renameSync(root, target);
      const listed: InstalledExtension = {
        name: manifest.data.name, version: release.version, released: release.released, ...(release.fnloom === undefined ? {} : { fnloom: release.fnloom }), sha256,
        dir, entry: relative(root, entry).split(sep).join('/'), installedAt: this.#clock(),
      };
      this.#writeInstalled([...this.installed().filter((one) => one.name !== listed.name), listed]);
      return listed;
    } finally {
      rmSync(part, { recursive: true, force: true });
    }
  }

  /** The packages installed here. */
  installed(): InstalledExtension[] {
    return this.#readJson('installed.json', z.array(InstalledExtension)) ?? [];
  }

  /** An installed package's entry module (absolute). */
  entryOf(one: InstalledExtension): string {
    return join(this.#home, 'packages', one.dir, ...one.entry.split('/'));
  }

  /** Remove package folders nothing lists any more (an earlier version replaced by an install); at start. */
  sweep(): void {
    const packages = join(this.#home, 'packages');
    if (!existsSync(packages)) return;
    const keep = new Set(this.installed().map((one) => one.dir));
    for (const name of readdirSync(packages)) {
      if (keep.has(name)) continue;
      try { if (statSync(join(packages, name)).isDirectory()) rmSync(join(packages, name), { recursive: true, force: true }); } catch { /* in use: next start */ }
    }
  }

  #writeInstalled(list: readonly InstalledExtension[]): void {
    this.#writeJson('installed.json', list);
  }

  /** An install is waiting for the hub to start again. */
  restartWanted(): void {
    this.#restartNeeded = true;
  }

  // ─── The view ─────────────────────────────────────────────────────────────

  /** Settings › License. */
  async view(): Promise<HubLicenseView> {
    const running = [...(this.#host?.running() ?? [])];
    const token = this.entered();
    return {
      ...(token === undefined ? {} : { license: await this.#licenseView(token) }),
      fromSettings: this.#host?.fromSettings() ?? false,
      running,
      installed: this.installed().map((one) => ({
        name: one.name, version: one.version, ...(one.released === undefined ? {} : { released: one.released }), ...(one.fnloom === undefined ? {} : { fnloom: one.fnloom }),
        installedAt: one.installedAt, running: this.#loaded.get(one.name) === one.version,
        ...(this.#skipped.has(one.name) ? { skipped: this.#skipped.get(one.name) } : {}),
      })),
      restartNeeded: this.#restartNeeded,
      canRestart: this.#host?.canRestart() ?? false,
      ...(this.#revocations === undefined ? {} : { revocations: { at: this.#revocations.at, ok: this.#revocations.ok, ...(this.#revocations.problem === undefined ? {} : { problem: this.#revocations.problem }) } }),
      revocationsOn: this.#o.revocations,
      version: this.#o.version,
    };
  }

  async #licenseView(token: string): Promise<EnteredLicenseView> {
    const check = await this.#check(token);
    const payload = peekLicense(token);
    const details = payload === undefined ? LicenseDetails.parse({}) : payload;
    const revoked = this.revoked(token);
    const now = this.#clock();
    const until = details.updatesUntil === undefined ? undefined : Date.parse(details.updatesUntil);
    const state = revoked !== undefined ? 'revoked' : check.ok ? 'good' : check.reason === 'expired' ? 'expired' : 'refused';
    return {
      customer: payload?.customer ?? '', seats: payload?.seats ?? 1, issued: payload?.issued ?? '', expires: payload?.expires ?? '',
      forever: payload !== undefined && Date.parse(payload.expires) >= Date.parse('9999-01-01T00:00:00Z'),
      ...(details.edition === undefined ? {} : { edition: details.edition }), ...(details.people === undefined ? {} : { people: details.people }),
      ...(details.updatesUntil === undefined ? {} : { updatesUntil: details.updatesUntil }), ...(details.licenseId === undefined ? {} : { licenseId: details.licenseId }),
      state,
      ...(state === 'revoked' ? { problem: `This license’s issuer took it back (refunded or revoked), so what it turned on is off.` }
        : state === 'expired' ? { problem: `This license ended on ${payload?.expires.slice(0, 10) ?? ''}.` }
        : state === 'refused' && !check.ok ? { problem: check.problem } : {}),
      ...(until === undefined ? {} : { updates: until < now ? 'ended' as const : until - now < 30 * 86_400_000 ? 'ending' as const : 'on' as const }),
      text: token,
    };
  }

  // ─── Files ────────────────────────────────────────────────────────────────

  #readJson<T>(name: string, schema: z.ZodType<T>): T | undefined {
    try {
      return schema.parse(JSON.parse(readFileSync(join(this.#home, name), 'utf8')));
    } catch {
      return undefined;
    }
  }

  #writeJson(name: string, value: unknown): void {
    mkdirSync(this.#home, { recursive: true });
    const file = join(this.#home, name);
    writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  }
}
