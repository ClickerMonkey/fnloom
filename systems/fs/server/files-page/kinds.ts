/**
 * What a file is for the Files tab, which picks its viewer: from its bytes first (a picture named `.txt` is a
 * picture), its name second, as fs's resources tell files apart (`detectMime`). Code also gets the language Shiki
 * highlights it as.
 */
import { detectMime } from '@fnloom/core';
import type { FileKind } from '../../shared/files-page.ts';

/** Shiki's language for each code extension (names it knows, or its aliases). */
const LANGUAGES: Readonly<Record<string, string>> = {
  ts: 'typescript', tsx: 'tsx', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'jsx', mjs: 'javascript', cjs: 'javascript',
  vue: 'vue', svelte: 'svelte', astro: 'astro', css: 'css', scss: 'scss', sass: 'sass', less: 'less',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', scala: 'scala',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', fs: 'fsharp', php: 'php', lua: 'lua', dart: 'dart',
  r: 'r', jl: 'julia', ex: 'elixir', exs: 'elixir', erl: 'erlang', hs: 'haskell', clj: 'clojure', ml: 'ocaml', zig: 'zig', nim: 'nim',
  sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'fish', ps1: 'powershell', psm1: 'powershell', bat: 'bat', cmd: 'bat',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', proto: 'proto', prisma: 'prisma',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', xml: 'xml', plist: 'xml', csproj: 'xml', gradle: 'groovy', tf: 'hcl', hcl: 'hcl',
  dockerfile: 'docker', makefile: 'make', mk: 'make', cmake: 'cmake', diff: 'diff', patch: 'diff', tex: 'latex', rst: 'rst',
  jsonc: 'jsonc', json5: 'json5', env: 'dotenv', gitignore: 'ignore', editorconfig: 'ini',
};

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'apng']);
const AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus']);
const VIDEO = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);

/** A file name's extension, lower case ('' for none); a bare `Dockerfile` or `Makefile` is its own. */
export function extensionOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile') { return lower; }
  const dot = lower.lastIndexOf('.');
  return dot <= 0 ? (lower.startsWith('.') ? lower.slice(1) : '') : lower.slice(dot + 1);
}

/** What a file is and the language its code is in, from its name and first bytes. */
export function kindOf(name: string, head: Uint8Array): { kind: FileKind; mime: string; language?: string } {
  const mime = detectMime(head, name);
  const ext = extensionOf(name);
  if (mime === 'image/svg+xml' || ext === 'svg') { return { kind: 'svg', mime: 'image/svg+xml', language: 'xml' }; }
  const major = mime.split('/')[0];
  if (major === 'image' || (IMAGE.has(ext) && major !== 'text')) { return { kind: 'image', mime }; }
  if (major === 'audio' || AUDIO.has(ext)) { return { kind: 'audio', mime }; }
  if (major === 'video' || VIDEO.has(ext)) { return { kind: 'video', mime }; }
  if (mime === 'application/pdf') { return { kind: 'pdf', mime }; }
  const text = mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml';
  if (!text) { return { kind: 'binary', mime }; }
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') { return { kind: 'markdown', mime, language: 'markdown' }; }
  if (ext === 'csv' || ext === 'tsv') { return { kind: 'csv', mime }; }
  if (ext === 'json' || ext === 'geojson' || ext === 'webmanifest') { return { kind: 'json', mime, language: 'json' }; }
  if (ext === 'html' || ext === 'htm') { return { kind: 'html', mime, language: 'html' }; }
  const language = LANGUAGES[ext];
  return language === undefined ? { kind: 'text', mime } : { kind: 'code', mime, language };
}

/** Kinds whose text is sent with the file. */
export const TEXT_KINDS: ReadonlySet<FileKind> = new Set(['code', 'text', 'markdown', 'csv', 'json', 'html', 'svg']);
