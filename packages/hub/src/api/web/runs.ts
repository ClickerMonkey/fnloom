/**
 * The runs slice: a turn's fn tree, the run and LLM call inspectors, moving a run to the background, undoing a turn,
 * what waits on the person in a session (so a reload shows it again), approvals, answers to handlers a run asked a person, renderer actions and form submissions, and the session state
 * a renderer draws from. Every record is checked against what the person may see first (404 otherwise), and an
 * approval or handler call that is already settled answers 409 before its module is asked.
 */
import { reject } from '@ayepi/core';
import { plugin } from '@ayepi/plugin';
import { runsSlice, compact, RunSummary, type LlmInteraction, type Run, type RunId, type SessionId, type TreeNode, type Turn, type TurnId } from '@fnloom/core';
import type { HubStore } from '../../store/index.ts';
import { subagentTurns } from '../../chat/subagents.ts';
import type { HubServices } from '../../boot/index.ts';
import { personOperations } from '../person-ops.ts';
import { visibleRun, visibleSession, visibleTurn, type FullHandlers } from './access.ts';
import { allRows } from '../../store/rows.ts';
import type { authPlugin } from './auth.ts';
import type { HubReads } from '../reads.ts';


/** A turn's fn tree from its runs and LLM calls: children under their parent, each in the order it started. */
export function buildTree(turn: Pick<Turn, 'root'>, runs: readonly Run[], calls: readonly LlmInteraction[]): TreeNode | undefined {
  const children = new Map<RunId | undefined, Run[]>();
  for (const run of runs) {
    const siblings = children.get(run.parent) ?? [];
    siblings.push(run);
    children.set(run.parent, siblings);
  }
  const node = (run: Run): TreeNode => ({
    run: RunSummary.parse(run),
    llmCalls: calls.filter((call) => call.run === run.id).map(({ id, model, cost, status }) => ({ id, model, cost, status })),
    children: (children.get(run.id) ?? []).map(node),
  });
  const root = runs.find((run) => run.id === turn.root) ?? children.get(undefined)?.[0];
  return root === undefined ? undefined : node(root);
}

/**
 * A turn's runs and LLM calls for its tree, with its subagents' (`hub/subagent`): a subagent answers in a turn of its
 * own, but its agent run is a child of the `hub/subagent` run, so its runs hang under that run in this turn's tree.
 * The tree shows each call's model, cost and status, so the calls' requests and responses (whole prompts and answers)
 * are left in the database.
 */
export async function treeRuns(store: HubStore, turn: TurnId): Promise<{ runs: Run[]; calls: LlmInteraction[] }> {
  const turns = [turn, ...await subagentTurns(store, turn)];
  const [runs, calls] = await Promise.all([
    allRows(store.table('runs'), { where: { turn: { in: turns } }, order: [['createdAt', 'asc']] }),
    allRows(store.table('llmInteractions'), { where: { turn: { in: turns } }, order: [['queuedAt', 'asc']], unread: TREE_UNREAD }),
  ]);
  return { runs, calls };
}

/** What a turn's tree never shows of its LLM calls: their requests and responses. */
const TREE_UNREAD: Partial<LlmInteraction> = { request: { messages: [] }, response: undefined };

/** The runs plugin. */
export function runsPlugin(hub: HubServices, auth: ReturnType<typeof authPlugin>, reads: HubReads) {
  const person = personOperations(hub);
  const { chat, execution, store } = hub;
  return plugin({ name: 'web.runs', spec: runsSlice, requires: [auth] })
    .handlers((): FullHandlers<typeof runsSlice> => ({
      background: ({ data, user }) => person.run_background(data, user),
      undoTurn: ({ data, user }) => person.turn_undo(data, user),
      continueTurn: async ({ data, user }) => {
        await visibleTurn(hub, data.turn, user);
        return chat.turns.continueTurn(data.turn, user.id);
      },
      tree: ({ data, user }) => reads.run_tree(data, user),
      run: ({ data, user }) => reads.run_get(data, user),
      llmCall: ({ data, user }) => reads.llm_call(data, user),
      waiting: async ({ data, user }) => {
        await visibleSession(hub, data.session, user);
        const [approvals, calls] = await Promise.all([
          allRows(store.table('approvals'), { where: { status: 'pending' }, order: [['createdAt', 'asc']] }),
          allRows(store.table('handlerCalls'), { where: { status: 'pending' } }),
        ]);
        const runs = await Promise.all([...new Set([...approvals.map((a) => a.run), ...calls.map((c) => c.run)])].map((id) => store.table('runs').get(id)));
        // a subagent's runs ask in the chat it was started from (`Session.subagent.chat`)
        const chats = new Map<SessionId, SessionId | undefined>();
        const chatOf = async (session: SessionId): Promise<SessionId | undefined> => {
          if (!chats.has(session)) { chats.set(session, (await store.table('sessions').get(session))?.subagent?.chat); }
          return chats.get(session);
        };
        const here = new Set<RunId>();
        for (const run of runs) {
          if (run?.session === undefined) { continue; }
          if (run.session === data.session || await chatOf(run.session) === data.session) { here.add(run.id); }
        }
        return {
          approvals: approvals.filter((a) => here.has(a.run)),
          handlers: calls.filter((c) => here.has(c.run) && 'user' in c.answerer && c.answerer.user === user.id),
        };
      },
      approve: async ({ data: { approval, ...answer }, user }) => {
        const pending = await store.table('approvals').get(approval);
        if (pending === undefined) { throw reject(404, 'APPROVAL_NOT_FOUND', 'no such approval'); }
        await visibleRun(hub, pending.run, user);
        if (pending.status !== 'pending') { throw reject(409, 'APPROVAL_SETTLED', `this approval is already ${pending.status}`); }
        const answered = await execution.policies.answer(approval, { ...compact(answer), by: user.id });
        hub.log.info('approval.answered', { approval, approve: answer.approve, remember: answer.remember, user: user.id });
        return answered;
      },
      answer: async ({ data, user }) => {
        const call = await store.table('handlerCalls').get(data.call);
        // Only the person a call asked may see it; to anyone else it doesn't exist.
        if (call === undefined || !('user' in call.answerer) || call.answerer.user !== user.id) {
          throw reject(404, 'HANDLER_CALL_NOT_FOUND', 'no such handler call');
        }
        if (call.status !== 'pending') { throw reject(409, 'HANDLER_CALL_SETTLED', 'this has already been answered'); }
        await execution.handlers.answer(data.call, data.value, user.id);
      },
      act: async ({ data, user }) => {
        await visibleSession(hub, data.session, user);
        return { delivery: await chat.deliveries.act({ ...compact(data), actor: user.id }) };
      },
      submit: async ({ data, user }) => {
        await visibleRun(hub, data.run, user);
        return { delivery: await chat.deliveries.submit({ ...data, actor: user.id }) };
      },
      state: async ({ data, user }) => {
        await visibleRun(hub, data.run, user);
        return chat.state.forRun(data.run);
      },
    }));
}
