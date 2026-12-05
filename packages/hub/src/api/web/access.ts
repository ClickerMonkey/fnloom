/**
 * What the web API handlers share: who the signed-in person is as systems see them (`UserInfo`), and the checks that
 * a person may see a session, a run or a turn. A record a person may not see answers 404, the same as one that
 * doesn't exist, so ids can't be probed.
 */
import { reject, type AnySpec, type AnyEndpoint, type HandlerFor } from '@ayepi/core';
import { mintId, type ClientInfo, type RunId, type Session, type SessionId, type TurnId, type UserInfo, type UserView, type Run, type Turn } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import { timeInfo } from '../../execution/time.ts';
import { allRows } from '../../store/rows.ts';
import type { PersonTurn } from '../../tables/service.ts';
import { refuseViewer } from '../../chat/support.ts';

/** A handler for every endpoint of a slice: `.handlers(() => …)` annotated with this can't leave one out. */
export type FullHandlers<S extends AnySpec> = { readonly [K in keyof S['endpoints'] & string]: HandlerFor<S, S['endpoints'][K] & AnyEndpoint> };

/** Who is looking: a person's id and role, all the visibility checks need (a browser's user, or a run's person). */
export type Viewer = Pick<UserView, 'id' | 'role'>;

/** Used when neither the browser nor the profile gives a time zone or locale. */
const FALLBACK = { timeZone: 'UTC', locale: 'en' } as const;

/** A short description of the browser, kept with its sign-in session. */
export function deviceOf(req: Request): string {
  return (req.headers.get('user-agent') ?? 'unknown').slice(0, 200);
}

/** The person as runs and systems see them: their groups, and their time zone and locale (the browser's when given). */
export async function userInfo(hub: Pick<HubServices, 'store'>, user: UserView, client?: ClientInfo): Promise<UserInfo> {
  const memberships = await allRows(hub.store.table('memberships'), { where: { user: user.id } });
  const groups: UserInfo['groups'] = [];
  for (const membership of memberships) {
    const group = await hub.store.table('actors').get(membership.group);
    if (group?.kind === 'group' && !group.disabled) { groups.push({ id: group.id, name: group.name }); }
  }
  return {
    id: user.id, name: user.name, email: user.email, role: user.role, groups,
    timeZone: client?.timeZone ?? user.timeZone ?? FALLBACK.timeZone, locale: client?.locale ?? FALLBACK.locale,
  };
}

/**
 * A turn for a person's own call from the web (an export): opened running with the person's limits, finished done or
 * failed when the call ends.
 */
export async function openPersonTurn(hub: Pick<HubServices, 'store' | 'execution' | 'clock'>, user: UserView): Promise<PersonTurn> {
  const info = await userInfo(hub, user);
  const now = hub.clock();
  const id = mintId('turn');
  const limits = await hub.execution.limits.resolve({ user: info, turn: id });
  await hub.store.table('turns').insert({ id, actor: user.id, user: info, time: timeInfo(now, info.timeZone), status: 'running', limits, cost: 0, errors: { max: 1 }, createdAt: now });
  return {
    id, priority: limits.priority,
    finish: async (ok) => { await hub.store.table('turns').update(id, { status: ok ? 'done' : 'failed', endedAt: hub.clock() }); },
  };
}

/** A session the person may see, or 404. */
export async function visibleSession(hub: Pick<HubServices, 'chat'>, session: SessionId, user: Viewer): Promise<Session> {
  const found = await hub.chat.sessions.get(session, user.id);
  if (found === undefined) { throw reject(404, 'SESSION_NOT_FOUND', 'no such session'); }
  return found;
}

/** Whether the person may see what happened in a session (or, outside a session, what they started). */
export async function mayView(hub: Pick<HubServices, 'chat'>, user: Viewer, where: { session?: SessionId | undefined; actor: string }): Promise<boolean> {
  if (user.role === 'admin') { return true; }
  if (where.session !== undefined) { return (await hub.chat.sessions.get(where.session, user.id)) !== undefined; }
  return where.actor === user.id;
}

/** A run the person may see, or 404. */
export async function visibleRun(hub: Pick<HubServices, 'chat' | 'execution'>, run: RunId, user: Viewer): Promise<Run> {
  const found = await hub.execution.runs.get(run);
  if (found === undefined || !(await mayView(hub, user, found))) { throw reject(404, 'RUN_NOT_FOUND', 'no such run'); }
  return found;
}

/**
 * Refuse a person a chat is shared with only to read (a viewer, 403): what they ask would act in it (answer an
 * approval or a question, move a run to the background). A subagent's run acts in the chat the subagent came from.
 */
export async function refuseChatViewer(hub: Pick<HubServices, 'store'>, session: SessionId | undefined, user: Viewer): Promise<void> {
  if (session === undefined) { return; }
  const row = await hub.store.table('sessions').get(session);
  const from = row?.subagent?.chat;
  const chat = from === undefined ? row : await hub.store.table('sessions').get(from);
  if (chat !== undefined) { refuseViewer(chat, user.id); }
}

/** A turn the person may see, or 404. */
export async function visibleTurn(hub: Pick<HubServices, 'chat' | 'store'>, turn: TurnId, user: Viewer): Promise<Turn> {
  const found = await hub.store.table('turns').get(turn);
  if (found === undefined || !(await mayView(hub, user, found))) { throw reject(404, 'TURN_NOT_FOUND', 'no such turn'); }
  return found;
}

