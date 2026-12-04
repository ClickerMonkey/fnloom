/**
 * The one place every picture on its way to a provider has its location and camera metadata taken out (decision
 * `privacy`): the hub AI's hooks run this on each call's request before anything is sent, whatever put the picture
 * there (a chat message's image part, `hub/resource_send`, the describe role's look at a picture, a decision's images,
 * a picture embedded for search). Image edits have theirs cleaned as the model gateway reads them
 * (`models/gateway.ts`). Pictures given as bytes or as a `data:` URL are cleaned; one given by a web address is the
 * provider's to fetch and passes as it is. The originals the hub keeps are never changed: the request gets cleaned
 * copies.
 */
import type { EmbeddingInput } from '@aeye/ai';
import type { BaseRequest, Message, MessageContent, Resource } from '@aeye/core';
import { stripImageMetadata } from '../models/image-privacy.ts';

const DATA_URL = /^data:([^;,]*)((?:;[^;,]*)*);base64,/i;

/** A picture's bytes with its metadata taken out, or the same value when nothing was taken out (or it can't be read here). */
export async function strippedPicture(resource: Resource): Promise<Resource> {
  if (typeof resource === 'string') {
    const head = DATA_URL.exec(resource);
    if (head === null) return resource;
    const { bytes, stripped } = stripImageMetadata(new Uint8Array(Buffer.from(resource.slice(head[0].length), 'base64')));
    return stripped ? `${head[0]}${Buffer.from(bytes).toString('base64')}` : resource;
  }
  if (resource instanceof Uint8Array) {
    const { bytes, stripped } = stripImageMetadata(resource);
    return stripped ? bytes : resource;
  }
  if (resource instanceof ArrayBuffer) {
    const { bytes, stripped } = stripImageMetadata(new Uint8Array(resource));
    return stripped ? bytes : resource;
  }
  if (resource instanceof DataView) {
    const { bytes, stripped } = stripImageMetadata(new Uint8Array(resource.buffer, resource.byteOffset, resource.byteLength));
    return stripped ? bytes : resource;
  }
  if (resource instanceof Blob) {
    const { bytes, stripped } = stripImageMetadata(new Uint8Array(await resource.arrayBuffer()));
    if (!stripped) return resource;
    return resource instanceof File ? new File([new Uint8Array(bytes)], resource.name, { type: resource.type }) : new Blob([new Uint8Array(bytes)], { type: resource.type });
  }
  return resource;
}

/** Whether a message part is a picture: an image part, or a file part whose type is an image. */
function isPicture(part: MessageContent): boolean {
  if (part.type === 'image') return true;
  if (part.type !== 'file') return false;
  const format = part.format ?? '';
  const data = typeof part.content === 'string' ? DATA_URL.exec(part.content)?.[1] ?? '' : '';
  return format.startsWith('image/') || data.startsWith('image/');
}

/** A message with its pictures cleaned: the same object when none changed. */
async function strippedMessage(message: Message): Promise<Message> {
  if (typeof message.content === 'string') return message;
  const parts = message.content;
  const content = await Promise.all(parts.map(async (part) => {
    if (!isPicture(part)) return part;
    const cleaned = await strippedPicture(part.content);
    return cleaned === part.content ? part : { ...part, content: cleaned };
  }));
  return content.some((part, index) => part !== parts[index]) ? { ...message, content } : message;
}

/** Messages with their pictures cleaned: the same list when none changed, else a new one (the conversation keeps its own). */
async function strippedMessages(messages: readonly Message[]): Promise<readonly Message[]> {
  const cleaned = await Promise.all(messages.map(strippedMessage));
  return cleaned.some((message, index) => message !== messages[index]) ? cleaned : messages;
}

/** Pictures cleaned: the same list when none changed, else a new one. */
async function strippedPictures(pictures: readonly Resource[]): Promise<readonly Resource[]> {
  const cleaned = await Promise.all(pictures.map(strippedPicture));
  return cleaned.some((picture, index) => picture !== pictures[index]) ? cleaned : pictures;
}

/** An embedding's inputs with their pictures cleaned: the same list when none changed. */
async function strippedInputs(inputs: readonly EmbeddingInput[]): Promise<readonly EmbeddingInput[]> {
  const cleaned = await Promise.all(inputs.map(async (input) => {
    if (typeof input === 'string') return input;
    const image = await strippedPicture(input.image);
    return image === input.image ? input : { ...input, image };
  }));
  return cleaned.some((input, index) => input !== inputs[index]) ? cleaned : inputs;
}

// aeye's request fields, told apart by shape (a request carries one of them per modality)
function isMessages(value: unknown): value is readonly Message[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'object' && item !== null && 'role' in item);
}
function isPictures(value: unknown): value is readonly Resource[] {
  return Array.isArray(value);
}
function isInputs(value: unknown): value is readonly EmbeddingInput[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' || (typeof item === 'object' && item !== null && 'image' in item));
}

/**
 * Clean every picture a request is about to send: chat and decision messages, a decision's `images`, an embedding's
 * picture inputs. A field with a picture taken out gets a new list; the caller's own lists are never changed.
 */
export async function stripRequestPictures(request: BaseRequest): Promise<void> {
  if ('messages' in request && isMessages(request.messages)) {
    const messages = await strippedMessages(request.messages);
    if (messages !== request.messages) Object.assign(request, { messages: [...messages] });
  }
  if ('input' in request && isMessages(request.input)) {
    const input = await strippedMessages(request.input);
    if (input !== request.input) Object.assign(request, { input: [...input] });
  }
  if ('images' in request && isPictures(request.images)) {
    const images = await strippedPictures(request.images);
    if (images !== request.images) Object.assign(request, { images: [...images] });
  }
  if ('inputs' in request && isInputs(request.inputs)) {
    const inputs = await strippedInputs(request.inputs);
    if (inputs !== request.inputs) Object.assign(request, { inputs: [...inputs] });
  }
}
