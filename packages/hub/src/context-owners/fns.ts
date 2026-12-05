/**
 * The context fns (`HUB_CONTEXT_ENDPOINTS`, `sdk/src/hub.ts`): groups, edits, moves, owners, history, proposals, the
 * sweep, export and import, and context Review. Each runs the operation its web endpoint runs, as the run's person and
 * with the run, so a model's write outside its person's own groups becomes a proposal (`rights.ts`). A run that
 * changes context records how it is undone (`ContextUndo`: the run), so undoing the turn puts each item back.
 */
import { HUB_CONTEXT_ENDPOINTS, hub, toolArgsOf, ContextUndo, type HubContextFnName } from '@fnloom/sdk';
import { RunId, type UndoOutcome } from '@fnloom/core';
import type { z } from 'zod';
import type { HubFnCtx, HubFns } from '../execution/executors.ts';
import type { ResourceServices, Asking } from '../resources/index.ts';

/** The context fns whose runs can be undone (declared with `ContextUndo`). */
const UNDOABLE: ReadonlySet<HubContextFnName> = new Set(['memory_update', 'ctx_edit', 'ctx_move', 'ctx_owner_set', 'ctx_revert', 'ctx_decide', 'ctx_import', 'ctx_status', 'ctx_merge']);

/** The longest a sweep run in a chat waits for its model calls, in all (ms). */
const SWEEP_WAIT = 15 * 60_000;

/** Who a context fn runs for: the run's person, in its session, with the run (a model's write). */
export function contextAsking(ctx: HubFnCtx): Asking {
  const run = ctx.request.run;
  return { actor: run.user.id, run: run.id, admin: run.user.role === 'admin', ...(run.session === undefined ? {} : { session: run.session }) };
}

/** Undo a run of a context fn: each item it changed goes back, items it made are hidden, its proposals lapse. */
export async function undoContextRun(resources: ResourceServices, payload: { readonly run: string }, by: Asking['actor']): Promise<UndoOutcome> {
  const run = RunId.parse(payload.run);
  const changed = await resources.owners.history.ofRun(run);
  const done = await resources.owners.undoRun(run, by);
  if (changed.length === 0) return done.proposals === 0 ? { status: 'gone' } : { status: 'undone', summary: `${String(done.proposals)} proposals withdrawn` };
  return { status: 'undone', summary: `${String(done.items)} context items put back${done.proposals === 0 ? '' : `, ${String(done.proposals)} proposals withdrawn`}` };
}

/** Register the context fns. Services are looked up when a run arrives. */
export function registerContextFns(fns: HubFns, resources: () => ResourceServices): void {
  const { fns: refs } = hub;
  type Impl = (args: unknown, ctx: HubFnCtx) => Promise<unknown>;
  const read = <E extends { readonly cfg: { readonly body: z.ZodType } }>(endpoint: E): ((args: unknown) => z.output<E['cfg']['body']>) => toolArgsOf<E['cfg']['body']>(endpoint.cfg.body).read;
  /** A write that can be undone: it records its run as how. */
  const undoable = (impl: Impl): Impl => async (args, ctx) => {
    const out = await impl(args, ctx);
    ctx.undoWith({ run: ctx.request.run.id });
    return out;
  };
  const E = HUB_CONTEXT_ENDPOINTS;
  const impls: { readonly [N in HubContextFnName]: Impl } = {
    memory_update: undoable(async (args, ctx) => resources().context.update(read(E.memory_update)(args), contextAsking(ctx))),
    ctx_edit: undoable(async (args, ctx) => resources().owners.edit(read(E.ctx_edit)(args), contextAsking(ctx))),
    ctx_groups: async (args, ctx) => { read(E.ctx_groups)(args); return resources().owners.tree(contextAsking(ctx)); },
    ctx_group_add: async (args, ctx) => resources().owners.addGroup(read(E.ctx_group_add)(args), contextAsking(ctx)),
    ctx_group_update: async (args, ctx) => resources().owners.updateGroup(read(E.ctx_group_update)(args), contextAsking(ctx)),
    ctx_group_remove: async (args, ctx) => resources().owners.removeGroup(read(E.ctx_group_remove)(args), contextAsking(ctx)),
    ctx_move: undoable(async (args, ctx) => resources().owners.move(read(E.ctx_move)(args), contextAsking(ctx))),
    ctx_owner_set: undoable(async (args, ctx) => resources().owners.setOwner(read(E.ctx_owner_set)(args), contextAsking(ctx))),
    ctx_history: async (args, ctx) => resources().owners.historyPage(read(E.ctx_history)(args), contextAsking(ctx)),
    ctx_revert: undoable(async (args, ctx) => resources().owners.revert(read(E.ctx_revert)(args), contextAsking(ctx))),
    ctx_proposals: async (args, ctx) => resources().owners.proposals(read(E.ctx_proposals)(args), contextAsking(ctx)),
    ctx_decide: undoable(async (args, ctx) => resources().owners.decide(read(E.ctx_decide)(args), contextAsking(ctx))),
    ctx_sweep: async (args, ctx) => resources().sweep.sweep(read(E.ctx_sweep)(args), contextAsking(ctx), AbortSignal.any([ctx.signal, AbortSignal.timeout(SWEEP_WAIT)])),
    ctx_export: async (args, ctx) => resources().folders.export(read(E.ctx_export)(args), contextAsking(ctx)),
    ctx_import: undoable(async (args, ctx) => resources().folders.import(read(E.ctx_import)(args), contextAsking(ctx))),
    ctx_review: async (args, ctx) => resources().questions.review.review(read(E.ctx_review)(args), contextAsking(ctx)),
    ctx_status: undoable(async (args, ctx) => resources().questions.review.setStatus(read(E.ctx_status)(args), contextAsking(ctx))),
    ctx_merge: undoable(async (args, ctx) => resources().questions.review.merge(read(E.ctx_merge)(args), contextAsking(ctx))),
    ctx_not_duplicate: async (args, ctx) => resources().questions.review.notDuplicate(read(E.ctx_not_duplicate)(args), contextAsking(ctx)),
    ctx_trace: async (args, ctx) => {
      const who = contextAsking(ctx);
      return resources().insight.tracer.test(read(E.ctx_trace)(args), { actor: who.actor, admin: who.admin === true }, ctx.signal);
    },
  };
  for (const [name, impl] of Object.entries(impls)) {
    if (!isContextFn(name)) continue;
    const ref = refs[name];
    fns.register(ref, impl);
    if (UNDOABLE.has(name)) fns.registerUndo(ref, ContextUndo, (payload, undo) => undoContextRun(resources(), payload, undo.info.user.id));
  }
  // remember and forget are the resources module's fns; their runs are undone the same way
  fns.registerUndo(refs.remember, ContextUndo, (payload, undo) => undoContextRun(resources(), payload, undo.info.user.id));
  fns.registerUndo(refs.forget, ContextUndo, (payload, undo) => undoContextRun(resources(), payload, undo.info.user.id));
}

/** Whether a name is one of the context fns. */
function isContextFn(name: string): name is HubContextFnName {
  return Object.hasOwn(HUB_CONTEXT_ENDPOINTS, name);
}
