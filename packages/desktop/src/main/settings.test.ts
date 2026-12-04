import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hubLabel, hubOrigin, onHub } from './hub-url.ts';
import { defaultSettings, MAX_HUBS, readSettings, SettingsStore } from './settings.ts';

let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'fnloom-settings-')); file = join(dir, 'settings.json'); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('settings', () => {
  it('starts with defaults when the file is missing or does not read', () => {
    expect(readSettings(file)).toEqual(defaultSettings());
    writeFileSync(file, '{ not json');
    expect(readSettings(file)).toEqual(defaultSettings());
    writeFileSync(file, JSON.stringify({ hubs: 'nope' }));
    expect(readSettings(file)).toEqual(defaultSettings());
    expect(defaultSettings()).toMatchObject({ startWith: 'ask', hubs: [], launchAtLogin: false, closeToTray: true, local: { network: true } });
  });

  it('remembers hubs by their origin, most recently used first, and saves them', () => {
    let now = 1000;
    const store = new SettingsStore(file, () => now);
    expect(store.rememberHub('https://hub.example.com/chat/abc')).toEqual({ url: 'https://hub.example.com', name: 'hub.example.com', lastUsed: 1000 });
    now = 2000;
    store.rememberHub('192.168.1.20:4300', 'Office');
    now = 3000;
    // the same hub again moves to the front and keeps its name
    store.rememberHub('https://hub.example.com');
    expect(store.value.hubs.map((hub) => [hub.url, hub.name, hub.lastUsed])).toEqual([
      ['https://hub.example.com', 'hub.example.com', 3000],
      ['http://192.168.1.20:4300', 'Office', 2000],
    ]);
    expect(new SettingsStore(file).value.hubs).toHaveLength(2);
    expect(JSON.parse(readFileSync(file, 'utf8')).hubs[1].name).toBe('Office');
  });

  it('refuses what cannot be a hub address', () => {
    const store = new SettingsStore(file);
    for (const typed of ['', '   ', 'ftp://files.example.com', 'https://user:pw@hub.example.com', 'not a host']) {
      expect(store.rememberHub(typed)).toBeUndefined();
    }
    expect(store.value.hubs).toEqual([]);
  });

  it(`keeps at most ${String(MAX_HUBS)} hubs, dropping the least recently used`, () => {
    let now = 0;
    const store = new SettingsStore(file, () => ++now);
    for (let i = 0; i < MAX_HUBS + 3; i++) { store.rememberHub(`https://hub${String(i)}.example.com`); }
    expect(store.value.hubs).toHaveLength(MAX_HUBS);
    expect(store.value.hubs[0]?.url).toBe(`https://hub${String(MAX_HUBS + 2)}.example.com`);
    expect(store.value.hubs.some((hub) => hub.url === 'https://hub0.example.com')).toBe(false);
  });

  it('forgets a hub, and asks again at start when it was the one opened', () => {
    const store = new SettingsStore(file);
    store.rememberHub('https://a.example.com');
    store.rememberHub('https://b.example.com');
    store.update((s) => ({ ...s, startWith: { hub: 'https://a.example.com' } }));
    store.forgetHub('https://b.example.com');
    expect(store.value.startWith).toEqual({ hub: 'https://a.example.com' });
    store.forgetHub('https://a.example.com');
    expect(store.value.startWith).toBe('ask');
    expect(store.value.hubs).toEqual([]);
  });

  it('trusts a certificate for one hub and tells listeners of each change', () => {
    const store = new SettingsStore(file);
    const seen: number[] = [];
    store.onChange((s) => { seen.push(s.hubs.length); });
    store.rememberHub('https://a.example.com');
    store.trustCertificate('https://a.example.com', 'sha256/abc');
    expect(store.hub('https://a.example.com')?.trustedCertificate).toBe('sha256/abc');
    expect(seen).toEqual([1, 1]);
  });
});

describe('hub addresses', () => {
  it('makes what people type into an origin', () => {
    expect(hubOrigin('hub.example.com')).toBe('https://hub.example.com');
    expect(hubOrigin('HTTPS://Hub.Example.com:443/x?y=1')).toBe('https://hub.example.com');
    expect(hubOrigin('localhost:4420')).toBe('http://localhost:4420');
    expect(hubOrigin('192.168.1.10:4300')).toBe('http://192.168.1.10:4300');
    expect(hubOrigin('100.64.1.2:4300')).toBe('http://100.64.1.2:4300');
    expect(hubOrigin('studio.local:4300')).toBe('http://studio.local:4300');
    expect(hubOrigin('http://hub.example.com:8080/')).toBe('http://hub.example.com:8080');
    expect(hubOrigin('javascript:alert(1)')).toBeUndefined();
    expect(hubOrigin('file:///etc/passwd')).toBeUndefined();
  });

  it('tells whether a page is on a hub, and names hubs by host', () => {
    expect(onHub('https://hub.example.com/chat', 'https://hub.example.com')).toBe(true);
    expect(onHub('https://hub.example.com.evil.test/', 'https://hub.example.com')).toBe(false);
    expect(onHub('http://hub.example.com/', 'https://hub.example.com')).toBe(false);
    expect(onHub('not a url', 'https://hub.example.com')).toBe(false);
    expect(hubLabel('http://192.168.1.20:4300')).toBe('192.168.1.20:4300');
  });
});
