/**
 * A whole hub's start and its update foundations (other modules fakes): `_hub` records the version and the data's
 * generation; a start on data another version last ran copies the database first; data a newer hub changed past this
 * code is refused; every `/api` answer says which hub this is, and a window too old for it gets `409 ui-outdated`;
 * `intake` holds and resumes the hub's work; a parent process holds it over IPC.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_EPOCH, UI_VERSION_HEADER, uiVersionHeader } from '@fnloom/core';
import { afterAll, describe, expect, it } from 'vitest';
import { fakeModules, recordingPush, testSettings } from '../api/testing/rig.ts';
import { HubMeta } from '../store/hub-meta.ts';
import { openSqliteStore, SqliteStore } from '../store/sqlite.ts';
import { memoryLog } from '../testing.ts';
import { listenForIntake } from '../updates/intake.ts';
import type { HubSettings } from './env.ts';
import { HUB_INFO } from './info.ts';
import { startHub } from './start.ts';

const dir = mkdtempSync(join(tmpdir(), 'fnloom-updates-'));
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function settingsFor(data: string): HubSettings {
  const base = testSettings();
  const web = join(data, 'web');
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>fnloom</title>');
  writeFileSync(join(web, 'build.json'), JSON.stringify({ build: 'build-1', version: HUB_INFO.version }));
  return {
    ...base,
    hubEnv: { ...base.hubEnv, FNLOOM_DATA: data, FNLOOM_DB_FILE: join(data, 'hub.sqlite'), FNLOOM_KEYS_FILE: join(data, 'keys.json'), FNLOOM_FILES_DIR: join(data, 'files'), FNLOOM_LOG_DIR: join(data, 'logs') },
    httpEnv: { ...base.httpEnv, FNLOOM_WEB_DIST: web },
    logEnv: { ...base.logEnv, FNLOOM_LOG_FILES: false },
    authEnv: { ...base.authEnv, FNLOOM_ADMIN_EMAIL: undefined, FNLOOM_ADMIN_PASSWORD: undefined },
  };
}

const start = (settings: HubSettings) => startHub({
  settings, port: 0, log: memoryLog().log, pushSender: recordingPush(),
  keyMaker: { secret: () => 's'.repeat(48), vapid: () => ({ publicKey: 'pub', privateKey: 'priv' }) },
  modules: { ...fakeModules({
    catalog: { manifest: () => Promise.resolve(undefined) },
    link: { connections: { stopAll: () => Promise.resolve() }, supervisor: { startAll: () => Promise.resolve(), stopAll: () => Promise.resolve() } },
  }), store: openSqliteStore },
});

/** Change `_hub` while no hub runs. */
async function withMeta(file: string, change: (meta: HubMeta) => Promise<void>, version = 'test'): Promise<void> {
  const store = SqliteStore.open({ file, log: memoryLog().log });
  try {
    await change(new HubMeta(store.meta, { version, clock: Date.now, log: memoryLog().log }));
  } finally {
    await store.close();
  }
}

describe('a hub start and its data', { timeout: 60_000 }, () => {
  const data = join(dir, 'one');
  const settings = settingsFor(data);
  const file = settings.hubEnv.FNLOOM_DB_FILE;

  it('records the version, copies the database when another version ran on it last, and refuses data too new', async () => {
    const first = await start(settings);
    expect(first.boot).toMatch(/^hub_/);
    await first.stop();
    // a fresh database is not copied
    expect(existsSync(join(data, 'backups'))).toBe(false);
    await withMeta(file, async (meta) => {
      expect(await meta.lastVersion()).toBe(HUB_INFO.version);
      expect((await meta.schema())?.epoch).toBeGreaterThanOrEqual(1);
    });

    // another version ran on it last: this start copies it first
    await withMeta(file, async (meta) => { await meta.recordStart(); }, '0.0.1-older');
    const second = await start(settings);
    await second.stop();
    expect(readdirSync(join(data, 'backups')).filter((name) => name.endsWith('.sqlite'))).toEqual([expect.stringMatching(/^hub-0\.0\.1-older-to-.*\.sqlite$/)]);

    // a newer hub raised the data past this code: it refuses, saying which version did
    await withMeta(file, async (meta) => { await meta.recordStart({ epoch: 99, minReader: 99 }); });
    await expect(start(settings)).rejects.toThrow(/updated by a newer fnloom/);
  });
});

describe('the version handshake and intake', { timeout: 60_000 }, () => {
  it('names the hub on every /api answer, refuses a window too old for it, and holds and resumes its work', async () => {
    const hub = await start(settingsFor(join(dir, 'two')));
    try {
      const same = await fetch(`${hub.url}/api/me`, { headers: { [UI_VERSION_HEADER]: uiVersionHeader({ version: HUB_INFO.version, apiEpoch: API_EPOCH, build: 'build-1' }) } });
      expect(same.headers.get('x-fnloom-hub')).toBe(`${HUB_INFO.version};${String(API_EPOCH)};build-1`);
      expect(same.headers.get('x-fnloom-ui-verdict')).toBeNull();
      const other = await fetch(`${hub.url}/api/me`, { headers: { [UI_VERSION_HEADER]: uiVersionHeader({ version: '0.0.1', apiEpoch: API_EPOCH, build: 'old' }) } });
      expect(other.headers.get('x-fnloom-ui-verdict')).toBe('reload-offered');
      const outdated = await fetch(`${hub.url}/api/me`, { headers: { [UI_VERSION_HEADER]: uiVersionHeader({ version: '0.0.1', apiEpoch: API_EPOCH - 1, build: 'old' }) } });
      expect(outdated.status).toBe(409);
      expect(await outdated.json()).toMatchObject({ error: { code: 'ui-outdated' } });

      expect(hub.intake.held()).toBe(false);
      hub.intake.hold();
      expect(hub.intake.held()).toBe(true);
      hub.intake.resume();
      expect(hub.intake.held()).toBe(false);

      // over IPC, as a parent process asks: a hold sent before the hub's intake is bound is kept and applied at once
      const sent: unknown[] = [];
      let listener: (message: unknown) => void = () => undefined;
      const ipc = listenForIntake({ send: (message) => { sent.push(message); return true; }, on: (_event, l) => { listener = l; } }, memoryLog().log);
      listener({ type: 'fnloom.intake', action: 'hold' });
      expect(sent).toEqual([]);
      ipc.bind(hub.intake);
      expect(hub.intake.held()).toBe(true);
      listener({ type: 'something else' });
      listener({ type: 'fnloom.intake', action: 'resume' });
      listener({ type: 'fnloom.intake', action: 'activate' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toEqual([{ type: 'fnloom.intake', held: true }, { type: 'fnloom.intake', held: false }, { type: 'fnloom.intake', held: false }]);
      // no IPC channel: nothing to listen to
      listenForIntake({ on: () => { throw new Error('not listened'); } }, memoryLog().log).bind(hub.intake);
    } finally {
      await hub.stop();
    }
  });
});
