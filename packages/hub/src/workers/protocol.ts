/**
 * The worker protocol on the local pool's channel (a named pipe on Windows, a Unix socket elsewhere): length-prefixed
 * frames, each a small JSON message and any number of byte blobs beside it, so bytes never pass through JSON.
 *
 *   [u32 frame length] [u32 JSON length] [JSON] [u32 blob count] ([u32 blob length] [blob])*
 *
 * The worker speaks first (`hello`, with the token the hub keeps in its data folder); the hub answers `welcome` or
 * `refused`. Then the hub sends `task` (a lease, the task's name and input, its input bytes as blobs) and `cancel`; the
 * worker sends `result` (output and blobs, each with its media type), `fail` and `status` (its memory and counts,
 * while it waits). Every message about a task names its lease: a result on a lease that is no longer current (the
 * task was cancelled, timed out or given to another worker) is refused.
 */
import type { Socket } from 'node:net';
import { z } from 'zod';

/** The protocol version a worker and the hub must share. */
export const WORKER_PROTOCOL = 1;

/** The largest frame either side accepts: the largest input or output a task moves. */
export const MAX_FRAME = 1024 * 1024 * 1024;

/** A task's output bytes, each with its media type. */
export interface Blob {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

const Json = z.json();

/** What a worker says. */
export const WorkerMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'), token: z.string(), id: z.string().min(1).max(64), protocol: z.number().int(), version: z.string(), pid: z.number().int(),
    tasks: z.array(z.string()), memoryMb: z.number(), done: z.number().int().min(0), failed: z.number().int().min(0),
  }),
  z.object({ type: z.literal('status'), memoryMb: z.number(), done: z.number().int().min(0), failed: z.number().int().min(0) }),
  z.object({ type: z.literal('result'), lease: z.string(), output: Json, mimes: z.array(z.string()) }),
  z.object({ type: z.literal('fail'), lease: z.string(), error: z.string(), retry: z.boolean(), kind: z.string().optional() }),
]);
export type WorkerMessage = z.infer<typeof WorkerMessage>;

/** What the hub says. */
export const HubMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('welcome') }),
  z.object({ type: z.literal('refused'), reason: z.string() }),
  z.object({ type: z.literal('task'), lease: z.string(), task: z.string(), input: Json }),
  z.object({ type: z.literal('cancel'), lease: z.string() }),
  /** A result the hub didn't take (its lease had moved on). */
  z.object({ type: z.literal('late'), lease: z.string() }),
]);
export type HubMessage = z.infer<typeof HubMessage>;

/** One frame: its message (unparsed JSON) and its blobs. */
export interface Frame {
  readonly message: unknown;
  readonly blobs: Uint8Array[];
}

/** Encode a frame. */
export function encodeFrame(message: unknown, blobs: readonly Uint8Array[] = []): Buffer[] {
  const json = Buffer.from(JSON.stringify(message), 'utf8');
  const lengths = Buffer.alloc(4 * blobs.length);
  blobs.forEach((blob, i) => { lengths.writeUInt32LE(blob.length, 4 * i); });
  const total = 4 + json.length + 4 + blobs.reduce((sum, blob) => sum + 4 + blob.length, 0);
  if (total > MAX_FRAME) throw new Error(`a frame of ${total} bytes is over the ${MAX_FRAME} a worker channel takes`);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(total, 0);
  head.writeUInt32LE(json.length, 4);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(blobs.length, 0);
  const parts: Buffer[] = [head.subarray(0, 8), json, count];
  blobs.forEach((blob, i) => { parts.push(lengths.subarray(4 * i, 4 * i + 4), Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength)); });
  return parts;
}

/** The largest piece a frame is written in: a big input goes out a piece at a time, letting the loop run between. */
const PIECE = 1024 * 1024;

/**
 * Write a frame to a socket, in pieces of at most `PIECE` bytes, waiting for the socket to drain between them, so
 * sending a 20 MB file never copies it all in one turn of the loop. Resolves once the socket took the last piece
 * (false when the socket is gone).
 */
export function writeFrame(socket: Socket, message: unknown, blobs: readonly Uint8Array[] = []): Promise<boolean> {
  // one frame at a time per socket: a frame written in pieces is never cut by another
  const before = writing.get(socket) ?? Promise.resolve(true);
  const next = before.then(() => writeNow(socket, message, blobs), () => writeNow(socket, message, blobs));
  writing.set(socket, next);
  return next;
}

/** Whether a socket has closed, read now. */
function gone(socket: Socket): boolean {
  return socket.destroyed;
}

/** The last frame each socket is writing. */
const writing = new WeakMap<Socket, Promise<boolean>>();

async function writeNow(socket: Socket, message: unknown, blobs: readonly Uint8Array[]): Promise<boolean> {
  if (socket.destroyed || !socket.writable) return false;
  const parts = encodeFrame(message, blobs).flatMap((part) => {
    if (part.length <= PIECE) return [part];
    const pieces: Buffer[] = [];
    for (let at = 0; at < part.length; at += PIECE) pieces.push(part.subarray(at, at + PIECE));
    return pieces;
  });
  for (const [i, part] of parts.entries()) {
    if (gone(socket)) return false;
    const last = i === parts.length - 1;
    const written = await new Promise<boolean>((resolve) => {
      const more = socket.write(part, last ? (error) => { resolve(error === undefined || error === null); } : undefined);
      if (last) return;
      if (more) { resolve(true); return; }
      const done = (): void => { socket.off('drain', done); socket.off('close', done); resolve(!socket.destroyed); };
      socket.once('drain', done);
      socket.once('close', done);
    });
    if (!written) return false;
  }
  return true;
}

/**
 * Reads frames from a stream of chunks: `push` each chunk, and each whole frame is handed to `onFrame`. A frame that
 * says it is larger than `MAX_FRAME`, or doesn't add up, throws (the caller closes the channel).
 */
export class FrameReader {
  readonly #onFrame: (frame: Frame) => void;
  #chunks: Buffer[] = [];
  #buffered = 0;
  /** The length of the frame being read (after its length field), once known. */
  #need: number | undefined;

  constructor(onFrame: (frame: Frame) => void) {
    this.#onFrame = onFrame;
  }

  push(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#buffered += chunk.length;
    for (;;) {
      if (this.#need === undefined) {
        if (this.#buffered < 4) return;
        const need = this.#take(4).readUInt32LE(0);
        if (need > MAX_FRAME || need < 8) throw new Error(`a frame of ${need} bytes can't be read`);
        this.#need = need;
      }
      if (this.#buffered < this.#need) return;
      const frame = this.#take(this.#need);
      this.#need = undefined;
      this.#onFrame(decodeBody(frame));
    }
  }

  /** Take `n` bytes off the front of what is buffered. */
  #take(n: number): Buffer {
    const whole = this.#chunks.length === 1 ? this.#chunks[0] ?? Buffer.alloc(0) : Buffer.concat(this.#chunks, this.#buffered);
    const out = whole.subarray(0, n);
    const rest = whole.subarray(n);
    this.#chunks = rest.length === 0 ? [] : [rest];
    this.#buffered = rest.length;
    return out;
  }
}

/** A frame's body (after its length): the JSON message and the blobs. */
function decodeBody(body: Buffer): Frame {
  const jsonLength = body.readUInt32LE(0);
  if (4 + jsonLength + 4 > body.length) throw new Error('a frame is shorter than its message says');
  const message: unknown = JSON.parse(body.toString('utf8', 4, 4 + jsonLength));
  let at = 4 + jsonLength;
  const count = body.readUInt32LE(at);
  at += 4;
  const blobs: Uint8Array[] = [];
  for (let i = 0; i < count; i += 1) {
    if (at + 4 > body.length) throw new Error('a frame is shorter than its blobs say');
    const length = body.readUInt32LE(at);
    at += 4;
    if (at + length > body.length) throw new Error('a frame is shorter than its blobs say');
    blobs.push(new Uint8Array(body.buffer, body.byteOffset + at, length));
    at += length;
  }
  if (at !== body.length) throw new Error('a frame is longer than its message and blobs');
  return { message, blobs };
}
