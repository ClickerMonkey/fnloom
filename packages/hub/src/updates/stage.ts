/**
 * Staging a runtime: the bundle named in the verified manifest is downloaded to `<data>/updates/downloads/`, checked
 * against its size and hashes (nothing runs from a file that fails), unpacked into `<data>/runtimes/<version>.staging`
 * and renamed to `<data>/runtimes/<version>` with a `.verified` note naming the manifest. A runtime is never changed in
 * place. `runtimes/current.json` says which runtime `fnloom start`, the global command and the desktop app run.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { artifactFileName, CurrentRuntime, RuntimeDescriptor, type ReleaseArtifact } from '@fnloom/core';
import { z } from 'zod';
import { fetchBytes, type Fetcher } from './feed.ts';
import { unpackTarGz } from './tar.ts';

/** The runtimes folder. */
export function runtimesDir(data: string): string {
  return join(data, 'runtimes');
}

/** Download an artifact and check it, trying its mirrors when the first copy fails or is damaged. */
export async function downloadVerified(artifact: ReleaseArtifact, dest: string, options: { readonly version: string; readonly fetch?: Fetcher }): Promise<Buffer> {
  const urls = [...(artifact.url === undefined ? [] : [artifact.url]), ...artifact.mirrors];
  if (urls.length === 0) throw new Error(`${artifact.name} has no address to download it from`);
  let last = '';
  for (const url of urls) {
    try {
      const bytes = await fetchBytes(url, { version: options.version, timeout: 600_000, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
      const problem = damage(bytes, artifact);
      if (problem === undefined) {
        mkdirSync(join(dest, '..'), { recursive: true });
        writeFileSync(dest, bytes);
        return bytes;
      }
      last = problem;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(`The download was damaged or couldn't be made (${last}). Nothing was changed.`);
}

/** Why some bytes aren't the artifact the manifest describes, or undefined. */
export function damage(bytes: Buffer, artifact: ReleaseArtifact): string | undefined {
  if (artifact.sha512 === undefined && artifact.sha256 === undefined) return 'the release gives no hash for it';
  if (artifact.size !== undefined && bytes.length !== artifact.size) return `its size is ${String(bytes.length)}, not ${String(artifact.size)}`;
  if (artifact.sha512 !== undefined && createHash('sha512').update(bytes).digest('base64') !== artifact.sha512) return 'its checksum does not match';
  if (artifact.sha256 !== undefined && createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) return 'its checksum does not match';
  return undefined;
}

/** A staged runtime's `.verified` note. */
const Verified = z.object({ manifestSha256: z.string() });

/** Whether a runtime folder was staged and verified for this manifest. */
export function isVerified(path: string, manifestSha256: string): boolean {
  try {
    return Verified.parse(JSON.parse(readFileSync(join(path, '.verified'), 'utf8'))).manifestSha256 === manifestSha256;
  } catch {
    return false;
  }
}

/** Stage a runtime bundle; returns its folder. An already verified one is used as it is. */
export async function stageRuntime(options: {
  readonly data: string; readonly version: string; readonly artifact: ReleaseArtifact; readonly manifestSha256: string; readonly hubVersion: string; readonly fetch?: Fetcher;
}): Promise<string> {
  const dir = runtimesDir(options.data);
  const final = join(dir, options.version);
  if (existsSync(final) && isVerified(final, options.manifestSha256)) return final;
  const download = join(options.data, 'updates', 'downloads', `${artifactFileName(options.artifact)}.part`);
  const bytes = await downloadVerified(options.artifact, download, { version: options.hubVersion, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
  const staging = join(dir, `${options.version}.staging`);
  rmSync(staging, { recursive: true, force: true });
  try {
    unpackTarGz(bytes, staging);
    const descriptor = readDescriptor(staging);
    if (descriptor.version !== options.version) throw new Error(`the bundle is for ${descriptor.version}, not ${options.version}`);
    writeFileSync(join(staging, '.verified'), `${JSON.stringify({ manifestSha256: options.manifestSha256, sha512: options.artifact.sha512 ?? null, at: Date.now() })}\n`);
    if (existsSync(final)) rmSync(final, { recursive: true, force: true });
    renameSync(staging, final);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error(`This update couldn't be prepared on this computer: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    rmSync(download, { force: true });
  }
  return final;
}

/** A runtime folder's `runtime.json`. */
export function readDescriptor(path: string): RuntimeDescriptor {
  const file = join(path, 'runtime.json');
  if (!existsSync(file)) throw new Error('the bundle has no runtime.json');
  return RuntimeDescriptor.parse(JSON.parse(readFileSync(file, 'utf8')));
}

/** How to start a runtime's hub: the Node.js binary, its arguments, extra environment and its web build. */
export interface RuntimeLaunch {
  readonly version: string;
  readonly node: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly web?: string;
}

/** Resolve a runtime's launch from its descriptor (the desktop layout when it names nothing). */
export function runtimeLaunch(path: string, fallbackNode: string = process.execPath, platform: NodeJS.Platform = process.platform): RuntimeLaunch {
  const d = readDescriptor(path);
  const at = (p: string): string => resolve(path, p.replace(/\{root\}/g, path));
  const bundled = platform === 'win32' ? join(path, 'node', 'node.exe') : join(path, 'node', 'bin', 'node');
  const node = d.node !== undefined ? at(d.node) : existsSync(bundled) ? bundled : fallbackNode;
  const pkg = join(path, 'fnloom');
  const args = d.hub !== undefined ? d.hub.map((arg) => arg.replace(/\{root\}/g, path)) : [join(pkg, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(pkg, 'packages', 'hub', 'src', 'main.ts')];
  const web = d.web !== undefined ? at(d.web) : existsSync(join(pkg, 'packages', 'web', 'dist')) ? join(pkg, 'packages', 'web', 'dist') : undefined;
  return { version: d.version, node, args, env: d.env, ...(web === undefined ? {} : { web }) };
}

/** `runtimes/current.json`, if there is one. */
export function readCurrent(data: string): CurrentRuntime | undefined {
  try {
    return CurrentRuntime.parse(JSON.parse(readFileSync(join(runtimesDir(data), 'current.json'), 'utf8')));
  } catch {
    return undefined;
  }
}

/** Write `runtimes/current.json` (through a temporary file, so a reader never sees half of it). */
export function writeCurrent(data: string, current: CurrentRuntime): void {
  mkdirSync(runtimesDir(data), { recursive: true });
  const file = join(runtimesDir(data), 'current.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify(current, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}
