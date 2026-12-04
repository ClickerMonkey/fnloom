/**
 * The plan fns: `hub/ctx_plan` makes a plan (its run's result is the plan),
 * `hub/ctx_plan_get` reads one as it is now, `hub/ctx_answer` answers its questions and `hub/ctx_plan_expand` plans
 * deeper or re-plans; the last two change the plan run's saved result. Each runs `ContextPlans` as the run's person,
 * the same operation the Context page's endpoints run. Planning reports its progress on its run's card.
 */
import { ContextAnswerArgs, ContextPlanArgs, ContextPlanExpandArgs, ContextPlanGetArgs } from '@fnloom/core';
import { hub } from '@fnloom/sdk';
import type { HubFnCtx, HubFns } from '../execution/executors.ts';
import { fnError, RunRefused } from '../execution/errors.ts';
import { PlanNotReady, type ContextPlans } from '../questions/plans.ts';
import { PlanFailed } from '../questions/planner.ts';

/** The error code of a plan refused because a model it needs isn't set. */
export const PLAN_NOT_READY = 'plan-not-ready';

/** Refuse with the reason when planning can't run (a model missing, the model gave nothing). */
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PlanNotReady) throw new RunRefused(fnError('caller', error.message, PLAN_NOT_READY));
    if (error instanceof PlanFailed) throw new RunRefused(fnError('caller', error.message, 'plan-failed'));
    throw error;
  }
}

/** The run a plan fn works in, as `ContextPlans` takes it. */
function runCtx(ctx: HubFnCtx) {
  return { run: ctx.request.run.id, signal: ctx.signal, progress: (report: Parameters<HubFnCtx['progress']>[0]) => { ctx.progress(report); } };
}

/** Register the plan fns. */
export function registerPlanFns(fns: HubFns, plans: () => ContextPlans): void {
  fns.register(hub.fns.ctx_plan, (args, ctx) => refusing(() => plans().plan(ContextPlanArgs.parse(args), { actor: ctx.request.run.user.id }, runCtx(ctx))));
  fns.register(hub.fns.ctx_plan_get, (args, ctx) => plans().get(ContextPlanGetArgs.parse(args), { actor: ctx.request.run.user.id }));
  fns.register(hub.fns.ctx_answer, (args, ctx) => plans().answer(ContextAnswerArgs.parse(args), { actor: ctx.request.run.user.id }));
  fns.register(hub.fns.ctx_plan_expand, (args, ctx) => refusing(() => plans().expand(ContextPlanExpandArgs.parse(args), { actor: ctx.request.run.user.id }, runCtx(ctx))));
}
