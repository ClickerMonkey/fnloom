import { describe, expect, it } from 'vitest';
import { CapabilitySet, personalCapabilities, PERSONAL_CAPABILITIES } from './capabilities.ts';
import {
  exportLicenseKey, importLicenseKey, peekLicense, REVOCATION_PREFIX, signLicense, signRelease, signRevocationList, verifyLicense, verifyRelease, verifyRevocationList, versionInRange,
  type LicensePayload,
} from './license.ts';

const NOW = Date.parse('2026-12-02T00:00:00Z');

async function keyPair(): Promise<CryptoKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  if (!('privateKey' in pair)) throw new Error('not a key pair');
  return pair;
}

const payload = (fields: Partial<LicensePayload> = {}): LicensePayload => ({
  customer: 'Example Co', seats: 25, capabilities: ['people.manage', 'audit.export'],
  issued: '2026-12-01T00:00:00Z', expires: '2027-12-01T00:00:00Z', ...fields,
});

describe('licenses', () => {
  it('checks a signed license offline with the public key', async () => {
    const pair = await keyPair();
    const token = await signLicense(payload(), pair.privateKey);
    expect(token.startsWith('fl1.')).toBe(true);
    const check = await verifyLicense(token, await exportLicenseKey(pair.publicKey), NOW);
    expect(check).toEqual({ ok: true, license: payload() });
  });

  it('refuses a license signed by another key, or changed after signing', async () => {
    const [mine, theirs] = [await keyPair(), await keyPair()];
    const token = await signLicense(payload(), theirs.privateKey);
    expect(await verifyLicense(token, await exportLicenseKey(mine.publicKey), NOW)).toMatchObject({ ok: false, reason: 'bad-signature' });
    const [prefix, , signature] = token.split('.');
    const forged = `${prefix}.${btoa(JSON.stringify(payload({ seats: 9999 }))).replace(/=+$/, '')}.${signature}`;
    expect(await verifyLicense(forged, await exportLicenseKey(theirs.publicKey), NOW)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('says an expired license expired, with what it granted', async () => {
    const pair = await keyPair();
    const token = await signLicense(payload({ expires: '2026-11-30T00:00:00Z' }), pair.privateKey);
    const check = await verifyLicense(token, pair.publicKey, NOW);
    expect(check).toMatchObject({ ok: false, reason: 'expired', license: { customer: 'Example Co' } });
  });

  it('refuses what is not a license, and keys that are not Ed25519 public keys', async () => {
    const pair = await keyPair();
    expect(await verifyLicense('nonsense', pair.publicKey, NOW)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(await verifyLicense('fl1.AAAA.AAAA', 'short', NOW)).toMatchObject({ ok: false, reason: 'bad-key' });
    await expect(importLicenseKey('AAAA')).rejects.toThrow(/32 bytes/);
  });

  it('refuses a license issued in the future, past a few minutes of clock drift', async () => {
    const pair = await keyPair();
    const later = await signLicense(payload({ issued: '2026-12-03T00:00:00Z' }), pair.privateKey);
    expect(await verifyLicense(later, pair.publicKey, NOW)).toMatchObject({ ok: false, reason: 'not-yet-issued' });
    const drift = await signLicense(payload({ issued: '2026-12-02T00:04:00Z' }), pair.privateKey);
    expect(await verifyLicense(drift, pair.publicKey, NOW)).toMatchObject({ ok: true });
  });
});

describe('capabilities', () => {
  it('the public build is one person on SQLite with local files', () => {
    const personal = personalCapabilities();
    expect(personal.seats).toBe(1);
    expect(personal.list()).toEqual([...PERSONAL_CAPABILITIES].sort());
    expect(personal.has('people.manage')).toBe(false);
    expect(personal.has('store.sqlite')).toBe(true);
  });

  it('refuses a badly named capability, and never hands out its own notices list', () => {
    expect(() => new CapabilitySet(['Enterprise'])).toThrow();
    const set = new CapabilitySet(['acme.widgets'], 1, [{ level: 'warning', extension: 'x', text: 'a notice' }]);
    expect(set.notices()).not.toBe(set.notices());
    expect(new CapabilitySet(['acme.widgets'], 3).view()).toEqual({ capabilities: ['acme.widgets'], seats: 3, notices: [] });
  });
});

describe('what Settings › License reads, revocation lists and extension releases', () => {
  async function pair(): Promise<{ readonly privateKey: CryptoKey; readonly publicKey: string }> {
    const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    if (!('privateKey' in keys)) throw new Error('not a key pair');
    return { privateKey: keys.privateKey, publicKey: await exportLicenseKey(keys.publicKey) };
  }

  it('peeks at a license’s payload and the details it may carry, without trusting it', async () => {
    const { privateKey } = await pair();
    const token = await signLicense({ customer: 'Small Team', seats: 10, capabilities: [], issued: '2026-12-01T00:00:00Z', expires: '9999-12-31T23:59:59Z' }, privateKey);
    expect(peekLicense(token)).toMatchObject({ customer: 'Small Team', seats: 10 });
    expect(peekLicense(token)?.edition).toBeUndefined();
    const body = Buffer.from(JSON.stringify({ customer: 'A', seats: 1, capabilities: [], issued: '2026-12-01T00:00:00Z', expires: '2027-12-01T00:00:00Z', edition: 'pro', people: 'many', updatesUntil: '2027-12-01T00:00:00Z' })).toString('base64url');
    // a detail that doesn't read is left out
    expect(peekLicense(`fl1.${body}.x`)).toMatchObject({ edition: 'pro', updatesUntil: '2027-12-01T00:00:00Z', people: undefined });
    expect(peekLicense('not a license')).toBeUndefined();
  });

  it('signs and checks a revocation list, which never passes for a license', async () => {
    const { privateKey, publicKey } = await pair();
    const other = await pair();
    const list = await signRevocationList({ issued: '2026-12-04T00:00:00Z', ids: ['lic_1'], hashes: ['a'.repeat(64)] }, privateKey);
    expect(list.startsWith(`${REVOCATION_PREFIX}.`)).toBe(true);
    expect(await verifyRevocationList(list, publicKey)).toEqual({ ok: true, list: { issued: '2026-12-04T00:00:00Z', ids: ['lic_1'], hashes: ['a'.repeat(64)] } });
    expect((await verifyRevocationList(list, other.publicKey)).ok).toBe(false);
    expect((await verifyLicense(list.replace(/^rv1/, 'fl1'), publicKey, Date.now())).ok).toBe(false);
  });

  it('signs and checks a release: every field is covered', async () => {
    const { privateKey, publicKey } = await pair();
    const fields = { version: '0.1.0', released: '2026-12-04', file: 'pro-0.1.0.tgz', sha256: 'b'.repeat(64), fnloom: '>=0.9.0 <0.10.0' };
    const signature = await signRelease(fields, privateKey);
    expect(await verifyRelease({ ...fields, signature }, publicKey)).toBe(true);
    expect(await verifyRelease({ ...fields, signature, fnloom: '>=0.9.0' }, publicKey)).toBe(false);
    expect(await verifyRelease({ ...fields, signature, sha256: 'c'.repeat(64) }, publicKey)).toBe(false);
    expect(await verifyRelease(fields, publicKey)).toBe(false);
  });

  it('matches versions to ranges', () => {
    expect(versionInRange('0.9.3', '>=0.9.0 <0.10.0')).toBe(true);
    expect(versionInRange('0.10.0', '>=0.9.0 <0.10.0')).toBe(false);
    expect(versionInRange('0.9.0-beta.1', '>=0.9.0')).toBe(true);
    expect(versionInRange('1.4.0', '^1.2.0')).toBe(true);
    expect(versionInRange('2.0.0', '^1.2.0')).toBe(false);
    expect(versionInRange('0.3.1', '^0.3.0')).toBe(true);
    expect(versionInRange('0.4.0', '^0.3.0')).toBe(false);
    expect(versionInRange('5.0.0', '*')).toBe(true);
    expect(versionInRange('0.9.0', '')).toBe(false);
    // a development build runs everything
    expect(versionInRange('0.0.0', '>=0.9.0 <0.10.0')).toBe(true);
  });
});
