/** The worker channel's frames: a message and its blobs, read back whole however the stream cuts them. */
import { describe, expect, it } from 'vitest';
import { encodeFrame, FrameReader, MAX_FRAME, type Frame } from './protocol.ts';
import { workerChannel } from './paths.ts';

describe('worker frames', () => {
  it('carry a message and its blobs, read back whole from chunks of any size', () => {
    const blobs = [new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint8Array(70_000).fill(7)];
    const bytes = Buffer.concat([...encodeFrame({ type: 'task', lease: 'l1' }, blobs), ...encodeFrame({ type: 'cancel', lease: 'l1' })]);
    for (const size of [1, 3, 64, 4_096, bytes.length]) {
      const frames: Frame[] = [];
      const reader = new FrameReader((frame) => { frames.push(frame); });
      for (let at = 0; at < bytes.length; at += size) reader.push(bytes.subarray(at, at + size));
      expect(frames.map((frame) => frame.message)).toEqual([{ type: 'task', lease: 'l1' }, { type: 'cancel', lease: 'l1' }]);
      expect(frames[0]?.blobs.map((blob) => [...blob.subarray(0, 3)])).toEqual([[1, 2, 3], [], [7, 7, 7]]);
      expect(frames[0]?.blobs[2]?.length).toBe(70_000);
    }
  });

  it('refuse a frame larger than a channel takes', () => {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(MAX_FRAME + 1, 0);
    expect(() => { new FrameReader(() => undefined).push(head); }).toThrow(/can't be read/);
  });

  it('are on a channel named by the data folder and port: a pipe on Windows, a socket elsewhere', () => {
    expect(workerChannel('/data', 4300, 'win32').startsWith(String.raw`\\.\pipe\fnloom-workers-`)).toBe(true);
    expect(workerChannel('/data', 4300, 'win32')).toMatch(/-[0-9a-f]{12}-4300$/);
    expect(workerChannel('/data', 4300, 'linux')).toMatch(/fnloom-workers-[0-9a-f]{12}-4300\.sock$/);
    expect(workerChannel('/data', 4300, 'win32')).not.toBe(workerChannel('/other', 4300, 'win32'));
  });
});
