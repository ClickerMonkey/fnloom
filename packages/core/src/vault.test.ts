/** The Vault's shapes: placeholders found and filled, hosts, scopes, and what a value shows of itself. */
import { describe, expect, it } from 'vitest';
import { ActorId } from './primitives.ts';
import { hostAllowed, hostOf, placeholdersIn, VaultHost, VaultName, vaultLast4, vaultPlaceholder, vaultScopeKey, vaultScopeOf, vaultText, withPlaceholders } from './vault.ts';

describe('vault placeholders', () => {
  it('finds every entry a value names, in keys and nested values, each once', () => {
    const P = vaultPlaceholder('maps_api_key');
    expect(P).toBe('⟦vault:maps_api_key⟧');
    expect(placeholdersIn({ headers: [`Bearer ${P}`], [vaultPlaceholder('region')]: 1, more: [P, null, 3] })).toEqual(['maps_api_key', 'region']);
    expect(placeholdersIn('no placeholders here')).toEqual([]);
    expect(placeholdersIn('⟦vault:Bad-Name⟧')).toEqual([]);
  });

  it('fills placeholders with each value\'s text, leaving unknown ones', () => {
    const filled = withPlaceholders({ url: `/x?k=${vaultPlaceholder('a_key')}`, [vaultPlaceholder('a_key')]: [vaultPlaceholder('other')], n: 1, no: null }, (name) => (name === 'a_key' ? 'v1' : undefined));
    expect(filled).toEqual({ url: '/x?k=v1', v1: [vaultPlaceholder('other')], n: 1, no: null });
    expect(vaultText('text')).toBe('text');
    expect(vaultText({ user: 'bob' })).toBe('{"user":"bob"}');
  });

  it('reads hosts and checks them, wildcards covering subdomains only', () => {
    expect(hostOf('https://API.Example.com/v1')).toBe('api.example.com');
    expect(hostOf('not a url')).toBeUndefined();
    expect(hostAllowed(['openrouter.ai'], 'OpenRouter.ai')).toBe(true);
    expect(hostAllowed(['*.example.com'], 'api.example.com')).toBe(true);
    expect(hostAllowed(['*.example.com'], 'example.com')).toBe(false);
    expect(hostAllowed(['openrouter.ai'], 'evil.test')).toBe(false);
    expect(VaultHost.safeParse('api.example.com').success).toBe(true);
    expect(VaultHost.safeParse('https://x').success).toBe(false);
    expect(VaultName.safeParse('Maps-Key').success).toBe(false);
  });

  it('keys scopes and reads them back', () => {
    const person = ActorId.parse('act_bob');
    for (const scope of [{ kind: 'hub' as const }, { kind: 'group' as const, group: ActorId.parse('act_team') }, { kind: 'person' as const, person }]) {
      expect(vaultScopeOf(vaultScopeKey(scope))).toEqual(scope);
    }
    expect(vaultScopeKey({ kind: 'person', person })).toBe('person:act_bob');
  });

  it('shows the last four of a value only when it is long enough', () => {
    expect(vaultLast4('sk-0123456789ab')).toBe('89ab');
    expect(vaultLast4('short')).toBeUndefined();
    expect(vaultLast4({ user: 'bob', password: 'correct-horse' })).toBe('se"}');
  });
});
