/**
 * What the collector asks the operating system, behind an interface so tests use a fake OS (`FakeMachineOs` in
 * `collector.test.ts`) and `NodeMachineOs` is the real one: Node's `os` module, files, `statfs`, one-off commands,
 * long-running commands read a line at a time (typeperf, nvidia-smi), and a persistent PowerShell asked again and
 * again (so a sample costs little on Windows).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promises as fsp, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';

/** One core's CPU times since boot (ms), as `os.cpus()` gives them. */
export interface CoreTimes {
  readonly user: number;
  readonly nice: number;
  readonly sys: number;
  readonly idle: number;
  readonly irq: number;
}

/** A long-running command: stop it with `stop`; `onExit` is called once when it ends. */
export interface Running {
  stop(): void;
}

/** A process the collector keeps asking: each `ask` writes a line and gives the lines printed up to `end`. */
export interface Asker {
  ask(line: string, end: string, timeout: number): Promise<string[]>;
  stop(): void;
}

/** What the collector asks the OS. */
export interface MachineOs {
  readonly platform: NodeJS.Platform;
  hostname(): string;
  cpuModel(): string;
  /** Each core's times. */
  cpus(): CoreTimes[];
  memory(): { total: number; free: number };
  /** Seconds since the machine started. */
  uptime(): number;
  /** A file's text, or undefined when it can't be read. */
  readText(path: string): string | undefined;
  /** A folder's names, or none when it can't be read. */
  list(path: string): string[];
  /** A drive's size and free space (bytes), or undefined when it isn't there. */
  space(path: string): Promise<{ total: number; free: number } | undefined>;
  /** Run a command once and give what it printed, or '' when it failed or timed out. */
  run(file: string, args: readonly string[], timeout: number): Promise<string>;
  /** Start a long-running command and hand each line it prints to `onLine`; undefined when it can't start. */
  stream(file: string, args: readonly string[], onLine: (line: string) => void, onExit: () => void): Running | undefined;
  /** Start PowerShell running `script`, which answers each line it reads (Windows). */
  powershell(script: string): Asker | undefined;
}

/** The real OS, through Node. */
export class NodeMachineOs implements MachineOs {
  readonly platform = process.platform;

  hostname(): string { return os.hostname(); }
  cpuModel(): string { return os.cpus()[0]?.model.trim() ?? ''; }
  cpus(): CoreTimes[] { return os.cpus().map((cpu) => cpu.times); }
  memory(): { total: number; free: number } { return { total: os.totalmem(), free: os.freemem() }; }
  uptime(): number { return os.uptime(); }

  readText(path: string): string | undefined {
    try { return readFileSync(path, 'utf8'); } catch { return undefined; }
  }

  list(path: string): string[] {
    try { return readdirSync(path); } catch { return []; }
  }

  async space(path: string): Promise<{ total: number; free: number } | undefined> {
    try {
      const stats = await fsp.statfs(path);
      return { total: stats.blocks * stats.bsize, free: stats.bavail * stats.bsize };
    } catch {
      return undefined;
    }
  }

  run(file: string, args: readonly string[], timeout: number): Promise<string> {
    return new Promise((resolve) => {
      execFile(file, [...args], { windowsHide: true, timeout, maxBuffer: 16 << 20 }, (error, out) => { resolve(error === null ? out : ''); });
    });
  }

  stream(file: string, args: readonly string[], onLine: (line: string) => void, onExit: () => void): Running | undefined {
    let child: ChildProcess;
    try {
      child = spawn(file, [...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
    child.on('error', () => undefined);
    child.on('exit', onExit);
    if (child.stdout !== null) { createInterface({ input: child.stdout }).on('line', onLine); }
    return { stop: () => { child.kill(); } };
  }

  powershell(script: string): Asker | undefined {
    // the script goes in -EncodedCommand, so stdin is ours: each line written asks for an answer
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    /** One PowerShell process: what it has printed since the last answer, and the question waiting on it. */
    interface Session {
      readonly child: ChildProcess;
      lines: string[];
      waiting: { end: string; done: (lines: string[]) => void } | undefined;
      exited: boolean;
    }
    const start = (): Session | undefined => {
      let child: ChildProcess;
      try {
        child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch {
        return undefined;
      }
      const session: Session = { child, lines: [], waiting: undefined, exited: false };
      child.on('error', () => undefined);
      child.stdin?.on('error', () => undefined);
      child.on('exit', () => { session.exited = true; session.waiting?.done([]); session.waiting = undefined; });
      if (child.stdout !== null) {
        createInterface({ input: child.stdout }).on('line', (line) => {
          if (session.waiting !== undefined && line === session.waiting.end) {
            const answer = session.lines;
            session.lines = [];
            const { done } = session.waiting;
            session.waiting = undefined;
            done(answer);
          } else { session.lines.push(line); }
        });
      }
      return session;
    };
    let session = start();
    if (session === undefined) { return undefined; }
    let stopped = false;
    // one question at a time: each waits for the one before it
    let queue: Promise<unknown> = Promise.resolve();
    return {
      ask: (line, end, timeout) => {
        const asked = queue.then(() => new Promise<string[]>((resolve) => {
          if (stopped) { resolve([]); return; }
          // a question that timed out took its PowerShell with it (its late answer can't be told from the next one's,
          // and it may be stuck), so this one starts a fresh PowerShell
          if (session === undefined || session.exited) { session = start(); }
          const now = session;
          if (now === undefined) { resolve([]); return; }
          const timer = setTimeout(() => {
            now.waiting = undefined;
            now.exited = true;
            now.child.kill();
            resolve([]);
          }, timeout);
          now.waiting = { end, done: (answer) => { clearTimeout(timer); resolve(answer); } };
          now.child.stdin?.write(`${line}\r\n`);
        }));
        queue = asked.catch(() => undefined);
        return asked;
      },
      stop: () => { stopped = true; session?.child.kill(); },
    };
  }
}
