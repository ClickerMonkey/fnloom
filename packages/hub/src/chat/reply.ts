/** The reply rule: which agents answer a message. */
import type { ActorId, ChatMessage, Session } from '@fnloom/core';
import type { ReplyRule } from './index.ts';
import { agentActorId } from './support.ts';

/**
 * The session's agent answers every person's message, whether one person is in the chat or several (a chat shared
 * with others: each person's message is theirs to ask, and the agent answers it as theirs). A reply to an agent's
 * message is answered by that agent, and every agent answers a reply-all. A reply to another person's message is
 * between people: no agent answers it, unless it is a reply-all. Only user messages are answered.
 */
export class SessionReplyRule implements ReplyRule {
  answerers(input: { session: Session; message: ChatMessage; repliedTo?: ChatMessage }): readonly ActorId[] {
    const { session, message, repliedTo } = input;
    if (message.role !== 'user') { return []; }
    const agents = session.participants.filter((p) => p.role === 'agent').map((p) => p.actor);
    if (message.replyAll) { return agents; }
    const addressed = repliedTo === undefined ? undefined : agents.find((agent) => agent === repliedTo.author);
    if (addressed !== undefined) { return [addressed]; }
    if (repliedTo !== undefined && repliedTo.role === 'user' && repliedTo.author !== message.author) { return []; }
    const own = agentActorId(session.agent);
    return agents.includes(own) ? [own] : agents.slice(0, 1);
  }
}
