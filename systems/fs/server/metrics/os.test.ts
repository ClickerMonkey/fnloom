/**
 * The real OS the metrics collector asks (`NodeMachineOs`), against this machine: its name, cores, memory and uptime;
 * a file's text and a folder's names (nothing for what isn't there); a drive's space; a command run once (its output,
 * or nothing when it fails); a long-running command read a line at a time; and, on Windows, a PowerShell asked again
 * and again, one question at a time, that answers nothing for a question that times out (and starts afresh, so its late
 * answer is never the next one's) or once it is stopped.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NodeMachineOs } from './os.ts';

const os = new NodeMachineOs();
const dir = mkdtempSync(join(tmpdir(), 'harness-os-'));
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the real OS', () => {
  it('says what the machine is: its name, cores, memory and how long it has been up', () => {
    expect(os.platform).toBe(process.platform);
    expect(os.hostname().length).toBeGreaterThan(0);
    expect(typeof os.cpuModel()).toBe('string');
    const cores = os.cpus();
    expect(cores.length).toBeGreaterThan(0);
    expect(Object.keys(cores[0] ?? {}).sort()).toEqual(['idle', 'irq', 'nice', 'sys', 'user']);
    expect(Object.values(cores[0] ?? {}).every((ms) => typeof ms === 'number' && ms >= 0)).toBe(true);
    const memory = os.memory();
    expect(memory.total).toBeGreaterThan(0);
    expect(memory.free).toBeLessThanOrEqual(memory.total);
    expect(os.uptime()).toBeGreaterThan(0);
  });

  it('reads a file\'s text and a folder\'s names, and nothing for what isn\'t there', async () => {
    writeFileSync(join(dir, 'stat'), 'cpu 1 2 3');
    expect(os.readText(join(dir, 'stat'))).toBe('cpu 1 2 3');
    expect(os.readText(join(dir, 'missing'))).toBeUndefined();
    expect(os.list(dir)).toEqual(['stat']);
    expect(os.list(join(dir, 'missing'))).toEqual([]);
    const space = await os.space(dir);
    expect(space?.total).toBeGreaterThan(0);
    expect(space?.free).toBeLessThanOrEqual(space?.total ?? 0);
    expect(await os.space(join(dir, 'missing', 'drive'))).toBeUndefined();
  });

  it('runs a command once for what it prints, and gives nothing when it fails or takes too long', async () => {
    expect(await os.run(process.execPath, ['-e', 'console.log("42 percent")'], 10_000)).toBe('42 percent\n');
    expect(await os.run(process.execPath, ['-e', 'process.exit(3)'], 10_000)).toBe('');
    expect(await os.run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], 200)).toBe('');
    expect(await os.run(join(dir, 'no-such-command'), [], 1_000)).toBe('');
  });

  it('reads a long-running command a line at a time, and hears when it ends or is stopped', async () => {
    const lines: string[] = [];
    const ended = new Promise<void>((done) => {
      const running = os.stream(process.execPath, ['-e', 'console.log("one"); console.log("two")'], (line) => { lines.push(line); }, done);
      expect(running).toBeDefined();
    });
    await ended;
    expect(lines).toEqual(['one', 'two']);
    const stopped = new Promise<void>((done) => {
      const running = os.stream(process.execPath, ['-e', 'setInterval(() => console.log("tick"), 20)'], () => undefined, done);
      running?.stop();
    });
    await stopped;
  });

  it.runIf(process.platform === 'win32')('asks a PowerShell again and again, one question at a time, starts afresh after a timeout, and answers nothing once it is stopped', { timeout: 60_000 }, async () => {
    const script = '$end = "DONE"; while ($true) { $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }; if ($line -eq "slow") { Start-Sleep -Seconds 5 }; "you said $line"; "twice: $line$line"; $end }';
    const shell = os.powershell(script);
    expect(shell).toBeDefined();
    if (shell === undefined) return;
    // asked together, answered in turn
    const [first, second] = await Promise.all([shell.ask('a', 'DONE', 30_000), shell.ask('b', 'DONE', 30_000)]);
    expect(first).toEqual(['you said a', 'twice: aa']);
    expect(second).toEqual(['you said b', 'twice: bb']);
    // a question not answered in time gives nothing, and its late answer never becomes the next question's
    expect(await shell.ask('slow', 'DONE', 300)).toEqual([]);
    expect(await shell.ask('next', 'DONE', 30_000)).toEqual(['you said next', 'twice: nextnext']);
    shell.stop();
    await new Promise((done) => { setTimeout(done, 500); });
    expect(await shell.ask('c', 'DONE', 5_000)).toEqual([]);
  });
});
