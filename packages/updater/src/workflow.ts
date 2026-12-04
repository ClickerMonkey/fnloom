/**
 * The default updater's workflow with a brief stop (the old hub stops, the new one starts on the same data). The
 * side-by-side handover comes later; this one never needs two hubs at once.
 *
 *   plan     the compatibility check; a `block` ends it before anything changes
 *   confirm  when the update changes data or the check warns: the person who installs it says go ahead (or not)
 *   stage    the hub downloads the runtime named in the verified manifest, checks its hashes, unpacks it
 *   backup   a copy of the database
 *   hold     the old hub takes no new work; what runs finishes (up to drainSoft, 1 hour)
 *   switch   the launcher stops the old hub and starts the new one; if it doesn't start and get ready, the launcher
 *            starts the old one again by itself
 *   finish   the new hub records the update done
 *
 * Anything that fails before the switch releases the holds, so the old hub carries on.
 */
import { CheckReport } from '@fnloom/core';
import { z } from 'zod';
import { UpdateStop, type UpdaterContext } from './context.ts';

/** Hooks a release adds to the default workflow (more points come with the side-by-side handover). */
export interface WorkflowHooks {
  readonly beforeBackup?: (u: UpdaterContext) => Promise<void>;
  readonly beforeMigrate?: (u: UpdaterContext) => Promise<void>;
  readonly afterSwitch?: (u: UpdaterContext) => Promise<void>;
}

/** How the default workflow polls. */
export interface WorkflowOptions {
  readonly hooks?: WorkflowHooks;
  /** How often to look at the drain (ms). */
  readonly every?: number;
}

/** What the workflow ended with. */
export interface WorkflowOutcome {
  readonly state: 'done' | 'failed' | 'cancelled';
  readonly outcome: string;
  readonly report?: CheckReport;
}

/** What staging, the drain and the switch answer (a dry run answers less). */
const Staged = z.object({ path: z.string().optional() }).catch({});
const Drain = z.object({ settled: z.boolean().optional(), left: z.number().optional() }).catch({});
const Started = z.object({ ok: z.boolean().optional(), reason: z.string().optional() }).catch({});

/** Run the default workflow. */
export async function defaultWorkflow(u: UpdaterContext, options: WorkflowOptions = {}): Promise<WorkflowOutcome> {
  const every = options.every ?? 2_000;
  const plan = u.plan;
  let switched = false;
  let held = false;
  let report: CheckReport | undefined;
  try {
    const checked = CheckReport.parse(await u.step('plan', async () => {
      const made = await u.check();
      await u.command('hub', 'progress.report', { step: 'plan', report: made });
      return made;
    }));
    report = checked;
    if (checked.verdict === 'block') {
      const blocking = checked.items.filter((item) => item.level === 'block').map((item) => item.title);
      throw new UpdateStop('failed', `It can't be installed yet: ${blocking.join('; ')}`);
    }

    if (plan.combined.destructive.length > 0 || checked.verdict === 'warn') {
      const answer = await u.step('confirm', async () => u.ask({
        id: 'go-ahead', to: 'installer',
        title: `Install fnloom ${plan.to} now?`,
        why: [
          ...plan.combined.destructive.map((change) => change.what),
          ...checked.items.filter((item) => item.level === 'warn').map((item) => item.title),
          'A copy of your data is made first. fnloom stops for a short while and starts again.',
        ].join(' '),
        type: { name: 'enum', generic: { V: { name: 'text' } }, options: { values: { 'Install now': 'install', 'Not now': 'cancel' } } },
        default: 'install',
      }));
      if (answer !== 'install') throw new UpdateStop('cancelled', 'Not installed: the person who started it chose not now.');
    }

    const staged = Staged.parse(await u.step('stage', () => u.command('hub', 'runtime.stage', { version: plan.to })));
    await options.hooks?.beforeBackup?.(u);
    await u.step('backup', () => u.command('hub', 'backup.make', {}));
    await options.hooks?.beforeMigrate?.(u);

    // the old hub takes no new work and finishes what it runs, up to drainSoft; past it, what is left goes the way a
    // restart takes it (runs come back on the new hub)
    held = true;
    await u.step('hold', async () => {
      await u.command('hub', 'intake.hold', { what: 'work', reason: `updating to ${plan.to}` });
      return u.command('hub', 'drain.start', { soft: plan.timeouts.drainSoft, hard: plan.timeouts.drainHard });
    });
    await u.step('drain', async () => {
      if (plan.dryRun) return { settled: true };
      const until = u.now() + plan.timeouts.drainSoft;
      for (;;) {
        const status = Drain.parse(await u.command('hub', 'drain.status', {}));
        if (status.settled === true || u.now() >= until) return { settled: status.settled === true, left: status.left ?? 0 };
        await u.sleep(every);
      }
    });

    const started = Started.parse(await u.step('switch', () => u.command('launcher', 'instance.start', {
      runtime: staged.path ?? '', version: plan.to, mode: 'active', replace: 'active', start: plan.timeouts.start, ready: plan.timeouts.ready,
    })));
    if (started.ok === false) throw new UpdateStop('failed', `The new version didn't start, so fnloom is back on ${plan.from}: ${started.reason ?? 'no reason given'}`);
    switched = true;
    await options.hooks?.afterSwitch?.(u);
    await u.step('current', () => u.command('launcher', 'runtime.current', { version: plan.to }));
    const outcome = plan.dryRun ? `A dry run: nothing was changed. It would update to ${plan.to} with a short stop.` : `Updated to ${plan.to}.`;
    await u.step('finish', () => u.command('hub', 'update.finish', { state: 'done', outcome }));
    return { state: 'done', outcome, report };
  } catch (error) {
    const state = error instanceof UpdateStop ? error.state : 'failed';
    const outcome = error instanceof Error ? error.message : String(error);
    // before the switch the old hub carries on: its holds go (they would lapse by themselves too)
    if (held && !switched) await u.command('hub', 'intake.resume', { what: 'work' }).catch(() => undefined);
    await u.command('hub', 'update.finish', { state, outcome }).catch(() => undefined);
    return { state, outcome, ...(report === undefined ? {} : { report }) };
  }
}
