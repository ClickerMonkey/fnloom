/**
 * A model link in memory for tests: `ctx.ai()` and `hubAi()` give the same `HarnessAi` type over it, so a system's
 * aeye prompts, tools and agents run in a unit test with scripted answers and no hub.
 */
import {
  ContentRef, mintId, type HubModelInfo, type ImageEstimate, type ImageForwardEvent, type ImageForwardRequest, type ImageMaskUse, type LlmForward, type LlmForwardChunk, type ModelForward,
  type ModelForwardResult,
} from '@fnloom/core';
import { contentHash, type ContentTransfer } from './content.ts';
import { hubAiOf, type HarnessAi, type ModelLink } from './llm.ts';
import { filledWire } from './llm-wire.ts';

/** What a fake answers one chat forward with: the text of the reply, or the chunks themselves. */
export type FakeReply = string | readonly LlmForwardChunk[];

/** How a `FakeModelLink` behaves. */
export interface FakeModelOptions {
  /** The models it lists (default none: calls go to `hub/auto`). */
  readonly models?: readonly HubModelInfo[];
  /** The reply to each chat forward (default the text `ok`). */
  readonly reply?: (forward: LlmForward) => FakeReply;
  /**
   * The answer to each non-chat call (default: embeddings of each text's length, images as `fakeImageRef`s; other
   * modalities refused). An image call that streams drafts (`modelImage`) is answered by it too.
   */
  readonly model?: (forward: ModelForward) => ModelForwardResult;
  /** How the default image answer says its mask reached the model when one was sent (default `real`; `none` without a mask). */
  readonly mask?: ImageMaskUse;
  /** The answer to each image estimate (default: $0.04 a picture on `fake/image`, its mask use as `mask` says). */
  readonly estimate?: (forward: ImageForwardRequest) => ImageEstimate;
}

/** A content ref standing for a picture a fake made (`n` tells them apart); its bytes are `[n]`, never stored. */
export function fakeImageRef(n: number): ContentRef {
  return ContentRef.parse({ hash: contentHash(new Uint8Array([n % 256])), size: 1, mime: 'image/png' });
}

/** How a fake says an image call's mask reached its model. */
function maskUse(forward: { mask?: unknown }, use: ImageMaskUse | undefined): ImageMaskUse {
  return forward.mask === undefined ? 'none' : use ?? 'real';
}

/** Items as an async stream, one at a time (a scripted hub's answer). */
export async function* streamOf<T>(items: readonly T[]): AsyncGenerator<T> {
  for (const item of items) { yield await Promise.resolve(item); }
}

/** The chunks of a plain text reply, with a free `done`. */
export function replyChunks(text: string): LlmForwardChunk[] {
  return [
    { type: 'chunk', chunk: { content: text } },
    { type: 'chunk', chunk: { finishReason: 'stop' } },
    { type: 'done', usage: { input: 1, output: 1 }, cost: 0, interaction: mintId('llmInteraction'), model: 'fake/model' },
  ];
}

/** Embeddings of each text's length, and pictures as fake refs (one per picture asked for). */
function defaultAnswer(forward: ModelForward, mask: ImageMaskUse | undefined): ModelForwardResult {
  if (forward.modality === 'image') {
    return { modality: 'image', images: Array.from({ length: forward.count ?? 1 }, (_, n) => fakeImageRef(n)), mask: maskUse(forward, mask), call: mintId('modelCall'), cost: 0.04 * (forward.count ?? 1), model: 'fake/image' };
  }
  if (forward.modality !== 'embed') { throw new Error(`The fake model link has no ${forward.modality} answer; give it one with \`model\`.`); }
  return { modality: 'embed', vectors: forward.texts.map((text) => [text.length]), call: mintId('modelCall'), cost: 0, model: 'fake/embed' };
}

/** A `ModelLink` answering from scripts, recording what it was sent. */
export class FakeModelLink implements ModelLink {
  /**
   * Every chat forward, in order, as the hub's provider would send it (its deferred values, the examples its prompt
   * shows, written through a lenient plan: `filledWire`).
   */
  readonly forwards: LlmForward[] = [];
  /** The same forwards as the system sent them, deferred values and all (`deferredProblems` checks them per model). */
  readonly sent: LlmForward[] = [];
  /** Every non-chat call, in order (image calls that streamed drafts too). */
  readonly calls: ModelForward[] = [];
  /** Every image estimate asked for, in order. */
  readonly estimates: ImageForwardRequest[] = [];
  readonly #options: FakeModelOptions;

  constructor(options: FakeModelOptions = {}) {
    this.#options = options;
  }

  llm(given: LlmForward): AsyncIterable<LlmForwardChunk> {
    this.sent.push(given);
    const forward = { ...given, request: filledWire(given.request) };
    this.forwards.push(forward);
    const reply = this.#options.reply?.(forward) ?? 'ok';
    return streamOf(typeof reply === 'string' ? replyChunks(reply) : reply);
  }

  model(forward: ModelForward): Promise<ModelForwardResult> {
    this.calls.push(forward);
    return Promise.resolve(this.#answer(forward));
  }

  /** Its drafts (as many as `drafts` asks, each a `fakeImageRef` from 100), then the answer. */
  async *image(forward: ImageForwardRequest): AsyncIterable<ImageForwardEvent> {
    this.calls.push(forward);
    for (let index = 0; index < (forward.drafts ?? 0); index++) { yield await Promise.resolve({ type: 'draft' as const, image: fakeImageRef(100 + index), index }); }
    yield { type: 'done', result: this.#answer(forward) };
  }

  estimate(forward: ImageForwardRequest): Promise<ImageEstimate> {
    this.estimates.push(forward);
    return Promise.resolve(this.#options.estimate?.(forward) ?? { cost: 0.04 * (forward.count ?? 1), model: 'fake/image', provider: 'fake', mask: maskUse(forward, this.#options.mask) });
  }

  #answer(forward: ModelForward): ModelForwardResult {
    return this.#options.model?.(forward) ?? defaultAnswer(forward, this.#options.mask);
  }

  models(): Promise<HubModelInfo[]> {
    return Promise.resolve([...(this.#options.models ?? [])]);
  }

  connected(): boolean {
    return true;
  }
}

/**
 * A `HarnessAi` (the type `ctx.ai()` returns) over a `FakeModelLink`: pass the link to read what was forwarded, or
 * options to make one. `content` moves images and audio when a test needs them.
 */
export function fakeHubAi(link: FakeModelLink | FakeModelOptions = {}, content?: ContentTransfer): Promise<HarnessAi> {
  const fake = link instanceof FakeModelLink ? link : new FakeModelLink(link);
  return hubAiOf({ hub: fake, ...(content === undefined ? {} : { content }) });
}
