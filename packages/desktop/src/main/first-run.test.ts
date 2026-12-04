import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rememberRoot, shouldAskRoot } from './first-run.ts';
import { chooseDataFolder, dataFolder, dataFolderNote, rootFolder } from './runtime.ts';
import { defaultSettings, readSettings, SettingsStore } from './settings.ts';

describe('the first start asks where the fs system works', () => {
  it('asks on a fresh install', () => {
    expect(shouldAskRoot(defaultSettings().local, {})).toBe(true);
    expect(shouldAskRoot(defaultSettings().local, { FNLOOM_DESKTOP_ROOT: '' })).toBe(true);
  });

  it('does not ask when FNLOOM_DESKTOP_ROOT names the folder', () => {
    expect(shouldAskRoot(defaultSettings().local, { FNLOOM_DESKTOP_ROOT: '/tmp/files' })).toBe(false);
  });

  it('does not ask again once asked, or when a folder is chosen, or when the hub started before', () => {
    const local = defaultSettings().local;
    expect(shouldAskRoot({ ...local, rootAsked: true }, {})).toBe(false);
    // "Use the default" on the start page drops the folder but not the answer
    expect(shouldAskRoot({ ...local, rootAsked: true, root: undefined }, {})).toBe(false);
    expect(shouldAskRoot({ ...local, root: '/home/me/work' }, {})).toBe(false);
    // a version before 0.8.0 started it (and kept its port) without asking
    expect(shouldAskRoot({ ...local, port: 4400 }, {})).toBe(false);
  });

  it('keeps the folder and that it was asked', () => {
    const saved = rememberRoot(defaultSettings(), '/home/me/Documents/fnloom');
    expect(saved.local).toEqual({ network: true, root: resolve('/home/me/Documents/fnloom'), rootAsked: true });
    expect(shouldAskRoot(saved.local, {})).toBe(false);
    // the rest stays as it was
    expect({ ...saved, local: defaultSettings().local }).toEqual(defaultSettings());
  });

  describe('saved in the settings file', () => {
    let dir: string;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'fnloom-first-run-')); });
    afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

    it('survives a restart, with the prefilled folder accepted', () => {
      const file = join(dir, 'settings.json');
      const documents = join(dir, 'Documents');
      const store = new SettingsStore(file);
      expect(shouldAskRoot(store.value.local, {})).toBe(true);
      const prefilled = rootFolder(store.value.local.root, {}, documents);
      expect(prefilled).toBe(join(documents, 'fnloom'));
      store.update((s) => rememberRoot(s, prefilled));
      const again = readSettings(file);
      expect(again.local.root).toBe(prefilled);
      expect(again.local.rootAsked).toBe(true);
      expect(shouldAskRoot(again.local, {})).toBe(false);
      expect(rootFolder(again.local.root, {}, documents)).toBe(prefilled);
    });
  });
});

describe('the data folder', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'fnloom-home-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('is ~/.fnloom in a fresh home', () => {
    expect(chooseDataFolder(undefined, {}, home)).toEqual({ path: join(home, '.fnloom') });
    expect(dataFolderNote(chooseDataFolder(undefined, {}, home))).toBeUndefined();
  });

  it('keeps ~/.harness when only that one exists', () => {
    mkdirSync(join(home, '.harness'));
    expect(chooseDataFolder(undefined, {}, home)).toEqual({ path: join(home, '.harness') });
    expect(dataFolder(undefined, {}, home)).toBe(join(home, '.harness'));
    expect(dataFolderNote(chooseDataFolder(undefined, {}, home))).toBeUndefined();
  });

  it('uses ~/.fnloom when both exist, and notes the earlier one', () => {
    mkdirSync(join(home, '.harness'));
    mkdirSync(join(home, '.fnloom'));
    const choice = chooseDataFolder(undefined, {}, home);
    expect(choice).toEqual({ path: join(home, '.fnloom'), unusedEarlier: join(home, '.harness') });
    const note = dataFolderNote(choice);
    expect(note).toContain(join(home, '.fnloom'));
    expect(note).toContain(join(home, '.harness'));
    expect(note).toContain('not used');
  });

  it('follows FNLOOM_DATA, and the folder chosen in the app over it, whatever is in the home', () => {
    mkdirSync(join(home, '.harness'));
    mkdirSync(join(home, '.fnloom'));
    const elsewhere = join(home, 'elsewhere');
    expect(chooseDataFolder(undefined, { FNLOOM_DATA: elsewhere }, home)).toEqual({ path: resolve(elsewhere) });
    expect(chooseDataFolder(join(home, 'chosen'), { FNLOOM_DATA: elsewhere }, home)).toEqual({ path: resolve(join(home, 'chosen')) });
    expect(dataFolderNote(chooseDataFolder(undefined, { FNLOOM_DATA: elsewhere }, home))).toBeUndefined();
    // an empty FNLOOM_DATA is no choice
    expect(chooseDataFolder(undefined, { FNLOOM_DATA: '' }, home).path).toBe(join(home, '.fnloom'));
  });
});
