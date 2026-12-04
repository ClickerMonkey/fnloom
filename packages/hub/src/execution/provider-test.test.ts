import type { ModelInfo, Provider } from '@aeye/ai';
import type { ProviderConfig, ProviderInput, SecretId } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { testProvider, type ProviderTestDeps } from './provider-test.ts';
import type { buildProvider } from './providers.ts';
import { TEST_MODEL } from './testing.ts';

/** An error shaped like the ones the providers' SDKs throw: a name, maybe a status, code or cause. */
function failure(message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), extra);
}

/** A provider builder whose provider lists `models` models, or throws `error`, and records what it was built with. */
function fake(outcome: { models?: number; error?: Error; never?: boolean }) {
  const built: { config: ProviderConfig; keys: Record<string, string> }[] = [];
  const build: typeof buildProvider = async (config, key) => {
    const keys: Record<string, string> = {};
    for (const id of secretIds(config)) { keys[id] = await key(id); }
    built.push({ config, keys });
    const listModels = (): Promise<ModelInfo[]> => {
      if (outcome.never === true) return new Promise(() => { /* never answers */ });
      if (outcome.error !== undefined) return Promise.reject(outcome.error);
      return Promise.resolve(Array.from({ length: outcome.models ?? 0 }, () => TEST_MODEL));
    };
    const provider: Provider = { name: config.provider, config: {}, listModels, checkHealth: () => Promise.resolve(true) };
    return provider;
  };
  return { build, built };
}

function secretIds(config: ProviderConfig): SecretId[] {
  if ('apiKey' in config) return [config.apiKey];
  if (config.provider !== 'aws') return [];
  if (config.auth.kind === 'apiKey') return [config.auth.apiKey];
  if (config.auth.kind === 'keys') return [config.auth.secretAccessKey];
  return [];
}

const ENV: ProviderInput = { provider: 'aws', region: 'us-east-1', auth: { kind: 'environment' } };
const KEYS: ProviderInput = { provider: 'aws', region: 'us-east-1', auth: { kind: 'keys', accessKeyId: 'AKID', secretAccessKey: 'shhh-secret' } };
const OLLAMA: ProviderInput = { provider: 'ollama', baseURL: 'http://127.0.0.1:11434' };
const okFetch: typeof fetch = () => Promise.resolve(new Response('{}', { status: 200 }));

const run = (input: ProviderInput, deps: Partial<ProviderTestDeps> & Pick<ProviderTestDeps, 'build'>) => testProvider(input, { ollamaCap: 4_096, fetch: okFetch, ...deps });

describe('testing a provider before saving it', () => {
  it('says how many models it can see, with the typed key held only for the call', async () => {
    const { build, built } = fake({ models: 3 });
    expect(await run({ provider: 'openai', apiKey: 'sk-typed' }, { build })).toEqual({ ok: true, models: 3, message: 'It works: OpenAI answered and offers 3 models.' });
    expect(Object.values(built[0]?.keys ?? {})).toEqual(['sk-typed']);
  });

  it('builds Bedrock on the machine’s own login with no keys, and says so', async () => {
    const { build, built } = fake({ models: 1 });
    const result = await run(ENV, { build });
    expect(result).toMatchObject({ ok: true, models: 1, message: 'It works: Amazon Bedrock answered with this machine’s AWS login and offers 1 model.' });
    expect(built[0]?.config).toEqual(ENV);
    expect(built[0]?.keys).toEqual({});
  });

  it('says when Ollama answers but has no models', async () => {
    const { build } = fake({ models: 0 });
    expect((await run(OLLAMA, { build })).message).toMatch(/no models yet/);
  });

  it('gives up after the timeout', async () => {
    const { build } = fake({ never: true });
    const result = await run(OLLAMA, { build, timeout: 20 });
    expect(result).toMatchObject({ ok: false, problem: 'timeout' });
    expect(result.message).toMatch(/didn’t answer within 0 seconds/);
  });

  it('checks OpenRouter’s key on its own, since its models list is open to anyone', async () => {
    const { build, built } = fake({ models: 300 });
    const asked: string[] = [];
    const refuse: typeof fetch = (url, init) => {
      asked.push(`${url instanceof Request ? url.url : url.toString()} ${new Headers(init?.headers).get('authorization') ?? ''}`);
      return Promise.resolve(new Response('{"error":{"message":"No auth credentials found"}}', { status: 401 }));
    };
    const result = await run({ provider: 'openrouter', apiKey: 'sk-or-bad' }, { build, fetch: refuse });
    expect(result).toMatchObject({ ok: false, problem: 'credentials', message: 'OpenRouter didn’t accept the key. Check it was copied whole and hasn’t been revoked.' });
    expect(asked).toEqual(['https://openrouter.ai/api/v1/key Bearer sk-or-bad']);
    expect(built).toEqual([]);
  });
});

describe('a failed provider test, in words', () => {
  /** The result of a test whose model listing throws `error`. */
  const failed = async (input: ProviderInput, error: Error) => run(input, { build: fake({ error }).build });

  it('Bedrock on the machine’s login: no login found', async () => {
    const result = await failed(ENV, failure('[aws-bedrock] Failed to list models', { cause: failure('Could not load credentials from any providers', { name: 'CredentialsProviderError' }) }));
    expect(result).toMatchObject({ ok: false, problem: 'credentials' });
    expect(result.message).toMatch(/^The hub found no AWS login on its machine/);
  });

  it('Bedrock on the machine’s login: the login has expired', async () => {
    const result = await failed(ENV, failure('[aws-bedrock] Failed to list models', { cause: failure('The security token included in the request is expired', { name: 'ExpiredTokenException', $metadata: { httpStatusCode: 403 } }) }));
    expect(result).toMatchObject({ problem: 'credentials' });
    expect(result.message).toMatch(/AWS login has expired/);
  });

  it('Bedrock with access keys: the keys are refused (a 403 that is really bad keys)', async () => {
    const result = await failed(KEYS, failure('[aws-bedrock] Failed to list models', { cause: failure('The security token included in the request is invalid.', { name: 'UnrecognizedClientException', $metadata: { httpStatusCode: 403 } }) }));
    expect(result).toMatchObject({ problem: 'credentials', message: 'AWS didn’t accept these access keys. Check both were copied whole and haven’t been turned off or expired.' });
  });

  it('Bedrock: signed in, but no Bedrock access', async () => {
    const said = 'User: arn:aws:iam::1:user/x is not authorized to perform: bedrock:ListFoundationModels';
    const result = await failed(ENV, failure('[aws-bedrock] Failed to list models', { cause: failure(said, { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } }) }));
    expect(result).toMatchObject({ problem: 'access' });
    expect(result.message).toMatch(/^The AWS login works, but it isn’t allowed to use Bedrock in us-east-1/);
    expect(result.message).toContain(said);
  });

  it('Bedrock: the wrong region', async () => {
    const result = await failed({ ...ENV, region: 'us-nowhere-9' }, failure('[aws-bedrock] Failed to list models', { cause: failure('getaddrinfo ENOTFOUND bedrock.us-nowhere-9.amazonaws.com', { code: 'ENOTFOUND' }) }));
    expect(result).toMatchObject({ problem: 'region' });
    expect(result.message).toMatch(/^Bedrock didn’t answer in the region “us-nowhere-9”/);
  });

  it('Ollama: not running', async () => {
    const result = await failed(OLLAMA, failure('[ollama] Failed to list models', { cause: Object.assign(new TypeError('fetch failed'), { cause: failure('connect ECONNREFUSED 127.0.0.1:11434', { code: 'ECONNREFUSED' }) }) }));
    expect(result).toMatchObject({ problem: 'unreachable', message: 'Nothing answered at http://127.0.0.1:11434. Is Ollama running there? Start it (ollama serve) or fix the address.' });
  });

  it('OpenAI and Anthropic: a bad key (401), with the key never said back', async () => {
    const openai = await failed({ provider: 'openai', apiKey: 'sk-oops-123456' }, failure('[openai] Failed to list models', { cause: failure('401 Incorrect API key provided: sk-oops-123456.', { name: 'AuthenticationError', status: 401 }) }));
    expect(openai).toMatchObject({ problem: 'credentials', message: 'OpenAI didn’t accept the key. Check it was copied whole and hasn’t been revoked.' });
    const anthropic = await failed({ provider: 'anthropic', apiKey: 'sk-ant' }, failure('[anthropic] Failed to list models', { cause: failure('invalid x-api-key', { status: 401 }) }));
    expect(anthropic).toMatchObject({ problem: 'credentials' });
  });

  it('Google: a key that is not valid', async () => {
    const result = await failed({ provider: 'google', apiKey: 'AIza-bad' }, failure('API key not valid. Please pass a valid API key.', { name: 'GoogleAuthError', status: 400 }));
    expect(result).toMatchObject({ problem: 'credentials', message: 'Google Gemini didn’t accept the key. Check it was copied whole and hasn’t been revoked.' });
  });

  it('a key that works but may not list models (403)', async () => {
    const result = await failed({ provider: 'openai', apiKey: 'sk-1' }, failure('[openai] Failed to list models', { cause: failure('You have insufficient permissions for this operation.', { status: 403 }) }));
    expect(result).toMatchObject({ problem: 'access' });
    expect(result.message).toMatch(/^OpenAI accepted the key but won’t let it list models/);
  });

  it('anything else, in the provider’s own words with any typed key taken out', async () => {
    const result = await failed({ provider: 'openai', apiKey: 'sk-secret-xyz', baseURL: 'https://llm.example.com/v1' }, failure('[openai] Failed to list models', { cause: failure('Model list unavailable for sk-secret-xyz', { status: 500 }) }));
    expect(result).toEqual({ ok: false, problem: 'other', message: 'OpenAI answered with an error: Model list unavailable for …' });
  });
});
