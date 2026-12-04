/**
 * Finding updates: the channel index and the manifests on the path from this version, each verified against the
 * release keys this hub trusts (`keys.ts`), combined by the hub itself (`combinePath`). The check sends nothing about
 * the hub: it fetches public files with `User-Agent: fnloom-hub/<version>`. A base URL may be `file://` (a mirror in a
 * folder).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ChannelIndex, combinePath, compareVersions, ReleaseManifest, type CombinedUpdate, type ReleaseChannel } from '@fnloom/core';
import { signatureProblem, signedByAny, type TrustedKey } from './keys.ts';

/** How to fetch a URL (tests give their own). */
export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

/** What a check is made with. */
export interface FeedOptions {
  readonly baseUrl: string;
  readonly keys: readonly TrustedKey[];
  readonly version: string;
  readonly channel: ReleaseChannel;
  readonly now: number;
  readonly fetch?: Fetcher;
  readonly timeout?: number;
}

/** A verified manifest with its exact bytes. */
export interface VerifiedManifest {
  readonly manifest: ReleaseManifest;
  readonly bytes: Buffer;
  readonly signature: string;
  readonly sha256: string;
}

/** What a check found. */
export interface FeedResult {
  readonly index: ChannelIndex;
  /** Absent: this hub is up to date. */
  readonly found?: { readonly combined: CombinedUpdate; readonly manifests: readonly VerifiedManifest[] };
}

/** A file's bytes from the feed. */
export async function fetchBytes(url: string, options: Pick<FeedOptions, 'fetch' | 'timeout' | 'version'>): Promise<Buffer> {
  if (url.startsWith('file:')) return readFile(fileURLToPath(url));
  const fetcher: Fetcher = options.fetch ?? ((u, init) => fetch(u, init));
  const response = await fetcher(url, { headers: { 'user-agent': `fnloom-hub/${options.version}` }, signal: AbortSignal.timeout(options.timeout ?? 30_000) });
  if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Fetch and verify one version's manifest. */
export async function fetchManifest(version: string, options: FeedOptions, revoked: readonly string[] = []): Promise<VerifiedManifest> {
  const url = `${options.baseUrl.replace(/\/$/, '')}/releases/${version}/manifest.json`;
  const bytes = await fetchBytes(url, options);
  const signature = (await fetchBytes(`${url}.sig`, options)).toString('utf8');
  const manifest = ReleaseManifest.parse(JSON.parse(bytes.toString('utf8')));
  const problem = signatureProblem(bytes, signature, manifest.keyId, options.keys, { revoked, now: options.now });
  if (problem !== undefined) throw new Error(`fnloom ${version}'s release notes can't be trusted: ${problem}`);
  if (manifest.version !== version) throw new Error(`the release notes for ${version} are for ${manifest.version}`);
  return { manifest, bytes, signature, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/** Check the channel for a newer version and, when there is one, verify and combine the manifests on the path. */
export async function checkFeed(options: FeedOptions): Promise<FeedResult> {
  const base = options.baseUrl.replace(/\/$/, '');
  const url = `${base}/channels/${options.channel}.json`;
  const bytes = await fetchBytes(url, options);
  const signature = (await fetchBytes(`${url}.sig`, options)).toString('utf8');
  const index = ChannelIndex.parse(JSON.parse(bytes.toString('utf8')));
  if (signedByAny(bytes, signature, options.keys, { revoked: index.revokedKeys, now: options.now }) === undefined) {
    throw new Error('the list of versions can\'t be trusted: its signature is not from a key this hub trusts');
  }
  if (compareVersions(index.latest, options.version) <= 0) return { index };
  const versions = index.versions.map((v) => v.version)
    .filter((v) => compareVersions(v, options.version) > 0 && compareVersions(v, index.latest) <= 0)
    .filter((v) => options.channel === 'beta' || !v.includes('-'));
  const manifests: VerifiedManifest[] = [];
  for (const version of versions) manifests.push(await fetchManifest(version, options, index.revokedKeys));
  const combined = combinePath({ from: options.version, to: index.latest, manifests: manifests.map((m) => m.manifest) });
  return { index, found: { combined, manifests } };
}
