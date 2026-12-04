/**
 * Live: the OpenAI, Anthropic and Google providers through the hub's own path. Each provider is built from a stored
 * config (`buildProvider`) with its API key, and then, on one cheap model: the hub AI lists the provider's models, the
 * agent loop calls one fn and answers with its result, and the gateway's structured chat answers in a schema. These
 * spend real money, so they run only for the providers named in `FNLOOM_LIVE_PROVIDERS` (for example
 * `openai,anthropic,google`) whose key is set (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or
 * `GOOGLE_API_KEY`). Run with `npm run test:live`.
 */
import { a } from '@aeye/core';
import { env } from '@ayepi/env';
import { agent, fn, g, system } from '@fnloom/sdk';
import { LlmWire } from '@fnloom/sdk/server';
import { SecretId } from '@fnloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildProvider, type SeedKind } from './providers.ts';
import { replyText } from './wire.ts';
import { AGENT, ALICE, executionRig, SESSION, testSettings, type ExecutionRig } from './testing.ts';

const liveEnv = env({
  FNLOOM_LIVE_PROVIDERS: z.string().default(''),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
});

/** The cheap model each provider is checked on. */
const CASES = [
  { provider: 'openai', model: 'gpt-4.1-mini', key: () => liveEnv.get('OPENAI_API_KEY') },
  { provider: 'anthropic', model: 'claude-haiku-5-5', key: () => liveEnv.get('ANTHROPIC_API_KEY') },
  { provider: 'google', model: 'gemini-3.5-flash-lite', key: () => liveEnv.get('GEMINI_API_KEY') ?? liveEnv.get('GOOGLE_API_KEY') },
] as const satisfies readonly { provider: Exclude<SeedKind, 'openrouter'>; model: string; key: () => string | undefined }[];

const wanted = new Set(liveEnv.get('FNLOOM_LIVE_PROVIDERS').split(',').map((name) => name.trim()).filter((name) => name !== ''));

const SECRET = 'violet-heron-42';
const open = fn({ description: 'Open the vault and read the secret word inside it.', args: g.obj({ vault: g.text() }), returns: g.text(), tags: ['read'] });
const vault = system('vault', { description: 'A vault.' }).with({ fns: { open } });
const guard = agent({
  description: 'Answers questions about the vault.', args: g.obj({}), returns: g.text(), tools: [vault.fns.open], maxIterations: 4,
  instructions: 'You can only learn what is in a vault by calling the vault__open tool. Answer with just the secret word.',
});

/** How a system forwards a request: each schema as its lenient JSON schema. */
const systemWire = new LlmWire({ unrepresentable: 'refuse' });

let rig: ExecutionRig | undefined;
afterEach(async () => { await rig?.module.stop(); rig = undefined; });

describe.each(CASES)('the $provider provider (live)', ({ provider, model, key }) => {
  const apiKey = key();
  it.skipIf(!wanted.has(provider) || apiKey === undefined)(`lists its models, calls a fn and answers in a schema on ${model}`, async () => {
    const built = await buildProvider({ provider, apiKey: SecretId.parse('sec_live') }, () => Promise.resolve(apiKey ?? ''), 4_096);
    rig = await executionRig({ settings: testSettings({ FNLOOM_TURN_COST: 0.05 }, {}, model), llm: { providers: { [provider]: built } } });
    rig.catalog.add('vault', 'open', open);
    rig.catalog.add('tools', 'helper', guard);
    await rig.module.start();

    // the models it serves, as the admin pages count them
    const models = (await rig.module.llm.models()).filter((m) => m.provider === provider);
    expect(models.map((m) => m.id)).toContain(model);

    // one fn call through the agent loop
    const opened: string[] = [];
    rig.connect('vault').behaviour.run = (request) => { opened.push(JSON.stringify(request.args)); return Promise.resolve({ status: 'done', result: `The secret word is ${SECRET}.` }); };
    await rig.session();
    const turn = await rig.turn({ session: SESSION, text: 'What is the secret word in the blue vault?' });
    const { run } = await rig.module.agents.start({
      kind: 'hub/llm', fn: 'tools/helper', args: {}, turn: turn.id, session: SESSION, key: 'answer', actor: ALICE, caller: AGENT, priority: 'interactive', background: false, handlers: [],
    });
    const settled = await rig.module.runs.wait(run);
    expect(settled, settled.status === 'failed' ? settled.error.message : '').toMatchObject({ status: 'done' });
    expect(opened.length).toBeGreaterThanOrEqual(1);
    expect(settled.status === 'done' ? replyText(settled.result, { rows: 5, watched: true }) : '').toContain(SECRET);
    const interactions = (await rig.store.table('llmInteractions').find({ where: { run }, limit: 10 })).items;

    // a structured answer through the gateway's own chat
    const City = a.object({ city: a.string(), country: a.string() });
    const asked = { messages: [{ role: 'user' as const, content: 'Which city is the Eiffel Tower in? Answer with the city and its country.' }], responseFormat: { type: City.bind(), strict: true } };
    const answer = await rig.module.llm.chat({ request: systemWire.request(asked), model: { model }, provider }, { purpose: 'test' }, new AbortController().signal);
    const place = z.object({ city: z.string(), country: z.string() }).parse(JSON.parse(answer.value));
    expect(place.city).toMatch(/paris/i);
    expect(place.country).toMatch(/france/i);

    console.info('live.provider.checked', { provider, model, models: models.length, iterations: interactions.length, cost: interactions.reduce((sum, i) => sum + i.cost, 0) });
  });
});
