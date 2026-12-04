/**
 * Key sign-ins (`key-sign-ins.ts`): prefixes that can't be a JWT and never overlap, the key sign-in a token goes to,
 * and scopes matched by endpoint name with `*`.
 */
import { describe, expect, it } from 'vitest';
import { inScopes, KeySignIns, type KeySignIn } from './key-sign-ins.ts';

const keys = (prefix: string, name = prefix): KeySignIn => ({ name, prefix, capability: 'people.service-accounts', verify: () => Promise.resolve(undefined) });

describe('key sign-ins', () => {
  it('send a token to the key sign-in whose prefix it has, and nothing else', () => {
    const all = new KeySignIns([keys('fls_'), keys('abc_')], (name) => name === 'people.service-accounts');
    expect(all.for('fls_123_secret')?.name).toBe('fls_');
    expect(all.for('eyJhbGciOi.payload.sig')).toBeUndefined();
    const one = all.for('abc_x');
    expect(one !== undefined && all.on(one)).toBe(true);
  });

  it('refuse a prefix a JWT could have or two that overlap', () => {
    expect(() => new KeySignIns([keys('ey')], () => true)).toThrow(/prefix/);
    // every JWT starts with ey, in any case: no prefix may
    for (const prefix of ['ey_', 'eyJ_', 'EY_', 'eyabc_']) expect(() => new KeySignIns([keys(prefix)], () => true), prefix).toThrow(/prefix/);
    expect(() => new KeySignIns([keys('key_')], () => true)).not.toThrow();
    expect(() => new KeySignIns([keys('fl_'), keys('fl_')], () => true)).toThrow(/two use/);
  });

  it('match scopes by endpoint name, with * for any part', () => {
    expect(inScopes(['runs', 'audit*'], 'auditLog')).toBe(true);
    expect(inScopes(['runs'], 'runsList')).toBe(false);
    expect(inScopes(['*'], 'anything')).toBe(true);
    expect(inScopes([], 'runs')).toBe(false);
    expect(inScopes(['a.b'], 'aXb')).toBe(false);
  });
});
