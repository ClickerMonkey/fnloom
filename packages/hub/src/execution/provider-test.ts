/**
 * Trying a provider's details before they are saved (the admin's Test button, `hub/test_provider`): the provider is
 * built from what was typed, with its keys held only in memory for this one call, and asked for its models once, the
 * cheapest call that proves the key (or the machine's AWS login, or the Ollama address) works. OpenRouter lists its
 * models to anyone, so its key is checked on its own key endpoint too. The answer is how many models it can see, or
 * why not in plain words: the key or login refused, signed in without access, the wrong region, nothing answering,
 * or no answer in time.
 */
import type { Provider } from '@aeye/ai';
import { mintId, type ProviderConfig, type ProviderInput, type ProviderKind, type ProviderTestProblem, type ProviderTestResult, type SecretId } from '@fnloom/core';
import { buildProvider, sealProviderInput } from './providers.ts';

/** How long a test waits for the provider (ms). */
export const PROVIDER_TEST_TIMEOUT = 15_000;

/** Where OpenRouter says whether a key is good. */
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/** Each provider kind's name, as the messages say it. */
const NAMES: Readonly<Record<ProviderKind, string>> = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google Gemini', openrouter: 'OpenRouter', ollama: 'Ollama', aws: 'Amazon Bedrock', replicate: 'Replicate' };

/** What a test uses. Tests swap the provider builder and fetch. */
export interface ProviderTestDeps {
  /** The most window assumed for an Ollama model with no `num_ctx` (as the hub builds it). */
  readonly ollamaCap: number;
  readonly build?: typeof buildProvider;
  readonly fetch?: typeof fetch;
  /** How long to wait, in ms (`PROVIDER_TEST_TIMEOUT`). */
  readonly timeout?: number;
}

/** No answer in time. */
class TestTimeout extends Error {
  constructor() { super('no answer in time'); this.name = 'TestTimeout'; }
}

/** Try a provider's details as typed: how many models it can see, or why it can't. Nothing is stored. */
export async function testProvider(input: ProviderInput, deps: ProviderTestDeps): Promise<ProviderTestResult> {
  const timeout = deps.timeout ?? PROVIDER_TEST_TIMEOUT;
  const keys = new Map<SecretId, string>();
  const config = await sealProviderInput(input, (value) => {
    const id = mintId('secret');
    keys.set(id, value);
    return Promise.resolve(id);
  });
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new TestTimeout()); }, timeout); });
  try {
    const models = await Promise.race([probe(config, keys, deps, abort.signal), late]);
    return { ok: true, models, message: okMessage(input, models) };
  } catch (error) {
    const problem = problemOf(error, input.provider);
    return { ok: false, problem, message: redact(problemMessage(problem, input, error, timeout), [...keys.values()]) };
  } finally {
    clearTimeout(timer);
  }
}

/** Build the provider from the config and list its models; OpenRouter's key is checked first. */
async function probe(config: ProviderConfig, keys: ReadonlyMap<SecretId, string>, deps: ProviderTestDeps, signal: AbortSignal): Promise<number> {
  const key = (id: SecretId): Promise<string> => Promise.resolve(keys.get(id) ?? '');
  if (config.provider === 'openrouter') {
    const response = await (deps.fetch ?? globalThis.fetch)(OPENROUTER_KEY_URL, { headers: { authorization: `Bearer ${await key(config.apiKey)}` }, signal });
    if (!response.ok) throw Object.assign(new Error(`OpenRouter answered HTTP ${String(response.status)}`), { status: response.status });
  }
  const provider: Provider = await (deps.build ?? buildProvider)(config, key, deps.ollamaCap);
  if (provider.listModels === undefined) return 0;
  return (await provider.listModels()).length;
}

/** What went right, in words. */
function okMessage(input: ProviderInput, models: number): string {
  const name = NAMES[input.provider];
  const login = input.provider === 'aws' && input.auth.kind === 'environment' ? ' with this machine’s AWS login' : '';
  if (models === 0) {
    return input.provider === 'ollama' ? 'Ollama is running, but it has no models yet. Pull one (ollama pull <model>) and test again.' : `${name} answered${login}, but offers no models to this account.`;
  }
  return `It works: ${name} answered${login} and offers ${String(models)} model${models === 1 ? '' : 's'}.`;
}

/** What an error and the errors under it (`cause`) say: their names, codes, HTTP statuses and messages. */
interface ErrorFacts {
  readonly names: Set<string>;
  readonly codes: Set<string>;
  readonly statuses: Set<number>;
  readonly text: string;
  /** The innermost message: the provider's own words. */
  readonly root: string;
}

function factsOf(error: unknown): ErrorFacts {
  const names = new Set<string>();
  const codes = new Set<string>();
  const statuses = new Set<number>();
  const texts: string[] = [];
  let root = '';
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): void => {
    if (typeof value !== 'object' || value === null || seen.has(value) || depth > 8) return;
    seen.add(value);
    const name = field(value, 'name');
    const code = field(value, 'code');
    const awsCode = field(value, 'Code');
    const message = field(value, 'message');
    const errors = field(value, 'errors');
    if (typeof name === 'string') names.add(name);
    if (typeof code === 'string') codes.add(code);
    if (typeof awsCode === 'string') names.add(awsCode);
    for (const status of [field(value, 'status'), field(value, 'statusCode'), field(field(value, '$metadata'), 'httpStatusCode')]) {
      if (typeof status === 'number') statuses.add(status);
    }
    if (typeof message === 'string' && message !== '') { texts.push(message); root = message; }
    visit(field(value, 'cause'), depth + 1);
    if (Array.isArray(errors)) { for (const inner of errors) visit(inner, depth + 1); }
  };
  visit(error, 0);
  if (typeof error === 'string') { texts.push(error); root = error; }
  return { names, codes, statuses, text: texts.join(' — '), root };
}

/** One property of an error (or anything), read without trusting its shape. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

const has = (set: ReadonlySet<string>, ...values: readonly string[]): boolean => values.some((value) => set.has(value));

/** Network codes that mean nothing answered at the address. */
const UNREACHABLE_CODES = ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'ENOTFOUND', 'EAI_AGAIN'];
/** Errors that mean the key or login was not accepted. */
const CREDENTIAL_NAMES = ['CredentialsProviderError', 'UnrecognizedClientException', 'InvalidSignatureException', 'ExpiredTokenException', 'ExpiredToken', 'InvalidClientTokenId', 'TokenProviderError', 'AuthenticationError', 'GoogleAuthError'];
/** Errors that mean signed in, but not allowed. */
const ACCESS_NAMES = ['AccessDeniedException', 'PermissionDeniedError'];

/** Which kind of failure an error is. */
export function problemOf(error: unknown, provider: ProviderKind): ProviderTestProblem {
  if (error instanceof TestTimeout) return 'timeout';
  const facts = factsOf(error);
  // a Bedrock endpoint that doesn't resolve is a region with no Bedrock (or a misspelt one)
  if (provider === 'aws' && (has(facts.codes, 'ENOTFOUND', 'EAI_AGAIN') || /region|UnknownEndpoint|could not resolve endpoint|getaddrinfo/i.test(facts.text))) return 'region';
  if (has(facts.codes, ...UNREACHABLE_CODES) || (provider === 'ollama' && /fetch failed|ECONNREFUSED/i.test(facts.text))) return 'unreachable';
  if (has(facts.names, ...CREDENTIAL_NAMES) || /could not load credentials/i.test(facts.text)) return 'credentials';
  if (has(facts.names, ...ACCESS_NAMES)) return 'access';
  if (facts.statuses.has(401)) return 'credentials';
  if (facts.statuses.has(403)) return 'access';
  if (/invalid[ _-]?(x-)?api[ _-]?key|api key not valid|incorrect api key|invalid_api_key|security token included in the request is invalid|unauthori[sz]ed|authentication/i.test(facts.text)) return 'credentials';
  if (/not authori[sz]ed to perform|access denied|don.t have access|permission denied/i.test(facts.text)) return 'access';
  if (/fetch failed/i.test(facts.text)) return 'unreachable';
  return 'other';
}

/** A failure in words, for the admin. */
function problemMessage(problem: ProviderTestProblem, input: ProviderInput, error: unknown, timeout: number): string {
  const name = NAMES[input.provider];
  const environment = input.provider === 'aws' && input.auth.kind === 'environment';
  const said = factsOf(error).root.trim();
  switch (problem) {
    case 'timeout': return `${name} didn’t answer within ${String(Math.round(timeout / 1000))} seconds. Check the address and this machine’s network, then try again.`;
    case 'region': return input.provider === 'aws'
      ? `Bedrock didn’t answer in the region “${input.region}”. Check the region is spelt right (like us-east-1) and that Bedrock is offered there.`
      : `${name} didn’t answer: ${said}`;
    case 'unreachable': return input.provider === 'ollama'
      ? `Nothing answered at ${input.baseURL}. Is Ollama running there? Start it (ollama serve) or fix the address.`
      : `Couldn’t reach ${name} from the hub’s machine. Check its network${input.provider === 'openai' ? ' and the base URL' : ''}.`;
    case 'credentials':
      if (environment) {
        return /expired/i.test(factsOf(error).text)
          ? 'This machine’s AWS login has expired. Sign in again on the hub’s machine (for example aws sso login), then test again.'
          : /could not load credentials/i.test(factsOf(error).text)
            ? 'The hub found no AWS login on its machine. Sign in there (aws sso login or aws configure), or give the hub the AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY env vars or an instance role, then restart the hub.'
            : 'AWS didn’t accept this machine’s AWS login. Sign in again on the hub’s machine, then test again.';
      }
      return input.provider === 'aws' && input.auth.kind === 'keys'
        ? 'AWS didn’t accept these access keys. Check both were copied whole and haven’t been turned off or expired.'
        : `${name} didn’t accept the key. Check it was copied whole and hasn’t been revoked.`;
    case 'access': return input.provider === 'aws'
      ? `The ${environment ? 'AWS login' : 'sign-in'} works, but it isn’t allowed to use Bedrock in ${input.region}. It needs permission to list and call Bedrock models (bedrock:ListFoundationModels and bedrock:InvokeModel). AWS said: ${said}`
      : `${name} accepted the key but won’t let it list models. Check the key’s permissions or the account’s plan. ${name} said: ${said}`;
    case 'other': return `${name} answered with an error: ${said === '' ? 'no reason given' : said}`;
  }
}

/** Never say a typed key back, even when a provider's error quotes it. */
function redact(message: string, secrets: readonly string[]): string {
  return secrets.reduce((text, secret) => (secret.length < 4 ? text : text.split(secret).join('…')), message);
}
