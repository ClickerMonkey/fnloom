import { IDS, type ChatMessage, type Participant, type Session } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { SessionReplyRule } from './reply.ts';
import { agentActorId } from './support.ts';
import { actorId } from './testing.ts';

const ada = actorId('act_ada');
const bo = actorId('act_bo');
const chat = agentActorId('hub/chat');
const coach = agentActorId('crm/coach');

function session(people: readonly Participant['actor'][], agents = [chat, coach]): Session {
  return {
    id: IDS.session.parse('ses_1'), title: 't', owner: ada, agent: 'hub/chat', systems: 'all', tools: [], context: [], status: 'idle', transcript: [], createdAt: 0, updatedAt: 0,
    archived: false,
    participants: [
      ...people.map((actor, i): Participant => ({ actor, role: i === 0 ? 'owner' : 'member', notify: 'all', joinedAt: 0 })),
      ...agents.map((actor): Participant => ({ actor, role: 'agent', notify: 'none', joinedAt: 0 })),
    ],
  };
}

function message(input: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: IDS.message.parse('msg_new'), session: IDS.session.parse('ses_1'), turn: IDS.turn.parse('trn_1'), author: ada, role: 'user', parts: [], runs: [], status: 'done',
    replyAll: false, answerers: [], createdAt: 0, ...input,
  };
}

const rule = new SessionReplyRule();

describe('the reply rule', () => {
  it('with one person, the session agent answers every message', () => {
    expect(rule.answerers({ session: session([ada]), message: message() })).toEqual([chat]);
  });

  it('with one person, a reply to another agent is answered by that agent', () => {
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: coach, role: 'assistant' });
    expect(rule.answerers({ session: session([ada]), message: message({ replyTo: repliedTo.id }), repliedTo })).toEqual([coach]);
  });

  it('with one person, a reply to a person still wakes the session agent', () => {
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: ada });
    expect(rule.answerers({ session: session([ada]), message: message(), repliedTo })).toEqual([chat]);
  });

  it('with more people (a shared chat), the session agent answers each person0027s message', () => {
    expect(rule.answerers({ session: session([ada, bo]), message: message() })).toEqual([chat]);
    expect(rule.answerers({ session: session([ada, bo]), message: message({ author: bo }) })).toEqual([chat]);
  });

  it('with more people, a reply to one0027s own message still wakes the session agent', () => {
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: ada });
    expect(rule.answerers({ session: session([ada, bo]), message: message(), repliedTo })).toEqual([chat]);
  });

  it('with more people, an agent answers a reply to its own message', () => {
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: coach, role: 'assistant' });
    expect(rule.answerers({ session: session([ada, bo]), message: message(), repliedTo })).toEqual([coach]);
  });

  it('with more people, a reply to another person wakes nobody (unless reply-all)', () => {
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: bo });
    expect(rule.answerers({ session: session([ada, bo]), message: message(), repliedTo })).toEqual([]);
    expect(rule.answerers({ session: session([ada, bo]), message: message({ replyAll: true }), repliedTo })).toEqual([chat, coach]);
  });

  it('wakes every agent on reply-all', () => {
    expect(rule.answerers({ session: session([ada, bo]), message: message({ replyAll: true }) })).toEqual([chat, coach]);
    expect(rule.answerers({ session: session([ada]), message: message({ replyAll: true }) })).toEqual([chat, coach]);
  });

  it('answers a reply to an agent that left the session with the session agent', () => {
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: coach, role: 'assistant' });
    expect(rule.answerers({ session: session([ada, bo], [chat]), message: message(), repliedTo })).toEqual([chat]);
  });

  it('answers only user messages', () => {
    expect(rule.answerers({ session: session([ada]), message: message({ role: 'assistant', author: chat }) })).toEqual([]);
    expect(rule.answerers({ session: session([ada]), message: message({ role: 'note' }) })).toEqual([]);
  });

  it('falls back to the first agent when the session agent is not a participant', () => {
    expect(rule.answerers({ session: session([ada], [coach]), message: message() })).toEqual([coach]);
    expect(rule.answerers({ session: session([ada], []), message: message() })).toEqual([]);
  });
});

describe('the reply rule with "Only answer when someone addresses it"', () => {
  const quiet = (people: readonly Participant['actor'][]): Session => ({ ...session(people), addressedOnly: true });
  const text = (words: string): ChatMessage['parts'] => [{ type: 'text', text: words }];

  it('wakes no agent for a message that doesn\'t address it, with one person or several', () => {
    expect(rule.answerers({ session: quiet([ada]), message: message({ parts: text('note to self') }) })).toEqual([]);
    expect(rule.answerers({ session: quiet([ada, bo]), message: message({ parts: text('Lunch, Bo?') }) })).toEqual([]);
  });

  it('answers a message that names it with @ (its name or @agent, any case), a reply to it, or reply-all', () => {
    expect(rule.answerers({ session: quiet([ada, bo]), message: message({ parts: text('@chat what is 2+2?') }) })).toEqual([chat]);
    expect(rule.answerers({ session: quiet([ada, bo]), message: message({ parts: text('ok @Agent, go') }) })).toEqual([chat]);
    expect(rule.answerers({ session: quiet([ada, bo]), message: message({ parts: text('mail me at bo@chat.example') }) })).toEqual([]);
    expect(rule.answerers({ session: quiet([ada, bo]), message: message({ parts: text('@chatty') }) })).toEqual([]);
    const repliedTo = message({ id: IDS.message.parse('msg_old'), author: coach, role: 'assistant' });
    expect(rule.answerers({ session: quiet([ada, bo]), message: message(), repliedTo })).toEqual([coach]);
    expect(rule.answerers({ session: quiet([ada, bo]), message: message({ replyAll: true }) })).toEqual([chat, coach]);
  });
});
