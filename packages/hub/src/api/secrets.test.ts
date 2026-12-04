import { describe, expect, it } from 'vitest';
import { ActorId, SecretId } from '@fnloom/core';
import { testStore } from '../testing.ts';
import { AesSecretVault, SecretBox } from './secrets.ts';

describe('SecretBox', () => {
  const box = new SecretBox('a-key-that-is-long-enough-for-the-hub-0123');

  it('opens what it sealed, and seals the same text differently each time', () => {
    const sealed = box.seal('sk-or-123');
    expect(sealed.startsWith(`v2.${box.keyId}.`)).toBe(true);
    expect(sealed).not.toContain('sk-or-123');
    expect(box.open(sealed)).toBe('sk-or-123');
    expect(box.seal('sk-or-123')).not.toBe(sealed);
  });

  it('refuses text sealed with another key, changed, or not sealed at all', () => {
    const sealed = box.seal('secret');
    expect(new SecretBox('another-key-that-is-long-enough-0123456789').open(sealed)).toBeUndefined();
    const [version, id, iv, tag, body] = sealed.split('.');
    const flipped = `${body?.startsWith('A') === true ? 'B' : 'A'}${body?.slice(1) ?? ''}`;
    expect(box.open([version, id, iv, tag, flipped].join('.'))).toBeUndefined();
    expect(box.open('v2.a.b.c')).toBeUndefined();
    expect(box.open('v9.a.b.c.d')).toBeUndefined();
    expect(box.open('nonsense')).toBeUndefined();
  });
});

describe('SecretBox key rotation', () => {
  const OLD = 'the-old-key-that-is-long-enough-0123456789';
  const NEW = 'the-new-key-that-is-long-enough-0123456789';

  it('opens values sealed with a previous key by its id, and seals only with the current one', () => {
    const sealed = new SecretBox(OLD).seal('value-1');
    const rotated = new SecretBox(NEW, [OLD]);
    expect(rotated.open(sealed)).toBe('value-1');
    expect(rotated.current(sealed)).toBe(false);
    expect(rotated.current(rotated.seal('x'))).toBe(true);
    // without the previous key it fails closed
    expect(new SecretBox(NEW).open(sealed)).toBeUndefined();
  });

  it('opens a v1 value (no key id) with whichever key fits', () => {
    // a v1 envelope is a v2 one without its key id
    const legacy = (secret: string, plain: string): string => {
      const [, , iv, tag, body] = new SecretBox(secret).seal(plain).split('.');
      return ['v1', iv, tag, body].join('.');
    };
    expect(new SecretBox(NEW, [OLD]).open(legacy(OLD, 'from-v1'))).toBe('from-v1');
    expect(new SecretBox(NEW).open(legacy(OLD, 'from-v1'))).toBeUndefined();
  });

  it('re-seals every stored secret with the new key, counting what no key opens', async () => {
    const store = await testStore();
    const owner = ActorId.parse('act_admin');
    const before = new AesSecretVault({ store, box: new SecretBox(OLD), clock: () => 1 });
    const a = await before.store({ name: 'a', owner, value: 'alpha' });
    const b = await before.store({ name: 'b', owner, value: 'beta' });
    await store.table('secrets').insert({ id: SecretId.parse('sec_lost'), name: 'lost', owner, ciphertext: new SecretBox('a-key-nobody-has-any-more-0123456789').seal('gone'), createdAt: 1 });
    const after = new AesSecretVault({ store, box: new SecretBox(NEW, [OLD]), clock: () => 2 });
    await expect(after.reseal()).resolves.toEqual({ resealed: 2, unopened: 1 });
    await expect(after.reseal()).resolves.toEqual({ resealed: 0, unopened: 1 });
    // the old key is no longer needed
    const only = new AesSecretVault({ store, box: new SecretBox(NEW), clock: () => 3 });
    await expect(only.reveal(a)).resolves.toBe('alpha');
    await expect(only.reveal(b)).resolves.toBe('beta');
  });
});

describe('AesSecretVault', () => {
  it('stores sealed, reveals plain, and removes', async () => {
    const store = await testStore();
    const vault = new AesSecretVault({ store, box: new SecretBox('a-key-that-is-long-enough-for-the-hub-0123'), clock: () => 5 });
    const id = await vault.store({ name: 'provider:openrouter', owner: ActorId.parse('act_admin'), value: 'sk-or-abc' });
    const row = await store.table('secrets').get(id);
    expect(row?.ciphertext).not.toContain('sk-or-abc');
    expect(row?.createdAt).toBe(5);
    await expect(vault.reveal(id)).resolves.toBe('sk-or-abc');
    await expect(vault.remove(id)).resolves.toBe(true);
    await expect(vault.reveal(id)).resolves.toBeUndefined();
    await expect(vault.reveal(SecretId.parse('sec_missing'))).resolves.toBeUndefined();
  });
});
