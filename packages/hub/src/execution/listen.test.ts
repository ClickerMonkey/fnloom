/**
 * Live dictation through the hub AI (`AeyeLlm.listen`, aeye's `transcribe.live`): a model that hears live gets the PCM
 * as it comes over OpenAI's Realtime API (a fake socket here) and its text streams back, as one model call whose
 * usage has the seconds heard; the model views say how each transcription model streams; zero data retention holds.
 */
import { OpenAIProvider, type RealtimeConnect, type RealtimeSocket } from '@aeye/openai';
import type { BaseResponse, Usage } from '@aeye/core';
import { describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { AeyeLlm, createHubAi, type HubAiHooks } from './ai.ts';
import type { HeardPart } from './media.ts';

/** A transcription session that hears each append as a word, and finishes the turn on commit. */
function fakeRealtime(): { connect: RealtimeConnect; sent: string[] } {
  const sent: string[] = [];
  const connect: RealtimeConnect = () => {
    const socket: RealtimeSocket = {
      onopen: null, onmessage: null, onerror: null, onclose: null,
      send: (data) => {
        const parsed: unknown = JSON.parse(data);
        const type = typeof parsed === 'object' && parsed !== null && 'type' in parsed ? String(parsed.type) : '';
        const event = { type };
        sent.push(type);
        const emit = (out: object) => setTimeout(() => socket.onmessage?.({ data: JSON.stringify(out) }), 0);
        if (event.type === 'input_audio_buffer.append') emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: ' word' });
        if (event.type === 'input_audio_buffer.commit') {
          emit({ type: 'input_audio_buffer.committed', item_id: 'a' });
          emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'word word', usage: { type: 'duration', seconds: 1 } });
        }
      },
      close: () => undefined,
    };
    setTimeout(() => socket.onopen?.({}), 0);
    return socket;
  };
  return { connect, sent };
}

/** Hooks that keep what each call ended with. */
function recordingHooks() {
  const ended: Array<{ response: BaseResponse; complete: boolean; usage: Usage }> = [];
  const hooks: Pick<HubAiHooks, 'before' | 'after' | 'failed'> = {
    before: () => Promise.resolve(),
    after: (_ctx, response, complete, _aborted, usage) => { ended.push({ response, complete, usage }); return Promise.resolve(); },
    failed: () => Promise.resolve(),
  };
  return { hooks, ended };
}

function engine(connect: RealtimeConnect, hooks: Pick<HubAiHooks, 'before' | 'after' | 'failed'>, options: { zdr?: boolean; zdrAccount?: boolean } = {}): AeyeLlm {
  const { log } = memoryLog();
  const openai = new OpenAIProvider({ apiKey: 'sk-test', connectWebSocket: connect, ...(options.zdrAccount === true ? { privacy: { zdrAccount: true } } : {}) });
  return new AeyeLlm(createHubAi({ providers: { openai }, hooks, log, ...(options.zdr === undefined ? {} : { zdr: options.zdr }) }));
}

/** 0.3 s of 24 kHz PCM in three pieces. */
async function* pcm(): AsyncIterable<Uint8Array> {
  for (let i = 0; i < 3; i++) yield new Uint8Array(4800);
}

async function collect(parts: AsyncIterable<HeardPart>): Promise<HeardPart[]> {
  const out: HeardPart[] = [];
  for await (const part of parts) out.push(part);
  return out;
}

describe('live dictation on the hub AI', () => {
  it('streams the PCM to a live model as it comes and the text back, as one call with the seconds heard', async () => {
    const { connect, sent } = fakeRealtime();
    const { hooks, ended } = recordingHooks();
    const parts = await collect(engine(connect, hooks).listen({ audio: pcm(), sampleRate: 24000, metadata: { model: 'gpt-live-transcribe', provider: 'openai' }, language: 'en' }, { purpose: 'dictation' }));
    expect(parts).toEqual([{ delta: ' word' }, { delta: ' word' }, { delta: ' word' }, { text: 'word word' }]);
    expect(sent).toEqual(['session.update', 'input_audio_buffer.append', 'input_audio_buffer.append', 'input_audio_buffer.append', 'input_audio_buffer.commit']);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ complete: true, response: { text: 'word word' }, usage: { audio: { seconds: 1 } } });
  });

  it('says how each transcription model streams in the model views', () => {
    const { connect } = fakeRealtime();
    const views = engine(connect, recordingHooks().hooks).models();
    const of = (id: string) => views.find((m) => m.id === id && m.provider === 'openai')?.transcription;
    expect(of('gpt-live-transcribe')).toBe('live');
    expect(of('gpt-transcribe')).toBe('text');
    expect(views.find((m) => m.id === 'gpt-4o-mini')?.transcription).toBeUndefined();
  });

  it('refuses live dictation that needs zero data retention without the account arrangement, before anything is sent', async () => {
    const { connect, sent } = fakeRealtime();
    const llm = engine(connect, recordingHooks().hooks, { zdr: true });
    await expect(collect(llm.listen({ audio: pcm(), sampleRate: 24000, metadata: { model: 'gpt-live-transcribe', provider: 'openai' } }, { purpose: 'dictation' }))).rejects.toThrow(/zero data retention/i);
    expect(sent).toEqual([]);
    // with it, the call goes
    const allowed = fakeRealtime();
    const ok = engine(allowed.connect, recordingHooks().hooks, { zdr: true, zdrAccount: true });
    expect((await collect(ok.listen({ audio: pcm(), sampleRate: 24000, metadata: { model: 'gpt-live-transcribe', provider: 'openai' } }, { purpose: 'dictation' }))).at(-1)).toEqual({ text: 'word word' });
  });
});
