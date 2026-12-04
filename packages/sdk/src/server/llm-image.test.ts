import { mintId, RunId, type ContentRef } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { contentHash, type ContentTransfer } from './content.ts';
import { FakeModelLink, fakeImageRef } from './fake-models.ts';
import { HarnessProvider, HubLlm } from './llm.ts';

/** Content kept in memory by hash, as the hub would keep it. */
class MemoryContent implements ContentTransfer {
  readonly stored = new Map<string, Uint8Array>();

  upload(bytes: Uint8Array, mime: string): Promise<ContentRef> {
    const ref = { hash: contentHash(bytes), size: bytes.length, mime };
    this.stored.set(ref.hash, bytes);
    return Promise.resolve(ref);
  }

  download(ref: ContentRef): Promise<Uint8Array> {
    return Promise.resolve(this.stored.get(ref.hash) ?? new Uint8Array([1]));
  }
}

const run = RunId.parse('run_images');
const picture = fakeImageRef(1);
const mask = fakeImageRef(2);
const reference = fakeImageRef(3);

describe('image calls from a system (ctx.llm)', () => {
  it('sends an edit as one model call, with its picture, mask, references and settings, and hears how the mask was used', async () => {
    const link = new FakeModelLink({ mask: 'described' });
    const llm = new HubLlm({ hub: link, run });
    const made = await llm.image({ prompt: 'make the sky orange', image: picture, mask, references: [reference], fidelity: 'high', quality: 'high', background: 'opaque', format: 'webp', seed: 7, count: 2 });
    expect(made).toMatchObject({ images: [fakeImageRef(0), fakeImageRef(1)], mask: 'described', model: 'fake/image', cost: 0.08 });
    expect(link.calls).toEqual([{
      modality: 'image', prompt: 'make the sky orange', image: picture, mask, references: [reference], fidelity: 'high', quality: 'high', background: 'opaque', format: 'webp', seed: 7, count: 2, run,
    }]);
    // no mask sent: none used
    expect((await llm.image({ prompt: 'a lighthouse' })).mask).toBe('none');
  });

  it('streams drafts to onDraft, in order, when it asks for them, and answers with the finished pictures', async () => {
    const link = new FakeModelLink();
    const llm = new HubLlm({ hub: link, run });
    const drafts: Array<[ContentRef, number]> = [];
    const made = await llm.image({ prompt: 'a fox', drafts: 2 }, { onDraft: (draft, index) => { drafts.push([draft, index]); } });
    expect(drafts).toEqual([[fakeImageRef(100), 0], [fakeImageRef(101), 1]]);
    expect(made.images).toEqual([fakeImageRef(0)]);
    expect(link.calls).toEqual([{ modality: 'image', prompt: 'a fox', drafts: 2, run }]);
  });

  it('makes a plain call when drafts are asked for with no one to hear them, or heard with none asked for', async () => {
    const link = new FakeModelLink();
    const llm = new HubLlm({ hub: link });
    const heard: number[] = [];
    await llm.image({ prompt: 'a fox', drafts: 2 });
    await llm.image({ prompt: 'a fox' }, { onDraft: (_draft, index) => { heard.push(index); } });
    expect(heard).toEqual([]);
    expect(link.calls).toHaveLength(2);
  });

  it('estimates an image call without making one', async () => {
    const link = new FakeModelLink({ estimate: (forward) => ({ cost: forward.quality === 'high' ? 0.17 : 0.04, model: 'gpt-image-2', provider: 'openai', mask: forward.mask === undefined ? 'none' : 'real' }) });
    const llm = new HubLlm({ hub: link, run });
    expect(await llm.estimateImage({ prompt: 'a fox', quality: 'high', image: picture, mask })).toEqual({ cost: 0.17, model: 'gpt-image-2', provider: 'openai', mask: 'real' });
    expect(link.estimates).toEqual([{ modality: 'image', prompt: 'a fox', quality: 'high', image: picture, mask, run }]);
    expect(link.calls).toEqual([]);
    // the default estimate: $0.04 a picture
    expect(await new HubLlm({ hub: new FakeModelLink() }).estimateImage({ prompt: 'x', count: 3 })).toMatchObject({ cost: 0.12, mask: 'none' });
  });

  it('refuses a stream that ends without its result', async () => {
    const link = new FakeModelLink();
    link.image = async function* () { yield await Promise.resolve({ type: 'draft' as const, image: picture, index: 0 }); };
    await expect(new HubLlm({ hub: link }).image({ prompt: 'x', drafts: 1 }, { onDraft: () => undefined })).rejects.toThrow(/without its result/);
  });
});

describe('aeye image edits through the hub (ctx.ai())', () => {
  it('uploads the picture, mask and references and forwards them as an edit', async () => {
    const content = new MemoryContent();
    const link = new FakeModelLink({ model: (forward) => ({ modality: 'image', images: [picture], call: mintId('modelCall'), cost: 0.05, model: forward.modality }) });
    const provider = new HarnessProvider({ hub: link, content, run });
    const made = await provider.editImage({
      prompt: 'add a hat', image: new Uint8Array([1, 2, 3]), mask: new Uint8Array([4]), references: [new Uint8Array([5])], inputFidelity: 'low', quality: 'xhigh', outputFormat: 'png', n: 1,
    }, { metadata: { harness: { model: { model: 'openai/gpt-image-2' } } } });
    expect(made).toMatchObject({ usage: { cost: 0.05 }, images: [{ b64_json: Buffer.from([1]).toString('base64') }] });
    const sent = link.calls[0];
    if (sent?.modality !== 'image') throw new Error('not an image call');
    expect(sent).toMatchObject({ prompt: 'add a hat', fidelity: 'low', quality: 'high', format: 'png', count: 1, model: { model: 'openai/gpt-image-2' }, run });
    expect(sent.image === undefined ? undefined : content.stored.get(sent.image.hash)).toEqual(new Uint8Array([1, 2, 3]));
    expect(sent.mask === undefined ? undefined : content.stored.get(sent.mask.hash)).toEqual(new Uint8Array([4]));
    expect(sent.references?.map((ref) => content.stored.get(ref.hash))).toEqual([new Uint8Array([5])]);
  });
});
