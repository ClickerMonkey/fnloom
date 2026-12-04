import type { DecisionRequest, EmbeddingRequest } from '@aeye/ai';
import type { Message, Request } from '@aeye/core';
import { describe, expect, it } from 'vitest';
import { strippedPicture, stripRequestPictures } from './picture-privacy.ts';

const text = (value: string): number[] => [...new TextEncoder().encode(value)];

/** A JPEG whose Exif (upright, so it goes whole) says where it was taken. */
function photo(): Uint8Array {
  const exif = [...text('Exif\0\0MM'), 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, ...text('GPSPLACE')];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, 0xff, 0xda, 0, 4, 1, 2, 0xff, 0xd9]);
}
const dataUrl = (bytes: Uint8Array): string => `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
const holdsPlace = (value: unknown): boolean => {
  if (typeof value === 'string') return Buffer.from(value.slice(value.indexOf(',') + 1), 'base64').includes('GPSPLACE');
  if (value instanceof Uint8Array) return Buffer.from(value).includes('GPSPLACE');
  return true;
};

describe('pictures on their way to a provider', () => {
  it('lose their location in a chat message’s image and picture-file parts, and the conversation keeps its own', async () => {
    const message: Message = {
      role: 'user', content: [
        { type: 'text', content: 'what is this?' },
        { type: 'image', content: dataUrl(photo()), format: 'image/jpeg' },
        { type: 'file', content: dataUrl(photo()), format: 'image/jpeg', name: 'a.jpg' },
        { type: 'image', content: 'https://example.com/a.jpg' },
      ],
    };
    const conversation = [message];
    const request: Request = { messages: conversation };
    await stripRequestPictures(request);
    const sent = request.messages[0]?.content;
    if (typeof sent === 'string' || sent === undefined) throw new Error('no parts');
    expect([holdsPlace(sent[1]?.content), holdsPlace(sent[2]?.content)]).toEqual([false, false]);
    expect(sent[3]?.content).toBe('https://example.com/a.jpg');
    expect(sent[0]).toBe(typeof message.content === 'string' ? undefined : message.content[0]);
    // the caller's messages are untouched
    expect(request.messages).not.toBe(conversation);
    expect(typeof message.content === 'string' ? true : holdsPlace(message.content[1]?.content)).toBe(true);
  });

  it('lose their location in a decision’s images and conversation, and in an embedding’s picture inputs', async () => {
    const decision: DecisionRequest = { input: [{ role: 'user', content: [{ type: 'image', content: photo() }] }], questions: {}, images: [photo()] };
    await stripRequestPictures(decision);
    expect(holdsPlace(decision.images?.[0])).toBe(false);
    const asked = decision.input;
    expect(typeof asked === 'string' || typeof asked[0]?.content === 'string' ? true : holdsPlace(asked[0]?.content[0]?.content)).toBe(false);
    const embed: EmbeddingRequest = { inputs: ['words', { image: dataUrl(photo()), mimeType: 'image/jpeg' }] };
    await stripRequestPictures(embed);
    const input = embed.inputs?.[1];
    expect(typeof input === 'string' || input === undefined ? true : holdsPlace(input.image)).toBe(false);
    expect(embed.inputs?.[0]).toBe('words');
  });

  it('cleans a picture given as a file, keeping its name and type, and leaves a request with none as it was', async () => {
    const file = new File([new Uint8Array(photo())], 'a.jpg', { type: 'image/jpeg' });
    const cleaned = await strippedPicture(file);
    expect(cleaned).toBeInstanceOf(File);
    if (!(cleaned instanceof File)) throw new Error('not a file');
    expect([cleaned.name, cleaned.type, Buffer.from(await cleaned.arrayBuffer()).includes('GPSPLACE')]).toEqual(['a.jpg', 'image/jpeg', false]);
    const plain: Request = { messages: [{ role: 'user', content: 'hi' }] };
    const before = plain.messages;
    await stripRequestPictures(plain);
    expect(plain.messages).toBe(before);
  });
});
