import { ActorId, mintId, SecretId, type SecretId as SecretIdType } from '@fnloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLog, testStore } from '../testing.ts';
import { buildProvider, explainedFetch, fillProviderKeys, openRouterProviders, ProviderKeyNeeded, providerSettings, sealProviderInput, StoredProviders, type ProviderSource, type SeedKeys } from './providers.ts';
import { secretsOf } from '../api/admin-ops.ts';
import { SCRIPTED_AS, ScriptedProvider, TEST_MODEL, executionRig, type ExecutionRig } from './testing.ts';

const OWNER = ActorId.parse('act_hub');

/** A vault in memory. */
class MemoryVault {
  readonly values = new Map<SecretIdType, string>();
  store(input: { value: string }): Promise<SecretIdType> {
    const id = mintId('secret');
    this.values.set(id, input.value);
    return Promise.resolve(id);
  }
  reveal(id: SecretIdType): Promise<string | undefined> {
    return Promise.resolve(this.values.get(id));
  }
}

async function stored(seed?: string | SeedKeys) {
  const store = await testStore();
  const vault = new MemoryVault();
  const { log, records } = memoryLog();
  const providers = new StoredProviders({ store, secrets: vault, log, clock: () => 7, seed: seed === undefined ? undefined : { keys: typeof seed === 'string' ? { openrouter: seed } : seed, owner: OWNER }, ollamaCap: 4_096 });
  return { store, vault, records, providers };
}

describe('stored providers', () => {
  it('builds OpenAI and OpenRouter from their records with the keys revealed', async () => {
    const key = (id: SecretIdType): Promise<string> => Promise.resolve(`key of ${id}`);
    const openai = await buildProvider({ provider: 'openai', apiKey: SecretId.parse('sec_1'), baseURL: 'https://llm.example.com/v1' }, key, 4_096);
    expect(openai.name).toBe('openai');
    expect((await buildProvider({ provider: 'openrouter', apiKey: SecretId.parse('sec_2') }, key, 4_096)).name).toBe('openrouter');
  });

  it('builds Replicate from its record with its token revealed and aeye’s per-model transformers', async () => {
    const key = (id: SecretIdType): Promise<string> => Promise.resolve(`key of ${id}`);
    const replicate = await buildProvider({ provider: 'replicate', apiKey: SecretId.parse('sec_5') }, key, 4_096);
    expect(replicate.name).toBe('replicate');
    expect(replicate.config).toMatchObject({ apiKey: 'key of sec_5' });
    expect(replicate.config).toHaveProperty(['transformers', 'black-forest-labs/flux-fill-pro']);
  });

  it('builds Anthropic and Google from their records with the keys revealed', async () => {
    const key = (id: SecretIdType): Promise<string> => Promise.resolve(`key of ${id}`);
    const anthropic = await buildProvider({ provider: 'anthropic', apiKey: SecretId.parse('sec_3') }, key, 4_096);
    expect(anthropic.name).toBe('anthropic');
    expect(anthropic.config).toMatchObject({ apiKey: 'key of sec_3' });
    const google = await buildProvider({ provider: 'google', apiKey: SecretId.parse('sec_4') }, key, 4_096);
    expect(google.name).toBe('google');
    expect(google.config).toMatchObject({ apiKey: 'key of sec_4' });
  });

  it('seeds every bootstrap key as its provider’s record, skipping empty ones', async () => {
    const { store, vault, providers } = await stored({ openai: 'sk-oa', anthropic: 'sk-ant', google: 'gm-key', openrouter: '' });
    expect(Object.keys(await providers.load()).sort()).toEqual(['anthropic', 'google', 'openai']);
    const records = (await store.table('providers').find({ limit: 10 })).items;
    expect(records).toHaveLength(3);
    const keys = await Promise.all(records.map(async (r) => [r.config.provider, 'apiKey' in r.config ? await vault.reveal(r.config.apiKey) : undefined]));
    expect(Object.fromEntries(keys)).toEqual({ openai: 'sk-oa', anthropic: 'sk-ant', google: 'gm-key' });
  });

  it('seeds the bootstrap OpenRouter key as the first record, once', async () => {
    const { store, vault, providers } = await stored('sk-or-boot');
    expect(Object.keys(await providers.load())).toEqual(['openrouter']);
    expect(Object.keys(await providers.load())).toEqual(['openrouter']);
    const records = (await store.table('providers').find({ limit: 5 })).items;
    expect(records).toHaveLength(1);
    const config = records[0]?.config;
    if (config?.provider !== 'openrouter') { throw new Error('expected an openrouter record'); }
    expect(await vault.reveal(config.apiKey)).toBe('sk-or-boot');
  });

  it('uses the stored records over the bootstrap key, and leaves out the ones it can’t build', async () => {
    const { store, vault, records, providers } = await stored('sk-or-boot');
    const apiKey = await vault.store({ value: 'sk-openai' });
    await store.table('providers').insert({ id: mintId('provider'), config: { provider: 'openai', apiKey }, createdAt: 1 });
    await store.table('providers').insert({ id: mintId('provider'), config: { provider: 'openrouter', apiKey: SecretId.parse('sec_gone') }, createdAt: 2 });
    expect(Object.keys(await providers.load())).toEqual(['openai']);
    expect(records.filter((r) => r.msg === 'provider.unusable').map((r) => r['provider']).sort()).toEqual(['openrouter']);
    expect(records.some((r) => r.msg === 'provider.seeded')).toBe(false);
  });

  it('gives no providers without records or a key', async () => {
    const { providers } = await stored();
    expect(await providers.load()).toEqual({});
    expect(openRouterProviders(undefined)).toEqual({});
  });
});

let rig: ExecutionRig | undefined;
afterEach(async () => { await rig?.module.stop(); rig = undefined; });

describe('the hub AI over stored providers', () => {
  it('starts with the stored providers and is rebuilt with new ones on reload', async () => {
    let current: Awaited<ReturnType<ProviderSource['load']>> = {};
    const source: ProviderSource = { load: () => Promise.resolve(current) };
    const r = await executionRig({ llm: { stored: source, models: [TEST_MODEL] } });
    rig = r;
    expect(await r.module.llm.models()).toEqual([]);
    current = { [SCRIPTED_AS]: new ScriptedProvider() };
    await r.module.start();
    expect((await r.module.llm.models()).map((m) => m.id)).toEqual(['test-model']);
    current = {};
    await r.module.providers.reload();
    expect(await r.module.llm.models()).toEqual([]);
  });
});

describe('the AWS Bedrock provider', () => {
  const keys: Record<string, string> = { sec_sk: 'secret-key', sec_st: 'session', sec_ak: 'bedrock-key' };
  const reveal = (id: SecretIdType): Promise<string> => Promise.resolve(keys[id] ?? '');

  it('is built with an access key pair (and session token) revealed from the vault', async () => {
    const provider = await buildProvider({
      provider: 'aws', region: 'eu-west-1', profilePrefix: 'eu.', auth: { kind: 'keys', accessKeyId: 'AKID', secretAccessKey: SecretId.parse('sec_sk'), sessionToken: SecretId.parse('sec_st') },
    }, reveal, 4_096);
    expect(provider.name).toBe('aws-bedrock');
    expect(provider.config).toEqual({ region: 'eu-west-1', modelPrefix: 'eu.', credentials: { accessKeyId: 'AKID', secretAccessKey: 'secret-key', sessionToken: 'session' } });
  });

  it('is built with a Bedrock API key', async () => {
    const provider = await buildProvider({ provider: 'aws', region: 'us-east-1', auth: { kind: 'apiKey', apiKey: SecretId.parse('sec_ak') } }, reveal, 4_096);
    expect(provider.config).toEqual({ region: 'us-east-1', apiKey: 'bedrock-key' });
  });

  it('is built with no credentials for the machine’s own AWS login, so the AWS SDK finds it', async () => {
    const asked: SecretIdType[] = [];
    const provider = await buildProvider({ provider: 'aws', region: 'us-west-2', auth: { kind: 'environment' }, zdrAccount: true }, (id) => { asked.push(id); return reveal(id); }, 4_096);
    expect(provider.config).toEqual({ region: 'us-west-2', privacy: { zdrAccount: true } });
    expect(provider.config).not.toHaveProperty('credentials');
    expect(provider.config).not.toHaveProperty('apiKey');
    expect(asked).toEqual([]);
  });
});

describe('sealing a provider as typed', () => {
  const sealer = () => {
    const sealed: string[] = [];
    const seal = (value: string): Promise<SecretIdType> => { sealed.push(value); return Promise.resolve(SecretId.parse(`sec_${String(sealed.length)}`)); };
    return { sealed, seal };
  };

  it('keeps every field besides the keys, the zero data retention switch too', async () => {
    const { sealed, seal } = sealer();
    expect(await sealProviderInput({ provider: 'openai', apiKey: 'sk-1', baseURL: 'https://llm.example.com/v1', zdrAccount: true }, seal))
      .toEqual({ provider: 'openai', apiKey: 'sec_1', baseURL: 'https://llm.example.com/v1', zdrAccount: true });
    expect(await sealProviderInput({ provider: 'anthropic', apiKey: 'sk-ant', zdrAccount: true }, seal)).toEqual({ provider: 'anthropic', apiKey: 'sec_2', zdrAccount: true });
    expect(await sealProviderInput({ provider: 'aws', region: 'eu-west-1', profilePrefix: 'eu.', zdrAccount: true, auth: { kind: 'keys', accessKeyId: 'AKID', secretAccessKey: 'sk' } }, seal))
      .toEqual({ provider: 'aws', region: 'eu-west-1', profilePrefix: 'eu.', zdrAccount: true, auth: { kind: 'keys', accessKeyId: 'AKID', secretAccessKey: 'sec_3' } });
    expect(sealed).toEqual(['sk-1', 'sk-ant', 'sk']);
  });

  it('seals nothing for Bedrock on the machine’s own login or for Ollama', async () => {
    const { sealed, seal } = sealer();
    expect(await sealProviderInput({ provider: 'aws', region: 'us-east-1', auth: { kind: 'environment' } }, seal)).toEqual({ provider: 'aws', region: 'us-east-1', auth: { kind: 'environment' } });
    expect(await sealProviderInput({ provider: 'ollama', baseURL: 'http://127.0.0.1:11434' }, seal)).toEqual({ provider: 'ollama', baseURL: 'http://127.0.0.1:11434' });
    expect(sealed).toEqual([]);
  });

  it('lists the secrets each config holds', () => {
    expect(secretsOf({ provider: 'aws', region: 'us-east-1', auth: { kind: 'environment' } })).toEqual([]);
    expect(secretsOf({ provider: 'aws', region: 'us-east-1', auth: { kind: 'apiKey', apiKey: SecretId.parse('sec_ak') } })).toEqual(['sec_ak']);
    expect(secretsOf({ provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'A', secretAccessKey: SecretId.parse('sec_sk'), sessionToken: SecretId.parse('sec_st') } })).toEqual(['sec_sk', 'sec_st']);
    expect(secretsOf({ provider: 'ollama', baseURL: 'http://127.0.0.1:11434' })).toEqual([]);
  });
});

describe('provider errors', () => {
  it('give an error response with no body a message with its status and path', async () => {
    const base = (): Promise<Response> => Promise.resolve(new Response(null, { status: 404, statusText: 'Not Found' }));
    const res = await explainedFetch(base)('https://generativelanguage.googleapis.com/v1beta/models/x:generateContent?alt=sse', {});
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 404, message: 'HTTP 404 Not Found at /v1beta/models/x:generateContent' } });
  });

  it('leave answers with a body as they are', async () => {
    const body = '{"error":{"message":"bad key"}}';
    const res = await explainedFetch(() => Promise.resolve(new Response(body, { status: 401 })))('https://api.anthropic.com/v1/messages', {});
    expect(await res.text()).toBe(body);
    const ok = await explainedFetch(() => Promise.resolve(new Response('', { status: 200 })))('https://api.anthropic.com/v1/messages', {});
    expect(ok.status).toBe(200);
  });
});

describe('editing a saved provider', () => {
  const saved = new Map<SecretIdType, string>();
  const keep = (value: string): SecretIdType => { const id = mintId('secret'); saved.set(id, value); return id; };
  const reveal = (id: SecretIdType): Promise<string | undefined> => Promise.resolve(saved.get(id));

  it('fills a key left out from the saved provider, and takes a typed one over it', async () => {
    const config = { provider: 'openai' as const, apiKey: keep('sk-saved') };
    await expect(fillProviderKeys({ provider: 'openai', zdrAccount: true }, config, reveal)).resolves.toEqual({ provider: 'openai', apiKey: 'sk-saved', zdrAccount: true });
    await expect(fillProviderKeys({ provider: 'openai', apiKey: 'sk-new' }, config, reveal)).resolves.toEqual({ provider: 'openai', apiKey: 'sk-new' });
  });

  it('refuses a key it has nothing saved to keep: a new provider, another kind, Bedrock signing in another way', async () => {
    await expect(fillProviderKeys({ provider: 'anthropic' }, undefined, reveal)).rejects.toBeInstanceOf(ProviderKeyNeeded);
    await expect(fillProviderKeys({ provider: 'anthropic' }, { provider: 'openai', apiKey: keep('sk-o') }, reveal)).rejects.toThrow('Anthropic needs its API key');
    const bedrock = { provider: 'aws' as const, region: 'us-east-1', auth: { kind: 'apiKey' as const, apiKey: keep('br-key') } };
    await expect(fillProviderKeys({ provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'AKIA' } }, bedrock, reveal)).rejects.toThrow('secret access key');
    await expect(fillProviderKeys({ provider: 'aws', region: 'eu-west-1', auth: { kind: 'environment' } }, bedrock, reveal)).resolves.toEqual({ provider: 'aws', region: 'eu-west-1', auth: { kind: 'environment' } });
  });

  it('keeps a session token only with the secret key it came with', async () => {
    const keys = { provider: 'aws' as const, region: 'us-east-1', auth: { kind: 'keys' as const, accessKeyId: 'AKIA', secretAccessKey: keep('secret'), sessionToken: keep('token') } };
    await expect(fillProviderKeys({ provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'AKIA' } }, keys, reveal))
      .resolves.toEqual({ provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'AKIA', secretAccessKey: 'secret', sessionToken: 'token' } });
    await expect(fillProviderKeys({ provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'AKIB', secretAccessKey: 'other' } }, keys, reveal))
      .resolves.toEqual({ provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'AKIB', secretAccessKey: 'other' } });
  });

  it('shows a saved provider with each key as its last four characters', async () => {
    await expect(providerSettings({ provider: 'openrouter', apiKey: keep('sk-or-v1-abcdef') }, reveal)).resolves.toEqual({ provider: 'openrouter', apiKey: 'cdef' });
    const keys = { provider: 'aws' as const, region: 'us-east-1', profilePrefix: 'us.', auth: { kind: 'keys' as const, accessKeyId: 'AKIA', secretAccessKey: keep('wxyz1234') } };
    await expect(providerSettings(keys, reveal)).resolves.toEqual({ provider: 'aws', region: 'us-east-1', profilePrefix: 'us.', auth: { kind: 'keys', accessKeyId: 'AKIA', secretAccessKey: '1234' } });
    // a key that can't be read shows nothing rather than failing the list
    await expect(providerSettings({ provider: 'google', apiKey: mintId('secret') }, reveal)).resolves.toEqual({ provider: 'google', apiKey: '' });
  });
});
