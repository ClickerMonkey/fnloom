/**
 * Running an updater as its own process (`updater-<version>.mjs`). The launcher starts it with Node's permission model
 * (it may read only its own file and its update folder, write only that folder, and start nothing) and an IPC channel,
 * which is its only way out: it sends each control command to the launcher, which checks nothing for it but passes the
 * command with the token to the hub or answers it itself; the endpoint checks the token.
 *
 * The launcher sends `{ type: 'fnloom.updater.start', token, dir, resume }`; the updater answers each command with
 * `{ type: 'fnloom.control', id, to, command, args, key, dryRun, token }` and gets `{ type: 'fnloom.control.result', id,
 * ok, result | error }`; it ends with `{ type: 'fnloom.updater.done', state, outcome }` and exits.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { UpdaterContext, type ControlChannel, type Journal } from './context.ts';
import type { UpdaterDefinition } from './index.ts';

/** A journal line, the launcher's start message, and a command's answer. */
const JournalLine = z.object({ step: z.string(), state: z.enum(['started', 'done']), result: z.unknown().optional() });
const StartMessage = z.object({ type: z.literal('fnloom.updater.start'), token: z.string(), dir: z.string() });
const ResultMessage = z.object({ type: z.literal('fnloom.control.result'), id: z.string(), ok: z.boolean(), result: z.unknown().optional(), error: z.object({ code: z.string(), message: z.string() }).optional() });

/** The journal in the update's folder (`journal.jsonl`). */
export function fileJournal(dir: string): Journal {
  const file = join(dir, 'journal.jsonl');
  return {
    read: async () => {
      const text = await readFile(file, 'utf8').catch(() => '');
      const steps = new Map<string, { state: 'started' | 'done'; result?: unknown }>();
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        try {
          const entry = JournalLine.safeParse(JSON.parse(line));
          if (entry.success) steps.set(entry.data.step, entry.data);
        } catch { /* a torn last line from a crash */ }
      }
      return steps;
    },
    write: async (entry) => { await mkdir(dir, { recursive: true }); await appendFile(file, `${JSON.stringify(entry)}\n`); },
  };
}

/** The process side the runner needs. */
export interface UpdaterProcess {
  send?: ((message: unknown) => boolean) | undefined;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  exit(code: number): never;
}

/** A control channel over the IPC channel to the launcher. */
export function ipcChannel(proc: UpdaterProcess, token: string): ControlChannel {
  let next = 0;
  const waiting = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  proc.on('message', (message) => {
    const parsed = ResultMessage.safeParse(message);
    if (!parsed.success) return;
    const m = parsed.data;
    const call = waiting.get(m.id);
    if (call === undefined) return;
    waiting.delete(m.id);
    if (m.ok) call.resolve(m.result ?? null);
    else call.reject(Object.assign(new Error(m.error?.message ?? 'the command failed'), { code: m.error?.code }));
  });
  return {
    call: (to, command, args, options) => new Promise((resolve, reject) => {
      next += 1;
      const id = `c${String(next)}`;
      waiting.set(id, { resolve, reject });
      proc.send?.({ type: 'fnloom.control', id, to, command, args, token, ...(options.key === undefined ? {} : { key: options.key }), dryRun: options.dryRun === true });
    }),
  };
}

/** Wait for the start message, run the updater, report and exit. */
export function runUpdaterProcess(definition: UpdaterDefinition, proc: UpdaterProcess = process): void {
  if (proc.send === undefined) { console.error('this updater runs under fnloom start'); proc.exit(2); }
  let started = false;
  proc.on('message', (message) => {
    const parsed = StartMessage.safeParse(message);
    if (started || !parsed.success) return;
    const m = parsed.data;
    started = true;
    const channel = ipcChannel(proc, m.token);
    const u = new UpdaterContext({ channel, journal: fileJournal(m.dir) });
    // the heartbeat keeps the holds alive; without it they lapse and the old hub carries on
    const beat = setInterval(() => { channel.call('hub', 'update.heartbeat', {}, {}).catch(() => undefined); }, 10_000);
    void (async () => {
      try {
        await u.load();
        const outcome = await definition.run(u);
        proc.send?.({ type: 'fnloom.updater.done', state: outcome.state, outcome: outcome.outcome });
        clearInterval(beat);
        setTimeout(() => proc.exit(0), 50);
      } catch (error) {
        clearInterval(beat);
        proc.send?.({ type: 'fnloom.updater.done', state: 'failed', outcome: error instanceof Error ? error.message : String(error) });
        setTimeout(() => proc.exit(1), 50);
      }
    })();
  });
}
