/**
 * Loading extensions: the packages `FNLOOM_EXTENSIONS` names are resolved from the hub's own `node_modules` (or are
 * absolute paths to a module) and imported; each one's default export, or its `extension` export, is a
 * `HubExtension`. Then (`prepareExtensions`) each extension's settings are set from the same sources as the hub's and
 * parsed (a bad value fails the start, like the hub's own), and its license is checked offline against the public key
 * it carries: the capabilities it can turn on that a valid, unexpired license grants are turned on, on top of the
 * public build's. A license that is missing, forged or expired turns nothing on, is logged, and becomes a notice an
 * admin sees (`Capabilities.notices`). Extensions and modules get a read-only view; only the loader's `refresh`
 * checks again (the `license.check` job, with the hub's clock), so a license that expires while the hub runs turns its
 * capabilities off. A license whose `issued` is later than now (past a few minutes of drift) is refused.
 *
 * After those, the packages installed in Settings › License (`hub-license.ts`) are loaded from the data folder, each
 * with the hub's own copy of every library it shares (a resolve hook). Every extension's license is the one its own
 * setting holds, or else the one entered in Settings › License; one its issuer took back turns nothing on.
 */
import { createRequire, register } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Logger } from '@ayepi/log';
import {
  CapabilityName, PERSONAL_CAPABILITIES, PERSONAL_SEATS, readOnlyCapabilities, verifyLicense, versionInRange, type Capabilities, type CapabilitiesView, type CapabilityNotice,
} from '@fnloom/core';
import { z } from 'zod';
import { hubFnNames } from '../boot/hub-manifest.ts';
import { bundlePath } from './host.ts';
import { hubFnProblems } from './hub-fns.ts';
import type { HubExtension, HubExtensions, LoadedExtension } from './index.ts';

/** An extension's name. */
export const EXTENSION_NAME = /^[a-z][a-z0-9-]{0,63}$/;

/** What every extension must have; the rest is checked where it is used. */
const ExtensionShape = z.looseObject({
  name: z.string().regex(EXTENSION_NAME, 'an extension name is lower case letters, digits and -'),
  version: z.string().min(1),
  capabilities: z.array(CapabilityName).optional(),
  web: z.object({
    dir: z.string().refine((path) => isAbsolute(path), 'web.dir is an absolute path'),
    entry: z.string().refine((path) => bundlePath(path) !== undefined, 'web.entry is a path inside web.dir, with no dotfile or `..` in it'),
  }).optional(),
});

/** The package specifiers in `FNLOOM_EXTENSIONS`, each once. */
export function extensionSpecifiers(setting: string): string[] {
  return [...new Set(setting.split(',').map((one) => one.trim()).filter((one) => one !== ''))];
}

/** Import one extension: a package resolved from `from` (a folder), or an absolute path. */
export async function importExtension(specifier: string, from: string): Promise<HubExtension> {
  const path = isAbsolute(specifier) ? specifier : createRequire(join(from, 'package.json')).resolve(specifier);
  const module: unknown = await import(pathToFileURL(path).href);
  const exported = z.looseObject({ default: z.unknown().optional(), extension: z.unknown().optional() }).parse(module);
  const candidate = exported.extension ?? exported.default;
  const checked = ExtensionShape.safeParse(candidate);
  if (!checked.success) throw new Error(`extension ${specifier} doesn't export a HubExtension (default or \`extension\`): ${checked.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
  // checked for its required fields above; the optional points are checked where they are registered
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return candidate as HubExtension;
}

/** A license's state, as last checked. */
interface LicenseState {
  readonly extension: string;
  readonly granted: readonly CapabilityName[];
  readonly seats: number;
  readonly notice?: CapabilityNotice;
}

/**
 * The license entered in Settings › License, and the issuer's list of licenses it took back (`hub-license.ts`): what
 * the loader gives each extension's `license.token`, and checks every license against.
 */
export interface EnteredLicenses {
  /** The license entered on this hub, if any. */
  entered(): string | undefined;
  /** Why a license was taken back by its issuer, or undefined. */
  revoked(token: string): string | undefined;
}

/** Check one extension's license now. */
async function checkLicense(extension: HubExtension, settings: Readonly<Record<string, object>>, now: number, licenses?: EnteredLicenses): Promise<LicenseState> {
  const wants = extension.capabilities ?? [];
  const name = extension.name;
  if (wants.length === 0) return { extension: name, granted: [], seats: PERSONAL_SEATS };
  if (extension.license === undefined) {
    return { extension: name, granted: [], seats: PERSONAL_SEATS, notice: { level: 'warning', extension: name, text: `${name} carries no license key, so ${wants.join(', ')} stay off.` } };
  }
  const entered = licenses?.entered();
  const token = extension.license.token(settings, entered);
  if (token === undefined || token.trim() === '') {
    return { extension: name, granted: [], seats: PERSONAL_SEATS, notice: { level: 'warning', extension: name, text: `No license is set for ${name}, so ${wants.join(', ')} stay off.` } };
  }
  const state = await checkToken(extension, extension.license.publicKey, token, now, licenses);
  if (state.granted.length > 0 || state.notice === undefined || entered === undefined) return state;
  // the extension's own setting holds a license that ended, was refused or was taken back: the one entered in Settings ›
  // License is used when it is good (the extension's own choice of it: its token without its settings)
  let fallback: string | undefined;
  try {
    fallback = extension.license.token({}, entered);
  } catch {
    fallback = undefined;
  }
  if (fallback === undefined || fallback.trim() === '' || fallback.trim() === token.trim()) return state;
  const other = await checkToken(extension, extension.license.publicKey, fallback, now, licenses);
  return other.notice === undefined ? other : state;
}

/** Check one license text for an extension: what it grants, or the notice saying why nothing. */
async function checkToken(extension: HubExtension, publicKey: string, token: string, now: number, licenses?: EnteredLicenses): Promise<LicenseState> {
  const wants = extension.capabilities ?? [];
  const name = extension.name;
  const check = await verifyLicense(token, publicKey, now);
  if (!check.ok) {
    const text = check.reason === 'expired'
      ? `${name}'s license for ${check.license.customer} expired on ${check.license.expires}, so ${wants.join(', ')} are off. Renew it to turn them back on.`
      : `${name}'s license was refused (${check.problem}), so ${wants.join(', ')} stay off.`;
    return { extension: name, granted: [], seats: PERSONAL_SEATS, notice: { level: 'error', extension: name, text } };
  }
  const revoked = licenses?.revoked(token);
  if (revoked !== undefined) {
    return { extension: name, granted: [], seats: PERSONAL_SEATS, notice: { level: 'error', extension: name, text: `${name}'s license for ${check.license.customer} was taken back: ${revoked}. So ${wants.join(', ')} are off.` } };
  }
  const licensed = new Set(check.license.capabilities);
  return { extension: name, granted: wants.filter((one) => licensed.has(one)), seats: check.license.seats };
}

/** The capabilities extensions turned on, over the public build's; `refresh` checks the licenses again. */
export class ExtensionCapabilities implements Capabilities {
  readonly #extensions: ReadonlyArray<{ readonly extension: HubExtension; readonly settings: Readonly<Record<string, object>> }>;
  readonly #log: Logger;
  readonly #licenses: EnteredLicenses | undefined;
  #states: readonly LicenseState[] = [];
  #names: ReadonlySet<CapabilityName> = new Set(PERSONAL_CAPABILITIES);
  #seats: number = PERSONAL_SEATS;

  constructor(extensions: ReadonlyArray<{ readonly extension: HubExtension; readonly settings: Readonly<Record<string, object>> }>, log: Logger, licenses?: EnteredLicenses) {
    this.#extensions = extensions;
    this.#log = log;
    this.#licenses = licenses;
  }

  /** Check every license now; logs what turned on or off since the last check. */
  async refresh(now: number): Promise<void> {
    const before = this.#names;
    const states = await Promise.all(this.#extensions.map(({ extension, settings }) => checkLicense(extension, settings, now, this.#licenses)));
    this.#states = states;
    this.#names = new Set([...PERSONAL_CAPABILITIES, ...states.flatMap((state) => state.granted)]);
    this.#seats = Math.max(PERSONAL_SEATS, ...states.filter((state) => state.granted.length > 0).map((state) => state.seats));
    const on = [...this.#names].filter((name) => !before.has(name));
    const off = [...before].filter((name) => !this.#names.has(name));
    if (on.length > 0 || off.length > 0) this.#log.info('capabilities.changed', { on, off, seats: this.#seats });
    for (const state of states) {
      if (state.notice !== undefined) this.#log[state.notice.level === 'error' ? 'error' : 'warn']('license.problem', { extension: state.extension, problem: state.notice.text });
    }
  }

  /** What each extension's license turned on, as last checked. */
  granted(extension: string): readonly CapabilityName[] {
    return this.#states.find((state) => state.extension === extension)?.granted ?? [];
  }

  has(name: CapabilityName): boolean {
    return this.#names.has(name);
  }

  list(): readonly CapabilityName[] {
    return [...this.#names].sort();
  }

  get seats(): number {
    return this.#seats;
  }

  notices(): readonly CapabilityNotice[] {
    return this.#states.flatMap((state) => (state.notice === undefined ? [] : [state.notice]));
  }

  view(): CapabilitiesView {
    return { capabilities: [...this.list()], seats: this.seats, notices: [...this.notices()] };
  }
}

/** What preparing extensions needs. */
export interface PrepareOptions {
  /** The values settings are read from (the `.env` file under the environment, as the hub's). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Every key the hub's own settings read: an extension's setting may not reuse one. */
  readonly hubKeys: ReadonlySet<string>;
  readonly now: number;
  readonly log: Logger;
  /** The license entered in Settings › License and the list of licenses taken back; none when absent (tests). */
  readonly licenses?: EnteredLicenses;
}

/**
 * Parse each extension's settings, check its hub fns' names and declarations and its tables' names, and check its license. Throws one error
 * listing every problem with settings or names.
 */
export async function prepareExtensions(extensions: readonly HubExtension[], options: PrepareOptions): Promise<HubExtensions & { refresh(now: number): Promise<void> }> {
  const problems: string[] = [];
  const names = new Set<string>();
  const keys = new Map<string, string>([...options.hubKeys].map((key) => [key, 'the hub']));
  const prepared: Array<{ extension: HubExtension; settings: Readonly<Record<string, object>> }> = [];
  for (const extension of extensions) {
    if (names.has(extension.name)) { problems.push(`two extensions are named ${extension.name}`); continue; }
    names.add(extension.name);
    const settings: Record<string, object> = {};
    for (const [slice, view] of Object.entries(extension.env ?? {})) {
      for (const field of view.describe()) {
        for (const key of field.vars) {
          const owner = keys.get(key);
          if (owner !== undefined) problems.push(`${extension.name}'s setting ${key} is already ${owner}'s`);
          keys.set(key, extension.name);
        }
      }
      try {
        view.set({ ...options.env });
        settings[slice] = view.parse();
      } catch (error) {
        problems.push(`${extension.name}'s settings (${slice}): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    prepared.push({ extension, settings });
  }
  // an extension's tables are its own: named for it, each once
  const tableNames = new Set<string>();
  for (const extension of extensions) {
    for (const table of extension.tables ?? []) {
      if (table.extension !== extension.name) problems.push(`${extension.name} declares the table ${table.name}, which is named for ${table.extension}`);
      else if (tableNames.has(table.name)) problems.push(`${extension.name} declares the table ${table.name} twice`);
      tableNames.add(table.name);
    }
  }
  // a hub fn may never replace or shadow the hub's own, or another extension's
  if (extensions.some((extension) => (extension.hubFns ?? []).length > 0)) problems.push(...hubFnProblems(extensions, await hubFnNames()));
  if (problems.length > 0) throw new Error(`the extensions can't start:\n- ${problems.join('\n- ')}`);
  const capabilities = new ExtensionCapabilities(prepared, options.log, options.licenses);
  await capabilities.refresh(options.now);
  const licenses = options.licenses;
  const loaded: LoadedExtension[] = prepared.map(({ extension, settings }) => ({ extension, settings, granted: capabilities.granted(extension.name), ...(licenses === undefined ? {} : { licenses }) }));
  for (const one of loaded) {
    options.log.info('extension.loaded', { extension: one.extension.name, version: one.extension.version, granted: one.granted });
  }
  // extensions and modules get a read-only view: only the loader checks licenses again (`refresh`, with the hub's clock)
  return { loaded, capabilities: readOnlyCapabilities(capabilities), refresh: (now) => capabilities.refresh(now) };
}

/** A package installed in Settings › License, as the loader takes it (`hub-license.ts`). */
export interface InstalledPackage {
  /** The package's name. */
  readonly name: string;
  readonly version: string;
  /** The fnloom versions it runs on; absent: any. */
  readonly fnloom?: string;
  /** Its entry module, an absolute path. */
  readonly entry: string;
}

/** What the loader tells about installed packages: each it loaded, and each it skipped with why. */
export interface InstalledReport {
  loaded(name: string, version: string): void;
  skipped(name: string, why: string): void;
}

/**
 * The module resolution an installed package gets: a bare import (`zod`, `@fnloom/core`) from inside its folder
 * resolves as if the hub imported it, so it shares the hub's copy of every library; only what the hub doesn't have
 * (the package's own dependencies, bundled in its folder) resolves from the package. A Node.js resolve hook, registered
 * once, before the first installed package is imported.
 */
const RESOLVE_HOOK = `
let roots = [], hub = '';
export function initialize(data) { roots = data.roots; hub = data.hub; }
export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? '';
  const bare = !(specifier.startsWith('.') || specifier.startsWith('/') || /^[a-zA-Z]:/.test(specifier) || /^[a-z][a-z0-9+.-]*:/.test(specifier));
  if (bare && roots.some((root) => parent.startsWith(root))) {
    try { return await next(specifier, { ...context, parentURL: hub }); } catch { /* the package's own */ }
  }
  // a fresh context: a loader before this one (tsx) may have changed the one it was given
  return next(specifier, { ...context, parentURL: parent });
}
`;
let hookedRoots: string[] | undefined;

/** Register the resolve hook for installed packages under `root` (a folder), resolving bare imports from `from` first. */
function hookInstalled(root: string, from: string): void {
  const rootUrl = pathToFileURL(root).href.replace(/\/?$/, '/');
  if (hookedRoots?.includes(rootUrl) === true) return;
  hookedRoots = [...(hookedRoots ?? []), rootUrl];
  register(`data:text/javascript,${encodeURIComponent(RESOLVE_HOOK)}`, { data: { roots: hookedRoots, hub: pathToFileURL(join(from, 'package.json')).href } });
}

/**
 * Load the extensions a setting names, from the hub's folder, then the packages installed in Settings › License (one
 * whose fnloom versions don't include `version` is skipped; one whose extension a setting already loaded is skipped).
 * None when both are empty.
 */
export async function loadExtensions(
  setting: string, from: string, options: PrepareOptions,
  installed?: { readonly packages: readonly InstalledPackage[]; readonly root: string; readonly version: string; readonly report?: InstalledReport },
): Promise<HubExtensions & { refresh(now: number): Promise<void> }> {
  const extensions: HubExtension[] = [];
  for (const specifier of extensionSpecifiers(setting)) extensions.push(await importExtension(specifier, from));
  for (const one of installed?.packages ?? []) {
    if (one.fnloom !== undefined && !versionInRange(installed?.version ?? '', one.fnloom)) {
      const why = `${one.name} ${one.version} runs on fnloom ${one.fnloom}, not ${installed?.version ?? ''}, so it wasn’t loaded. Renew the license’s updates to get the release for this version.`;
      options.log.warn('extension.installed.skipped', { package: one.name, version: one.version, fnloom: one.fnloom, running: installed?.version });
      installed?.report?.skipped(one.name, why);
      continue;
    }
    if (installed !== undefined) hookInstalled(installed.root, from);
    let extension: HubExtension;
    try {
      extension = await importExtension(one.entry, from);
    } catch (error) {
      // a damaged package never stops the hub: it starts without it, and says why
      options.log.error('extension.installed.failed', { package: one.name, version: one.version }, error);
      installed?.report?.skipped(one.name, `${one.name} ${one.version} couldn’t be loaded: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (extensions.some((other) => other.name === extension.name)) {
      options.log.info('extension.installed.skipped', { package: one.name, version: one.version, reason: 'a setting loads it' });
      installed?.report?.skipped(one.name, `The hub’s settings load ${extension.name} already, so the installed ${one.version} isn’t used.`);
      continue;
    }
    extensions.push(extension);
    installed?.report?.loaded(one.name, one.version);
  }
  return prepareExtensions(extensions, options);
}
