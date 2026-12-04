import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { UpdateChecker, updatePolicy, type UpdateContext, type Updater } from './updates.ts';

const signed = { signed: true, releases: 'ClickerMonkey/fnloom' };
const unsigned = { signed: false, releases: 'ClickerMonkey/fnloom' };
const context = (over: Partial<UpdateContext>): UpdateContext => ({ packaged: true, build: signed, platform: 'win32', env: {}, ...over });

describe('updatePolicy', () => {
  it('is on only for an installed, signed build', () => {
    expect(updatePolicy(context({}))).toEqual({ enabled: true });
    expect(updatePolicy(context({ platform: 'darwin' }))).toEqual({ enabled: true });
  });

  it('is off in development', () => {
    expect(updatePolicy(context({ packaged: false }))).toMatchObject({ enabled: false, reason: 'This is a development copy.' });
  });

  it('is off for unsigned builds on Windows and macOS', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const policy = updatePolicy(context({ platform, build: unsigned }));
      expect(policy.enabled).toBe(false);
      expect(!policy.enabled && policy.reason).toContain('isn\'t signed');
    }
  });

  it('is off when the build does not say where updates come from', () => {
    expect(updatePolicy(context({ build: undefined })).enabled).toBe(false);
  });

  it('is on for a Linux AppImage, and off for other Linux packages', () => {
    expect(updatePolicy(context({ platform: 'linux', build: unsigned, env: { APPIMAGE: '/home/me/fnloom.AppImage' } }))).toEqual({ enabled: true });
    expect(updatePolicy(context({ platform: 'linux', build: unsigned })).enabled).toBe(false);
  });

  it('is off when FNLOOM_DESKTOP_UPDATES says so', () => {
    for (const value of ['off', 'OFF', '0', 'false', 'no']) {
      expect(updatePolicy(context({ env: { FNLOOM_DESKTOP_UPDATES: value } })).enabled).toBe(false);
    }
    expect(updatePolicy(context({ env: { FNLOOM_DESKTOP_UPDATES: 'on' } })).enabled).toBe(true);
  });
});

class FakeUpdater extends EventEmitter implements Updater {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  checks = 0;
  installs = 0;
  fail = false;
  checkForUpdates(): Promise<unknown> {
    this.checks++;
    return this.fail ? Promise.reject(new Error('offline')) : Promise.resolve(undefined);
  }
  quitAndInstall(): void { this.installs++; }
}

describe('UpdateChecker', () => {
  it('downloads in the background, installs on quit, and says when an update is ready', () => {
    const updater = new FakeUpdater();
    const ready: string[] = [];
    const checker = new UpdateChecker({ updater, ready: (version) => { ready.push(version); } });
    expect(updater.autoDownload).toBe(true);
    expect(updater.autoInstallOnAppQuit).toBe(true);
    checker.install();
    expect(updater.installs).toBe(0);
    updater.emit('update-downloaded', { version: '0.8.0' });
    expect(ready).toEqual(['0.8.0']);
    expect(checker.ready).toBe('0.8.0');
    checker.install();
    expect(updater.installs).toBe(1);
  });

  it('logs a failed check instead of throwing', async () => {
    const updater = new FakeUpdater();
    const logs: string[] = [];
    const checker = new UpdateChecker({ updater, ready: () => undefined, log: (message) => { logs.push(message); } });
    updater.fail = true;
    expect(await checker.check()).toBe(false);
    expect(logs).toEqual(['update check failed: offline']);
    updater.fail = false;
    expect(await checker.check()).toBe(true);
  });

  it('checks first after a delay, then on a schedule', () => {
    const updater = new FakeUpdater();
    const timers: { run: () => void; ms: number }[] = [];
    const checker = new UpdateChecker({ updater, ready: () => undefined, firstCheck: 60_000, every: 3_600_000, setTimer: (run, ms) => { timers.push({ run, ms }); return {}; } });
    checker.start();
    expect(updater.checks).toBe(0);
    expect(timers.map((t) => t.ms)).toEqual([60_000]);
    timers[0]!.run();
    expect(updater.checks).toBe(1);
    expect(timers.map((t) => t.ms)).toEqual([60_000, 3_600_000]);
  });
});

describe('signing (scripts/signing.cjs)', () => {
  const { signingFor } = createRequire(import.meta.url)('../../scripts/signing.cjs') as { signingFor: (platform: string, env: Record<string, string>) => { signed: boolean; method: string; win?: Record<string, unknown>; mac?: Record<string, unknown>; env: Record<string, string> } };

  it('builds unsigned without secrets, and never picks a certificate it happens to find', () => {
    expect(signingFor('win32', {})).toMatchObject({ signed: false, method: 'none', env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
    expect(signingFor('darwin', {})).toMatchObject({ signed: false, method: 'ad-hoc', mac: { identity: '-', notarize: false } });
    expect(signingFor('linux', { CSC_LINK: 'x', CSC_KEY_PASSWORD: 'y' })).toMatchObject({ signed: false });
  });

  it('signs on Windows with a certificate file', () => {
    expect(signingFor('win32', { WIN_CSC_LINK: 'cert.pfx', WIN_CSC_KEY_PASSWORD: 'pw' })).toMatchObject({ signed: true, method: 'certificate', env: { WIN_CSC_LINK: 'cert.pfx', WIN_CSC_KEY_PASSWORD: 'pw' } });
  });

  it('signs on Windows with Azure Trusted Signing when every setting is there', () => {
    const azure = {
      AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's', FNLOOM_AZURE_SIGN_ENDPOINT: 'https://eus.codesigning.azure.net',
      FNLOOM_AZURE_SIGN_ACCOUNT: 'acct', FNLOOM_AZURE_SIGN_PROFILE: 'prof', FNLOOM_WIN_PUBLISHER: 'Someone',
    };
    expect(signingFor('win32', azure)).toMatchObject({
      signed: true, method: 'azure-trusted-signing',
      win: { azureSignOptions: { publisherName: 'Someone', endpoint: 'https://eus.codesigning.azure.net', codeSigningAccountName: 'acct', certificateProfileName: 'prof' } },
    });
    const { FNLOOM_WIN_PUBLISHER: _missing, ...partial } = azure;
    expect(signingFor('win32', partial).signed).toBe(false);
  });

  it('signs on macOS with a Developer ID, notarizing when Apple credentials are there', () => {
    expect(signingFor('darwin', { CSC_LINK: 'id.p12', CSC_KEY_PASSWORD: 'pw' })).toMatchObject({ signed: true, method: 'developer-id', mac: { notarize: false } });
    expect(signingFor('darwin', { CSC_LINK: 'id.p12', CSC_KEY_PASSWORD: 'pw', APPLE_ID: 'a@b.c', APPLE_APP_SPECIFIC_PASSWORD: 'x', APPLE_TEAM_ID: 'T' })).toMatchObject({ signed: true, method: 'developer-id-notarized', mac: { notarize: true } });
    expect(signingFor('darwin', { CSC_LINK: 'id.p12', CSC_KEY_PASSWORD: 'pw', APPLE_API_KEY: 'k.p8', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 'u' })).toMatchObject({ mac: { notarize: true } });
  });
});
