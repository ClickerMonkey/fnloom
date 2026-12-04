/**
 * Where the pieces are. An installed app carries, in its resources folder (`process.resourcesPath`):
 *
 *   runtime/node/      the Node.js distribution the hub runs on (node, npm and npx), so nothing has to be installed
 *   runtime/fnloom/    the `fnloom` npm package with its dependencies installed for that Node.js
 *
 * In development (`npm run desktop:dev`) the hub runs from this repository (`packages/cli/bin/harness.mjs`) on the
 * Node.js on PATH (`FNLOOM_DESKTOP_NODE` names another, `FNLOOM_DESKTOP_CLI` another CLI).
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Runtime } from './local-hub.ts';

export interface RuntimeContext {
  readonly packaged: boolean;
  /** `process.resourcesPath` of the installed app. */
  readonly resources: string;
  /** The repository root (development). */
  readonly repository: string;
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The hub's data folder: a runtime an update installed there (`runtimes/current.json`) is preferred. */
  readonly data?: string;
}

/** A field of a parsed JSON object, or undefined. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

/**
 * The runtime an update installed in the data folder (`runtimes/current.json`), when it is there and checked (its
 * `.verified` note names the same manifest): its own Node.js and CLI. Hub updates need no app update, signed or not.
 */
export function stagedRuntime(data: string, platform: NodeJS.Platform, read: (path: string) => string = (path) => readFileSync(path, 'utf8'), exists: (path: string) => boolean = existsSync): Runtime | undefined {
  try {
    const current: unknown = JSON.parse(read(join(data, 'runtimes', 'current.json')));
    const path = field(current, 'path');
    if (typeof path !== 'string' || path === '') return undefined;
    const verified: unknown = JSON.parse(read(join(path, '.verified')));
    if (field(verified, 'manifestSha256') !== field(current, 'manifestSha256')) return undefined;
    const nodeHome = join(path, 'node');
    const windows = platform === 'win32';
    const node = windows ? join(nodeHome, 'node.exe') : join(nodeHome, 'bin', 'node');
    const cli = join(path, 'fnloom', 'packages', 'cli', 'bin', 'harness.mjs');
    if (!exists(node) || !exists(cli)) return undefined;
    return { node, cli, path: [windows ? nodeHome : join(nodeHome, 'bin')] };
  } catch {
    return undefined;
  }
}

/** The Node.js and CLI the local hub runs with. */
export function resolveRuntime(context: RuntimeContext): Runtime {
  const staged = context.data === undefined ? undefined : stagedRuntime(context.data, context.platform);
  if (staged !== undefined) return staged;
  if (!context.packaged) {
    return {
      node: context.env['FNLOOM_DESKTOP_NODE'] ?? 'node',
      // FNLOOM_DESKTOP_CLI runs another checkout's CLI (a worktree without its own node_modules)
      cli: context.env['FNLOOM_DESKTOP_CLI'] ?? join(context.repository, 'packages', 'cli', 'bin', 'harness.mjs'),
      path: [],
    };
  }
  const nodeHome = join(context.resources, 'runtime', 'node');
  const windows = context.platform === 'win32';
  return {
    node: windows ? join(nodeHome, 'node.exe') : join(nodeHome, 'bin', 'node'),
    cli: join(context.resources, 'runtime', 'fnloom', 'packages', 'cli', 'bin', 'harness.mjs'),
    // npm and npx sit beside node.exe on Windows, in bin/ elsewhere
    path: [windows ? nodeHome : join(nodeHome, 'bin')],
  };
}

/** The hub's data folder, and a note when an earlier `~/.harness` is there but not used. */
export interface DataFolderChoice {
  readonly path: string;
  /** Set when both `~/.fnloom` and `~/.harness` exist: the earlier folder, which stays where it is, unused. */
  readonly unusedEarlier?: string;
}

/**
 * The hub's data folder: the one chosen in the app, else `FNLOOM_DATA`, else the usual `~/.fnloom` (`~/.harness` when only
 * that one exists: the folder versions before 0.8.0 made). When both exist, `~/.fnloom` is used and the choice says so.
 */
export function chooseDataFolder(chosen: string | undefined, env: Readonly<Record<string, string | undefined>>, home: string = homedir(), exists: (path: string) => boolean = existsSync): DataFolderChoice {
  const given = chosen ?? env['FNLOOM_DATA'];
  if (given !== undefined && given !== '') return { path: resolve(given) };
  const now = join(home, '.fnloom');
  const before = join(home, '.harness');
  if (!exists(before)) return { path: now };
  if (!exists(now)) return { path: before };
  return { path: now, unusedEarlier: before };
}

/** The hub's data folder (`chooseDataFolder`'s path). */
export function dataFolder(chosen: string | undefined, env: Readonly<Record<string, string | undefined>>, home: string = homedir(), exists: (path: string) => boolean = existsSync): string {
  return chooseDataFolder(chosen, env, home, exists).path;
}

/** The line logged once at start when an earlier `~/.harness` is there and not used; undefined otherwise. */
export function dataFolderNote(choice: DataFolderChoice): string | undefined {
  return choice.unusedEarlier === undefined ? undefined : `data folder: using ${choice.path}; the earlier ${choice.unusedEarlier} is there too and is not used`;
}

/** The folder the fs system serves: the one chosen in the app, else `FNLOOM_DESKTOP_ROOT`, else `Documents/fnloom`. */
export function rootFolder(chosen: string | undefined, env: Readonly<Record<string, string | undefined>>, documents: string): string {
  const given = chosen ?? env['FNLOOM_DESKTOP_ROOT'];
  return given === undefined || given === '' ? join(documents, 'fnloom') : resolve(given);
}
