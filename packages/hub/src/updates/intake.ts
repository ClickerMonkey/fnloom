/**
 * Asking a hub process to stop taking work, and to take it again: the parent that started it (the launcher, an
 * update) sends `{ type: 'fnloom.intake', action: 'hold' | 'resume' }` over the process's IPC channel, and the hub
 * answers `{ type: 'fnloom.intake', held }`. A holding hub claims no scheduled job firings and leases no runs or model
 * calls; other hubs on the same data take them. What it is running carries on.
 */
import type { Logger } from '@ayepi/log';
import { z } from 'zod';
import type { Intake } from '../execution/ports.ts';

/** A request over IPC. */
export const IntakeMessage = z.object({ type: z.literal('fnloom.intake'), action: z.enum(['hold', 'resume']) });
export type IntakeMessage = z.infer<typeof IntakeMessage>;

/** The process side the listener needs (Node's `process`). */
export interface IpcProcess {
  readonly send?: ((message: unknown) => boolean) | undefined;
  on(event: 'message', listener: (message: unknown) => void): unknown;
}

/** Hold or resume when the parent asks; nothing without an IPC channel. */
export function listenForIntake(proc: IpcProcess, intake: Intake, log: Pick<Logger, 'info'>): void {
  const send = proc.send;
  if (send === undefined) return;
  proc.on('message', (message) => {
    const parsed = IntakeMessage.safeParse(message);
    if (!parsed.success) return;
    if (parsed.data.action === 'hold') intake.hold();
    else intake.resume();
    log.info('hub.intake', { action: parsed.data.action, by: 'parent' });
    send.call(proc, { type: 'fnloom.intake', held: intake.held() });
  });
}
