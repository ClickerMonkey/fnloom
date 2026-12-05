/**
 * Loading extensions: importing them, their settings, and the capabilities a signed license turns on (and off again
 * when it expires).
 */
import { fileURLToPath } from 'node:url';
import { PERSONAL_CAPABILITIES, signLicense, exportLicenseKey, type LicensePayload } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { extensionSpecifiers, importExtension, prepareExtensions } from './load.ts';
import { recorded, testExtension } from './test-fixtures/test-extension.ts';
import { z } from 'zod';
import { extensionTable } from '../store/extension-tables.ts';

const NOW = Date.parse('2026-12-02T00:00:00Z');
const DAY = 86_400_000;

async function keys(): Promise<{ readonly publicKey: string; readonly sign: (payload: Partial<LicensePayload>) => Promise<string> }> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  if (!('privateKey' in pair)) throw new Error('not a key pair');
  return {
    publicKey: await exportLicenseKey(pair.publicKey),
    sign: (payload) => signLicense({
      customer: 'Example Co', seats: 50, capabilities: ['audit.export', 'store.test-driver'], issued: '2026-12-01T00:00:00Z', expires: '2027-01-01T00:00:00Z', ...payload,
    }, pair.privateKey),
  };
}

const prepare = (extension: ReturnType<typeof testExtension>, env: Record<string, string>, now = NOW) =>
  prepareExtensions([extension], { env, hubKeys: new Set(['FNLOOM_PORT']), now, log: memoryLog().log });

describe('extension loading', () => {
  it('reads FNLOOM_EXTENSIONS as a comma list, each once', () => {
    expect(extensionSpecifiers('')).toEqual([]);
    expect(extensionSpecifiers(' a, b ,a,, ')).toEqual(['a', 'b']);
  });

  it('imports an extension by path and refuses a module that is not one', async () => {
    const extension = await importExtension(fileURLToPath(new URL('./test-fixtures/loadable.ts', import.meta.url)), process.cwd());
    expect(extension).toMatchObject({ name: 'loadable-test', version: '1.0.0' });
    await expect(importExtension(fileURLToPath(new URL('./test-fixtures/not-an-extension.ts', import.meta.url)), process.cwd())).rejects.toThrow(/doesn't export a HubExtension/);
  });

  it('turns on only what a valid license grants and the extension can turn on, over the public build', async () => {
    const { publicKey, sign } = await keys();
    const ready = await prepare(testExtension(publicKey, recorded()), { TEST_EXTENSION_LICENSE: await sign({ capabilities: ['audit.export', 'people.manage'] }) });
    // people.manage is licensed but the extension can't turn it on; store.test-driver it can, but the license doesn't grant it
    expect(ready.capabilities.list()).toEqual([...PERSONAL_CAPABILITIES, 'audit.export'].sort());
    expect(ready.capabilities.seats).toBe(50);
    expect(ready.capabilities.notices()).toEqual([]);
    expect(ready.loaded[0]?.granted).toEqual(['audit.export']);
    expect(Object.keys(ready.loaded[0]?.settings ?? {})).toEqual(['test']);
    expect(ready.loaded[0]?.settings['test']).toMatchObject({ TEST_EXTENSION_GREETING: 'hello' });
  });

  it('turns nothing on without a license, or with one signed by another key, and tells the admin', async () => {
    const { publicKey } = await keys();
    const other = await keys();
    const none = await prepare(testExtension(publicKey, recorded()), {});
    expect(none.capabilities.list()).toEqual([...PERSONAL_CAPABILITIES].sort());
    expect(none.capabilities.seats).toBe(1);
    expect(none.capabilities.notices()).toMatchObject([{ level: 'warning', extension: 'test-extension' }]);
    const forged = await prepare(testExtension(publicKey, recorded()), { TEST_EXTENSION_LICENSE: await other.sign({}) });
    expect(forged.capabilities.has('audit.export')).toBe(false);
    expect(forged.capabilities.notices().map((one) => [one.level, one.text.includes('refused')])).toEqual([['error', true]]);
  });

  it('turns capabilities off when the license expires, with a clear notice', async () => {
    const { publicKey, sign } = await keys();
    const ready = await prepare(testExtension(publicKey, recorded()), { TEST_EXTENSION_LICENSE: await sign({ expires: new Date(NOW + DAY).toISOString() }) });
    expect(ready.capabilities.has('audit.export')).toBe(true);
    // only the loader checks again; what extensions and modules are given can't
    expect('refresh' in ready.capabilities).toBe(false);
    await ready.refresh(NOW + 2 * DAY);
    expect(ready.capabilities.has('audit.export')).toBe(false);
    expect(ready.capabilities.has('store.sqlite')).toBe(true);
    expect(ready.capabilities.notices().map((one) => [one.level, one.text.includes('expired')])).toEqual([['error', true]]);
    const expired = await prepare(testExtension(publicKey, recorded()), { TEST_EXTENSION_LICENSE: await sign({ expires: new Date(NOW - DAY).toISOString() }) });
    expect(expired.capabilities.has('audit.export')).toBe(false);
  });

  it('refuses settings that reuse the hub\'s, and two extensions of one name', async () => {
    const { publicKey } = await keys();
    const extension = testExtension(publicKey, recorded());
    await expect(prepareExtensions([extension], { env: {}, hubKeys: new Set(['TEST_EXTENSION_GREETING']), now: NOW, log: memoryLog().log })).rejects.toThrow(/already the hub's/);
    await expect(prepareExtensions([extension, extension], { env: {}, hubKeys: new Set(), now: NOW, log: memoryLog().log })).rejects.toThrow(/two extensions are named test-extension/);
  });

  it('refuses a table named for another extension, and one declared twice', async () => {
    const { publicKey } = await keys();
    const extension = testExtension(publicKey, recorded());
    const own = extensionTable(extension.name, 'notes', { row: z.object({ id: z.string() }), key: ['id'] });
    const other = extensionTable('another', 'notes', { row: z.object({ id: z.string() }), key: ['id'] });
    const options = { env: {}, hubKeys: new Set<string>(), now: NOW, log: memoryLog().log };
    await expect(prepareExtensions([{ ...extension, tables: [own] }], options)).resolves.toMatchObject({ loaded: [{ extension: { name: extension.name } }] });
    await expect(prepareExtensions([{ ...extension, tables: [other] }], options)).rejects.toThrow(/x_another_notes, which is named for another/);
    await expect(prepareExtensions([{ ...extension, tables: [own, own] }], options)).rejects.toThrow(/declares the table x_test-extension_notes twice/);
  });
});
