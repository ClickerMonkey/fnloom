/**
 * Finding and killing a hosted process an fs that crashed left behind (`stale.ts`): each platform's probe asks for a
 * pid's command line (PowerShell's CIM on Windows, `ps` elsewhere) and kills its tree, and `killStale` kills only a
 * process still running the recorded bundle entry, as Windows or POSIX writes its path.
 */
import { describe, expect, it } from 'vitest';
import type { CommandRun, Exec } from './index.ts';
import { killStale, platformProbe, PosixProbe, WindowsProbe, type ProcessProbe } from './stale.ts';

/** An exec that answers each program with what the test gives, and remembers what was run. */
class AnsweringExec implements Exec {
  readonly ran: string[] = [];
  readonly #answer: (file: string) => Partial<CommandRun>;
  constructor(answer: (file: string) => Partial<CommandRun> = () => ({})) {
    this.#answer = answer;
  }

  exec(file: string, args: readonly string[], options: { timeout: number }): Promise<CommandRun> {
    this.ran.push(`${file} ${args.join(' ')} (${String(options.timeout)} ms)`);
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ended: 'exit', ...this.#answer(file) });
  }
}

/** A probe whose processes the test lists. */
function probeOf(lines: Record<number, string>): ProcessProbe & { killed: number[] } {
  const killed: number[] = [];
  return { killed, commandLine: (pid) => Promise.resolve(lines[pid]), kill: (pid) => { killed.push(pid); return Promise.resolve(); } };
}

describe('a process left behind', () => {
  it('is looked up on Windows through CIM and killed with its tree by taskkill', async () => {
    const exec = new AnsweringExec(() => ({ stdout: '  "C:\\node.exe" C:\\fs\\versions\\b1\\server\\main.js\r\n' }));
    const probe = platformProbe(exec, 'win32', 5_000);
    expect(probe).toBeInstanceOf(WindowsProbe);
    expect(await probe.commandLine(4120)).toBe('"C:\\node.exe" C:\\fs\\versions\\b1\\server\\main.js');
    await probe.kill(4120);
    expect(exec.ran).toEqual([
      "powershell.exe -NoProfile -NonInteractive -Command (Get-CimInstance Win32_Process -Filter 'ProcessId=4120').CommandLine (5000 ms)",
      'taskkill /pid 4120 /T /F (5000 ms)',
    ]);
    // no such process: nothing printed, or the lookup failed
    expect(await new WindowsProbe(new AnsweringExec(() => ({ stdout: '' })), 5_000).commandLine(1)).toBeUndefined();
    expect(await new WindowsProbe(new AnsweringExec(() => ({ exitCode: 1, stdout: 'x' })), 5_000).commandLine(1)).toBeUndefined();
  });

  it('is looked up elsewhere through ps, and a pid that is gone is no trouble to kill', async () => {
    const exec = new AnsweringExec(() => ({ stdout: 'node /srv/fs/versions/b1/server/main.js\n' }));
    const probe = platformProbe(exec, 'linux', 2_000);
    expect(probe).toBeInstanceOf(PosixProbe);
    expect(await probe.commandLine(77)).toBe('node /srv/fs/versions/b1/server/main.js');
    expect(exec.ran).toEqual(['ps -o args= -p 77 (2000 ms)']);
    expect(await new PosixProbe(new AnsweringExec(() => ({ exitCode: 1 })), 2_000).commandLine(77)).toBeUndefined();
    // the largest pid there can be: no process, no group, and nothing thrown
    await expect(probe.kill(2 ** 22 + 12_345)).resolves.toBeUndefined();
  });

  it('is killed only while it still runs the recorded entry, its path compared loosely', async () => {
    const probe = probeOf({ 1: 'node C:\\FS\\Versions\\B1\\server\\main.js', 2: 'chrome.exe --type=renderer' });
    expect(await killStale(probe, { pid: 1, entry: 'c:/fs/versions/b1/server/main.js' })).toBe(true);
    // the pid now runs something else, or nothing
    expect(await killStale(probe, { pid: 2, entry: 'c:/fs/versions/b1/server/main.js' })).toBe(false);
    expect(await killStale(probe, { pid: 3, entry: 'c:/fs/versions/b1/server/main.js' })).toBe(false);
    expect(probe.killed).toEqual([1]);
  });
});
