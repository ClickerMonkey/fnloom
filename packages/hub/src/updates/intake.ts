/**
 * Asking a hub process to stop taking work, to take it again, or (a standby hub) to become the active one: the parent
 * that started it (the launcher, an update) sends `{ type: 'fnloom.intake', action: 'hold' | 'resume' | 'activate' }`
 * over the process's IPC channel, and the hub answers `{ type: 'fnloom.intake', held }`. A holding hub claims no
 * scheduled job firings and leases no runs or model calls; other hubs on the same data take them. What it is running
 * carries on.
 *
 * The listener is attached before the hub starts (`listenForIntake`), so a hold sent while the hub starts isn't lost:
 * it is kept and applied when the hub binds its intake (`StartOptions.onIntake`), before any work starts.
 */
import type { Logger } from '@ayepi/log';
import { z } from 'zod';
import type { Intake } from '../execution/ports.ts';

/** A request over IPC. */
export const IntakeMessage = z.object({ type: z.literal('fnloom.intake'), action: z.enum(['hold', 'resume', 'activate']) });
export type IntakeMessage = z.infer<typeof IntakeMessage>;

/** The process side the listener needs (Node's `process`). */
export interface IpcProcess {
  readonly send?: ((message: unknown) => boolean) | undefined;
  on(event: 'message', listener: (message: unknown) => void): unknown;
}

/** The parent's requests, kept until the hub's intake is bound, then applied as they come. */
export interface IntakeListener {
  /** Bind the hub's intake: requests received so far are applied in order, now. */
  bind(intake: Intake): void;
}

/** Listen for the parent's requests (nothing without an IPC channel); bind the hub's intake once it exists. */
export function listenForIntake(proc: IpcProcess, log: Pick<Logger, 'info' | 'warn'>): IntakeListener {
  const send = proc.send;
  let bound: Intake | undefined;
  const waiting: Array<IntakeMessage['action']> = [];
  const apply = async (intake: Intake, action: IntakeMessage['action']): Promise<void> => {
    if (action === 'hold') intake.hold();
    else if (action === 'resume') intake.resume();
    else await intake.activate();
    log.info('hub.intake', { action, by: 'parent' });
    send?.call(proc, { type: 'fnloom.intake', held: intake.held() });
  };
  const run = (intake: Intake, action: IntakeMessage['action']): void => {
    apply(intake, action).catch((error: unknown) => { log.warn('hub.intake.failed', { action }, error); });
  };
  if (send !== undefined) {
    proc.on('message', (message) => {
      const parsed = IntakeMessage.safeParse(message);
      if (!parsed.success) return;
      if (bound === undefined) waiting.push(parsed.data.action);
      else run(bound, parsed.data.action);
    });
  }
  return {
    bind(intake) {
      bound = intake;
      // a hold that came while the hub started applies before its work does (hold and resume take effect at once)
      for (const action of waiting.splice(0)) run(intake, action);
    },
  };
}
