/**
 * Updates from the GitHub releases of fnloom (`electron-updater`, with the `latest*.yml` files the release attaches).
 *
 * They are on only for an installed, signed build:
 * - **development** (`npm run desktop:dev`, not packaged): off, nothing to update;
 * - **unsigned** builds (no signing certificate when it was built): off. Windows and macOS would warn about every
 *   update, and macOS refuses to install one at all; the person downloads the next version by hand instead;
 * - **Linux AppImage**: on, since AppImages aren't signed; other Linux packages (deb) update with the system's tools;
 * - `FNLOOM_DESKTOP_UPDATES=off` turns them off anywhere.
 *
 * When on, it checks a minute after the app starts and every six hours, downloads in the background, and tells the
 * person once an update is ready; it installs when the app quits (or at once, if they choose Restart).
 */
import { z } from 'zod';

/** What the build knows about itself (`build-info.json`, written when it was built). */
export const BuildInfo = z.object({
  /** Whether the installer and app were signed. */
  signed: z.boolean(),
  /** The GitHub repository releases come from (`owner/name`). */
  releases: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
});
export type BuildInfo = z.infer<typeof BuildInfo>;

export interface UpdateContext {
  readonly packaged: boolean;
  readonly build: BuildInfo | undefined;
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export type UpdatePolicy = { readonly enabled: true } | { readonly enabled: false; readonly reason: string };

/** Whether this copy of the app updates itself, and why not. */
export function updatePolicy(context: UpdateContext): UpdatePolicy {
  if (['off', '0', 'false', 'no'].includes((context.env['FNLOOM_DESKTOP_UPDATES'] ?? '').toLowerCase())) {
    return { enabled: false, reason: 'Updates are turned off (FNLOOM_DESKTOP_UPDATES).' };
  }
  if (!context.packaged) { return { enabled: false, reason: 'This is a development copy.' }; }
  if (context.build === undefined) { return { enabled: false, reason: 'This copy doesn\'t say where its updates come from.' }; }
  if (context.platform === 'linux') {
    return context.env['APPIMAGE'] !== undefined ? { enabled: true } : { enabled: false, reason: 'Update fnloom with your system\'s package manager.' };
  }
  if (!context.build.signed) {
    return { enabled: false, reason: 'This copy isn\'t signed, so it can\'t update itself. Download the newest version from the fnloom releases page.' };
  }
  return { enabled: true };
}

/** What `UpdateChecker` needs of electron-updater's `autoUpdater`. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface UpdateCheckerOptions {
  readonly updater: Updater;
  /** Told once an update is downloaded and ready to install. */
  readonly ready: (version: string) => void;
  readonly log?: (message: string) => void;
  readonly firstCheck?: number;
  readonly every?: number;
  readonly setTimer?: (run: () => void, ms: number) => { unref?: () => void };
}

/** Checks for updates on a schedule while the policy allows it. */
export class UpdateChecker {
  readonly #o: UpdateCheckerOptions;
  #ready: string | undefined;

  constructor(options: UpdateCheckerOptions) {
    this.#o = options;
    options.updater.autoDownload = true;
    options.updater.autoInstallOnAppQuit = true;
    options.updater.on('update-downloaded', (info) => {
      this.#ready = info.version;
      options.ready(info.version);
    });
    options.updater.on('error', (error) => { options.log?.(`update check failed: ${error.message}`); });
  }

  /** The version downloaded and waiting to install, if any. */
  get ready(): string | undefined { return this.#ready; }

  /** Start checking: once after `firstCheck`, then every `every`. */
  start(): void {
    const setTimer = this.#o.setTimer ?? ((run, ms) => setTimeout(run, ms));
    const every = this.#o.every ?? 6 * 60 * 60_000;
    const tick = (): void => {
      void this.check();
      setTimer(tick, every).unref?.();
    };
    setTimer(tick, this.#o.firstCheck ?? 60_000).unref?.();
  }

  /** Check now; resolves whether the check ran without an error. */
  async check(): Promise<boolean> {
    try {
      await this.#o.updater.checkForUpdates();
      return true;
    } catch (error) {
      this.#o.log?.(`update check failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Quit and install the downloaded update. */
  install(): void {
    if (this.#ready !== undefined) { this.#o.updater.quitAndInstall(); }
  }
}
