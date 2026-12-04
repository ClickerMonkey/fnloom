/**
 * Image calls through the hub AI with a fake aeye provider: an edit's picture, mask and references reach
 * `ai.image.edit`; each call is recorded with its units and settled cost; budgets hold aeye's dollar estimate (by
 * picture, quality and size) and refuse before anything is sent; zero data retention refuses before anything is sent;
 * drafts reach the caller while it works; and an estimate is aeye's own, with nothing held, recorded or sent.
 */
import type { ImageEditRequest, ImageGenerationChunk, ImageGenerationRequest, ImageGenerationResponse, ModelInfo, Provider } from '@aeye/ai';
import { models as knownModels } from '@aeye/models';
import { limiter } from '@ayepi/rate';
import { RunId, SystemName, TurnId, type Run } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { StoreModelCallLog } from '../metrics/calls.ts';
import { memoryLog, RecordingBus, testStore } from '../testing.ts';
import { AeyeLlm, createHubAi, HubAiHooks, pricedImageUsage } from './ai.ts';
import { BudgetRefused, causeOf } from './errors.ts';
import { InteractionRecorder } from './interactions.ts';
import { HubLedger } from './ledger.ts';
import type { ImageCall, MadeImage } from './media.ts';
import { CallReceipts, LlmCallScope } from './scope.ts';
import { LedgerSpend } from './spend.ts';
import { ALICE, ALICE_INFO, OPEN_LIMITS, testSettings } from './testing.ts';

const RUN = RunId.parse('run_img');
const sizes = (cost: number) => [{ width: 1024, height: 1024, cost }];

/** A model priced per picture by quality, as aeye's OpenAI-style price list says it. */
const PAINTER: ModelInfo = {
  id: 'painter-1', provider: 'openai', name: 'Painter', tier: 'flagship', contextWindow: 0, capabilities: new Set(['image']),
  supportedParameters: new Set(['imageStream', 'imageMultiple', 'imageBackground', 'imageFormat']),
  pricing: { image: { output: [{ quality: 'low', sizes: sizes(0.01) }, { quality: 'medium', sizes: sizes(0.04) }, { quality: 'high', sizes: sizes(0.17) }] } },
};

/** A Replicate fill model, priced per picture under its own quality name. */
const FILL: ModelInfo = {
  id: 'black-forest-labs/flux-fill-pro', provider: 'replicate', name: 'Flux Fill', tier: 'flagship', contextWindow: 0, capabilities: new Set(['image', 'vision']),
  pricing: { image: { output: [{ quality: 'standard', sizes: sizes(0.05) }] } },
};

const PNG = new Uint8Array([137, 80, 78, 71, 1]);
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

/** What a fake image provider was sent, and how it answers: one picture per call, priced by the quality it made. */
class FakeImages implements Provider<Record<string, never>> {
  readonly config: Record<string, never> = {};
  readonly made: ImageGenerationRequest[] = [];
  readonly edited: ImageEditRequest[] = [];
  /** Why it can't keep zero data retention, if it can't. */
  refusal: string | undefined;
  /** Whether it reports its usage (a provider that doesn't leaves the hub to price the estimate). */
  reports = true;

  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  checkHealth(): Promise<boolean> { return Promise.resolve(true); }

  zdrRefusal = (): string | undefined => this.refusal;

  generateImage = (request: ImageGenerationRequest): Promise<ImageGenerationResponse> => {
    this.made.push(request);
    return Promise.resolve(this.#answer(request));
  };

  editImage = (request: ImageEditRequest): Promise<ImageGenerationResponse> => {
    this.edited.push(request);
    return Promise.resolve(this.#answer(request));
  };

  /** Two drafts, then the picture with its usage. */
  editImageStream = async function* (this: FakeImages, request: ImageEditRequest): AsyncGenerator<ImageGenerationChunk> {
    this.edited.push(request);
    for (let i = 0; i < (request.streamCount ?? 0); i++) yield await Promise.resolve({ image: { b64_json: b64(new Uint8Array([i])) }, done: false, progress: i / 3 });
    const answer = this.#answer(request);
    const [image] = answer.images;
    yield { ...(image === undefined ? {} : { image }), done: true, progress: 1, ...(answer.usage === undefined ? {} : { usage: answer.usage }) };
  };

  #answer(request: ImageGenerationRequest | ImageEditRequest): ImageGenerationResponse {
    const quality = request.quality ?? 'medium';
    return {
      images: [{ b64_json: b64(PNG) }], model: 'painter-1',
      ...(this.reports ? { usage: { image: { output: [{ quality, size: { width: 1024, height: 1024 }, count: 1 }] } } } : {}),
    };
  }
}

/** The hub AI over the fake providers, with real hooks, ledger and records, and a run whose turn may spend `turnCost`. */
async function rig(options: { turnCost?: number; zdr?: boolean; models?: ModelInfo[] } = {}) {
  const store = await testStore();
  const { log } = memoryLog();
  let n = 0;
  const base = { store, bus: new RecordingBus(), clock: () => 1_000, random: () => `${++n}`, settings: testSettings(), log };
  const limits = { ...OPEN_LIMITS, turn: { cost: options.turnCost ?? 1, time: 60_000 } };
  const turn = await store.table('turns').insert({
    id: TurnId.parse('trn_img'), actor: ALICE, user: ALICE_INFO, time: { now: 0, timeZone: 'UTC', local: '' }, status: 'running', limits, cost: 0, errors: 'feed-back', createdAt: 0,
  });
  const run: Run = {
    id: RUN, fn: 'images/edit', fnVersion: 'v1', kind: 'hub/fn', system: SystemName.parse('images'), root: RUN, turn: turn.id, key: 'k', actor: ALICE, caller: ALICE, args: {},
    status: 'running', allowed: { cancel: true, pause: false, background: false }, cost: 0, totalCost: 0, priority: 'interactive', background: false, attempt: 1, errors: [],
    stateChanges: [], createdAt: 0,
  };
  await store.table('runs').insert(run);
  const hooks = new HubAiHooks({
    ...base, ledger: new HubLedger(base, new LedgerSpend(store)), recorder: new InteractionRecorder(base), calls: new StoreModelCallLog({ store, clock: base.clock, log, random: base.random }),
    costs: { addCost: () => Promise.resolve(), addTokens: () => Promise.resolve() }, modelLimit: limiter({ limit: 10, window: 60_000 }),
  });
  const openai = new FakeImages('openai');
  const replicate = new FakeImages('replicate');
  const google = new FakeImages('google');
  const engine = new AeyeLlm(createHubAi({ providers: { openai, replicate, google }, hooks, log, models: options.models ?? [PAINTER, FILL], ...(options.zdr === true ? { zdr: true } : {}) }));
  const scope = new LlmCallScope({ run: RUN, turn: turn.id, system: run.system, fn: run.fn, actor: ALICE, iteration: 0, priority: 'interactive', limits, queuedAt: 500 });
  const inRun = () => ({ call: scope, receipts: new CallReceipts() });
  return { store, engine, openai, replicate, google, inRun };
}

const picture: MadeImage = { bytes: new Uint8Array([1, 1, 1]), mime: 'image/png' };
const mask: MadeImage = { bytes: new Uint8Array([2, 2]), mime: 'image/png' };
const reference: MadeImage = { bytes: new Uint8Array([3]), mime: 'image/jpeg' };
const edit = (fields: Partial<ImageCall> = {}): ImageCall => ({ prompt: 'make the sky orange', metadata: { model: 'painter-1' }, image: picture, mask, references: [reference], ...fields });

const bytesOf = async (file: unknown): Promise<number[]> => (file instanceof Blob ? [...new Uint8Array(await file.arrayBuffer())] : []);

describe('image calls through the hub AI', () => {
  it('send an edit’s picture, mask and references to ai.image.edit, and record its units, cost and ledger line', async () => {
    const { engine, openai, store, inRun } = await rig();
    const ctx = inRun();
    const made = await engine.image(edit({ quality: 'high', fidelity: 'high', background: 'opaque', format: 'webp', seed: 3 }), ctx);
    expect(made).toEqual([{ bytes: PNG, mime: 'image/webp' }]);
    const sent = openai.edited[0];
    expect(sent).toMatchObject({ prompt: 'make the sky orange', quality: 'high', inputFidelity: 'high', background: 'opaque', outputFormat: 'webp', seed: 3, model: 'painter-1' });
    expect(await bytesOf(sent?.image)).toEqual([1, 1, 1]);
    expect(await bytesOf(sent?.mask)).toEqual([2, 2]);
    expect(await Promise.all((sent?.references ?? []).map(bytesOf))).toEqual([[3]]);
    expect(openai.made).toHaveLength(0);
    const call = (await store.table('modelCalls').find({ limit: 5 })).items[0];
    expect(call).toMatchObject({ modality: 'image', provider: 'openai', model: 'painter-1', run: RUN, status: 'done', cost: 0.17, units: { modality: 'image', images: 1, quality: 'high', inputs: 2 } });
    expect(call?.sent).toBeGreaterThanOrEqual(6);
    // the ledger line: the run's person, the call, the settled cost
    expect((await store.table('ledger').find({ limit: 5 })).items).toMatchObject([{ run: RUN, actor: ALICE, cost: 0.17, modelCall: call?.id, model: 'painter-1' }]);
    expect(ctx.receipts.last).toMatchObject({ model: 'painter-1', provider: 'openai', cost: 0.17 });
  });

  it('make a picture from words alone with ai.image.generate', async () => {
    const { engine, openai, inRun } = await rig();
    await engine.image({ prompt: 'a lighthouse', metadata: { model: 'painter-1' }, quality: 'low', size: '1024x1024', count: 1 }, inRun());
    expect(openai.made).toMatchObject([{ prompt: 'a lighthouse', quality: 'low', size: '1024x1024', n: 1 }]);
    expect(openai.edited).toHaveLength(0);
  });

  it.each([['low', 0.01], ['medium', 0.04], ['high', 0.17]] as const)('estimate one %s picture at what it then settles to ($%s), holding the estimate first', async (quality, price) => {
    const { engine, store, inRun } = await rig();
    const call: ImageCall = { prompt: 'a fox', metadata: { model: 'painter-1' }, quality };
    expect(await engine.estimateImage(call, {})).toEqual({ cost: price, model: 'painter-1', provider: 'openai' });
    // the estimate holds, records and sends nothing
    expect([await store.table('modelCalls').count(), await store.table('reservations').count()]).toEqual([0, 0]);
    await engine.image(call, inRun());
    expect((await store.table('reservations').find({ limit: 1 })).items[0]?.estimate).toBeCloseTo(price * 1.25);
    expect((await store.table('modelCalls').find({ limit: 1 })).items[0]?.cost).toBeCloseTo(price);
  });

  it('refuse a picture the turn’s budget can’t pay for before anything is sent', async () => {
    const { engine, openai, inRun } = await rig({ turnCost: 0.1 });
    const refused = await engine.image(edit({ quality: 'high' }), inRun()).then(() => undefined, (error: unknown) => error);
    expect(causeOf(refused, BudgetRefused)).toBeDefined();
    expect(openai.edited).toHaveLength(0);
    // a cheaper one fits
    await engine.image(edit({ quality: 'low' }), inRun());
    expect(openai.edited).toHaveLength(1);
  });

  it('price a model that names its pictures’ quality its own way (Replicate’s standard) by that price, before and after', async () => {
    const { engine, replicate, store, inRun } = await rig();
    replicate.reports = false;
    const call = edit({ metadata: { model: 'black-forest-labs/flux-fill-pro' }, quality: 'medium', size: '1024x1536' });
    expect((await engine.estimateImage(call, {})).cost).toBe(0.05);
    await engine.image(call, inRun());
    expect((await store.table('modelCalls').find({ limit: 1 })).items[0]).toMatchObject({ provider: 'replicate', cost: 0.05 });
  });

  it('refuse a provider that can’t keep zero data retention while the hub requires it, before anything is sent', async () => {
    const { engine, openai, inRun } = await rig({ zdr: true });
    openai.refusal = 'this account keeps what it is sent';
    await expect(engine.estimateImage(edit(), {})).rejects.toThrow(/this account keeps what it is sent/);
    await expect(engine.image(edit(), inRun())).rejects.toThrow(/this account keeps what it is sent/);
    expect(openai.edited).toHaveLength(0);
  });

  it('hand drafts to onDraft as they come and give back only the finished picture', async () => {
    const { engine, store, inRun } = await rig();
    const drafts: Array<[number[], number]> = [];
    const made = await engine.image(edit({ drafts: 2, onDraft: (draft, index) => { drafts.push([[...draft.bytes], index]); } }), inRun());
    expect(drafts).toEqual([[[0], 0], [[1], 1]]);
    expect(made).toEqual([{ bytes: PNG, mime: 'image/png' }]);
    expect((await store.table('modelCalls').find({ limit: 1 })).items[0]).toMatchObject({ units: { images: 1 }, cost: 0.04 });
  });
});

describe('image prices from aeye’s own model data', () => {
  const known = (provider: string, id: string): ModelInfo => {
    const found = knownModels.find((model) => model.provider === provider && model.id === id);
    if (found === undefined) throw new Error(`aeye's model data has no ${provider}/${id}`);
    return found;
  };

  it('prices Replicate’s Flux Fill per picture at each quality asked for, before and after', async () => {
    const fill = known('replicate', 'black-forest-labs/flux-fill-pro');
    const price = fill.pricing.image?.output?.[0]?.sizes[0]?.cost ?? 0;
    expect(price).toBeGreaterThan(0);
    for (const quality of ['low', 'medium', 'high'] as const) {
      const { engine, replicate, store, inRun } = await rig({ models: [fill] });
      replicate.reports = false;
      const call = edit({ metadata: { model: fill.id }, quality });
      expect((await engine.estimateImage(call, {})).cost).toBeCloseTo(price);
      await engine.image(call, inRun());
      expect((await store.table('modelCalls').find({ limit: 1 })).items[0]?.cost).toBeCloseTo(price);
    }
  });

  it('prices Google’s default image model by its image tokens: more for a better picture, settled from the tokens it reports', async () => {
    const banana = known('google', 'gemini-nano-banana-2.1');
    const perMillion = banana.pricing.image?.tokens ?? 0;
    const estimates: number[] = [];
    for (const quality of ['low', 'medium', 'high'] as const) {
      const { engine } = await rig({ models: [banana] });
      estimates.push((await engine.estimateImage({ prompt: 'a fox', metadata: { model: banana.id }, quality }, {})).cost);
    }
    expect(estimates[0]).toBeLessThan(estimates[1] ?? 0);
    expect(estimates[1]).toBeLessThan(estimates[2] ?? 0);
    const { engine, google, store, inRun } = await rig({ models: [banana] });
    google.reports = false;
    google.generateImage = (request) => {
      google.made.push(request);
      return Promise.resolve({ images: [{ b64_json: b64(PNG) }], model: banana.id, usage: { image: { tokens: 1_290 } } });
    };
    await engine.image({ prompt: 'a fox', metadata: { model: banana.id } }, inRun());
    expect((await store.table('modelCalls').find({ limit: 1 })).items[0]?.cost).toBeCloseTo(1_290 * perMillion / 1_000_000);
  });
});

describe('pricing pictures the way their model prices them', () => {
  const usage = (quality: string, width: number, height: number) => ({ image: { output: [{ quality, size: { width, height }, count: 2 }] } });

  it('keeps a priced picture, and a model priced by tokens, as they were', () => {
    const priced = usage('high', 1024, 1024);
    expect(pricedImageUsage(PAINTER, priced)).toBe(priced);
    expect(pricedImageUsage({ pricing: { image: { tokens: 30 } } }, priced)).toBe(priced);
  });

  it('counts an unpriced quality at the model’s first priced one, and an unpriced size at the nearest', () => {
    expect(pricedImageUsage(FILL, usage('medium', 1024, 1536))).toEqual(usage('standard', 1024, 1024));
    expect(pricedImageUsage(PAINTER, usage('high', 1024, 1536))).toEqual(usage('high', 1024, 1024));
  });
});
