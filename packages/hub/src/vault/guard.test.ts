/**
 * The vault's guard: values held in memory, matched as they are (never by property names), in every form they travel
 * in, masked back into their placeholders; structured values by each string leaf; streams split anywhere; rotation
 * registers before it releases; weak values are reported, not held.
 */
import { describe, expect, it } from 'vitest';
import { vaultPlaceholder } from '@fnloom/core';
import { formsOf, VaultGuard } from './guard.ts';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const P = vaultPlaceholder('openrouter_key');

describe('VaultGuard', () => {
  it('gives text back unchanged while nothing is held, and masks a held value anywhere in text', () => {
    const guard = new VaultGuard();
    expect(guard.mask(`Bearer ${KEY}`)).toEqual({ text: `Bearer ${KEY}`, hits: [] });
    guard.register('openrouter_key@hub', 'openrouter_key', KEY);
    expect(guard.mask(`Bearer ${KEY} and again ${KEY}.`)).toEqual({ text: `Bearer ${P} and again ${P}.`, hits: ['openrouter_key'] });
    expect(guard.maskText('nothing secret here at all')).toBe('nothing secret here at all');
  });

  it('matches the JSON-escaped, twice-escaped and URL-encoded forms too', () => {
    const guard = new VaultGuard();
    const tricky = 'pa"ss/wo\\rd+value&more';
    guard.register('db@hub', 'db_password', tricky);
    const json = JSON.stringify({ password: tricky });
    expect(guard.maskText(json)).toBe(`{"password":"${vaultPlaceholder('db_password')}"}`);
    const logged = JSON.stringify({ line: json });
    expect(guard.maskText(logged)).not.toContain('wo\\\\\\\\rd');
    expect(guard.maskText(logged)).toContain(vaultPlaceholder('db_password'));
    expect(guard.maskText(`https://x.test/?p=${encodeURIComponent(tricky)}`)).toBe(`https://x.test/?p=${vaultPlaceholder('db_password')}`);
    expect(formsOf('plainvalue1')).toEqual(['plainvalue1']);
  });

  it('holds every string leaf of a structured value, never by its field name', () => {
    const guard = new VaultGuard();
    guard.register('login@hub', 'shop_login', { user: 'bob', password: 'correct-horse-battery', nested: { tokens: ['tok_aaaaaaaa1111', 42] } });
    const text = 'user bob signed in with correct-horse-battery, then tok_aaaaaaaa1111';
    // "bob" is too short to hold: masking it would black out ordinary words
    expect(guard.maskText(text)).toBe(`user bob signed in with ${vaultPlaceholder('shop_login')}, then ${vaultPlaceholder('shop_login')}`);
    // the field name says nothing: an innocent "password" field is left alone, a value under any name is masked
    expect(guard.maskValue({ password: 'hunter', note: 'correct-horse-battery' }).value).toEqual({ password: 'hunter', note: vaultPlaceholder('shop_login') });
  });

  it('masks values structurally, keys included, keeping the shape and the same object when nothing matched', () => {
    const guard = new VaultGuard();
    guard.register('k@hub', 'openrouter_key', KEY);
    const clean = { a: [1, 'two', { b: null }] };
    expect(guard.maskValue(clean).value).toBe(clean);
    const masked = guard.maskValue({ headers: [{ key: 'Authorization', value: `Bearer ${KEY}` }], [KEY]: true, n: 3 });
    expect(masked.value).toEqual({ headers: [{ key: 'Authorization', value: `Bearer ${P}` }], [P]: true, n: 3 });
    expect(masked.hits).toEqual(['openrouter_key']);
  });

  it('reports values too short or too plain to hold, and holds the rest', () => {
    const guard = new VaultGuard({ minLength: 8 });
    expect(guard.register('a@hub', 'pin', '1234')).toEqual([{ length: 4, reason: 'short' }]);
    expect(guard.register('b@hub', 'zeros', '00000000000')).toEqual([{ length: 11, reason: 'plain' }]);
    expect(guard.size).toBe(0);
    expect(guard.maskText('pin 1234 and 00000000000')).toBe('pin 1234 and 00000000000');
  });

  it('masks overlapping values as one range, leaving none of either showing', () => {
    const guard = new VaultGuard();
    guard.register('a@hub', 'first_key', 'abcdefgh1234');
    guard.register('b@hub', 'second_key', '1234wxyz5678');
    const masked = guard.mask('>abcdefgh1234wxyz5678<');
    expect(masked.text).toBe(`>${vaultPlaceholder('first_key')}${vaultPlaceholder('second_key')}<`);
    expect([...masked.hits].sort()).toEqual(['first_key', 'second_key']);
    // one value inside a longer one
    guard.register('c@hub', 'inner_key', 'defgh123');
    expect(guard.maskText('xxabcdefgh1234yy')).not.toContain('defgh123');
  });

  it('registers a rotated value before releasing the old one, and keeps a value two claims hold until both let go', () => {
    const guard = new VaultGuard();
    guard.register('k@hub', 'openrouter_key', 'old-value-1234567');
    guard.register('k@hub', 'openrouter_key', 'new-value-7654321');
    expect(guard.maskText('old-value-1234567 new-value-7654321')).toBe(`old-value-1234567 ${P}`);
    guard.register('k@person:act_1', 'openrouter_key', 'new-value-7654321');
    guard.release('k@hub');
    expect(guard.maskText('new-value-7654321')).toBe(P);
    guard.release('k@person:act_1');
    expect(guard.maskText('new-value-7654321')).toBe('new-value-7654321');
    expect(guard.holds('k@hub')).toBe(false);
  });

  it('masks a value split across stream chunks, holding back only what could still become one', () => {
    const guard = new VaultGuard();
    guard.register('k@hub', 'openrouter_key', KEY);
    const stream = guard.stream();
    const parts = ['Your key is sk-or-v1-0123', '456789abcdef01234567', '89abcdef. Done, no more.'];
    const sent = parts.map((part) => stream.push(part)).join('') + stream.end();
    expect(sent).toBe(`Your key is ${P}. Done, no more.`);
    // ordinary text that can't start a value is sent at once
    const plain = guard.stream();
    expect(plain.push('hello world ')).toBe('hello world ');
    expect(plain.push('then s')).toBe('then ');
    expect(plain.end()).toBe('s');
  });

  it('counts every mask by entry and tells listeners where it was', () => {
    const guard = new VaultGuard();
    guard.register('k@hub', 'openrouter_key', KEY);
    const heard: string[] = [];
    const stop = guard.onMask((hits, where) => { heard.push(`${where}:${hits.join(',')}`); });
    guard.maskText(KEY, 'log');
    guard.maskValue({ a: KEY }, 'run');
    stop();
    guard.maskText(KEY, 'log');
    expect(heard).toEqual(['log:openrouter_key', 'run:openrouter_key']);
    expect(guard.leaks().get('openrouter_key')).toBe(3);
  });

  it('handles many values in one pass', () => {
    const guard = new VaultGuard();
    for (let index = 0; index < 500; index++) guard.register(`e${String(index)}@hub`, `key_${String(index)}`, `secret-value-${String(index).padStart(5, '0')}-xyz`);
    const text = `start secret-value-00042-xyz middle secret-value-00499-xyz end ${'filler '.repeat(200)}`;
    const masked = guard.mask(text);
    expect([...masked.hits].sort()).toEqual(['key_42', 'key_499']);
    expect(masked.text.startsWith(`start ${vaultPlaceholder('key_42')} middle ${vaultPlaceholder('key_499')} end`)).toBe(true);
  });
});
