/**
 * Git for the Files tab, ported from hitl's `src/fs/git.ts`: a root's repository (the root may sit inside one rooted
 * above it, so paths are turned between the repository's and the root's), its status with untracked files and line
 * counts, a file's working-tree diff (an untracked file against nothing), a file's or folder's commits (`--follow` for
 * a file), the repository's history with each commit pushed, only here, or not pulled yet, one commit and its files,
 * and a file's bytes as of a commit.
 *
 * Every call is fs's hardened git (`runGit`: no hooks, fsmonitor, pager or external diff), and every revision a page
 * names is checked first, so none can pass for an option.
 */
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import type { CommitLine, CommitState, GitMark } from '../../shared/files-page.ts';
import { gitArgs, gitEnv, runGit } from '../git.ts';
import type { Exec, ResolvedRoot } from '../index.ts';
import { FsProblem } from '../problem.ts';

/** A root's repository: its top folder, and the root's path inside it ('' at the top). */
export interface RepoAt {
  readonly top: string;
  readonly prefix: string;
  readonly root: ResolvedRoot;
}

/** A changed file, its path relative to the root. */
export interface RawChange {
  readonly path: string;
  readonly state: GitMark;
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly from?: string;
  added?: number;
  removed?: number;
}

export interface RawStatus {
  readonly branch: string;
  readonly upstream?: string;
  readonly ahead: number;
  readonly behind: number;
  readonly head?: string;
  readonly changes: RawChange[];
}

/** A page of a repository's history, paths aside. */
export interface RawHistory {
  readonly commits: CommitLine[];
  readonly incoming: CommitLine[];
  readonly incomingTotal: number;
  readonly localTotal?: string;
  readonly more: boolean;
  readonly remotes: boolean;
  readonly upstream?: string;
}

/** One commit and the files (relative to the root) it changed. */
export interface RawCommit {
  readonly commit: CommitLine & { readonly email: string; readonly body: string };
  readonly files: RawChange[];
}

/** Reads a file's bytes as of a commit; an interface so tests use a fake. `undefined` when git can't give them. */
export type GitBytes = (top: string, spec: string, options: { timeout: number; max: number; signal?: AbortSignal | undefined }) => Promise<Uint8Array | undefined>;

/** The real reader: `git show <rev>:<path>` as bytes, hardened like every git fs runs. */
export const showBytes: GitBytes = (top, spec, options) => new Promise((resolve) => {
  execFile('git', gitArgs(top, ['show', spec]), {
    encoding: 'buffer', maxBuffer: options.max, timeout: options.timeout, windowsHide: true, env: gitEnv(process.env), ...(options.signal === undefined ? {} : { signal: options.signal }),
  }, (error, stdout) => { resolve(error === null ? new Uint8Array(stdout) : undefined); });
});

/** How many unpushed commits are listed before the count reads "1000+". */
const LOCAL_CAP = 1000;
/** One commit per record: full hash, short hash, author, time (s), parents, subject. */
const LOG_FORMAT = '%H%x1f%h%x1f%an%x1f%at%x1f%P%x1f%s%x1e';
/** Git's empty tree: what a first commit is compared with. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** What a revision a page names may look like: a hash, a branch, `HEAD~2`; never an option. */
const REV = /^(?!-)[\w./~^@{}-]{1,200}$/;

/** Refuse a revision that could be read as an option or isn't one. */
export function checkRev(rev: string): string {
  if (!REV.test(rev) || rev.includes('..')) { throw new FsProblem('bad-pattern', `"${rev}" isn't a revision fs reads.`); }
  return rev;
}

/** A file's state from porcelain v1's two letters. */
export function stateOf(x: string, y: string): GitMark {
  if (x === '?' && y === '?') { return 'new'; }
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) { return 'conflict'; }
  if (x === 'R' || x === 'C') { return 'renamed'; }
  if (x === 'D' || y === 'D') { return 'deleted'; }
  if (x === 'A') { return 'added'; }
  return 'modified';
}

/** Commits from `LOG_FORMAT` records, each in the state given. */
export function parseLog(out: string, state: CommitState): CommitLine[] {
  return out.split('\x1e').map((record) => record.trim()).filter((record) => record !== '').map((record) => {
    const [hash = '', short = '', author = '', time = '0', parents = '', subject = ''] = record.split('\x1f');
    return { hash, short, author, time: Number(time) * 1000, parents: parents.split(' ').filter((p) => p !== ''), subject, state };
  });
}

/** Read `git status --porcelain=v1 -b -z` output; `fromRepo` turns a repository path into a root path (or drops it). */
export function parseStatusZ(raw: string, fromRepo: (path: string) => string | undefined): RawStatus {
  const records = raw.split('\0');
  let branch = '';
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const changes: RawChange[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i] ?? '';
    if (record === '') { continue; }
    if (record.startsWith('## ')) {
      // "## main...origin/main [ahead 1, behind 2]", "## No commits yet on main", "## HEAD (no branch)"
      const body = record.slice(3).replace(/^No commits yet on /, '');
      const at = body.indexOf(' [');
      const names = at < 0 ? body : body.slice(0, at);
      const track = at < 0 ? '' : body.slice(at);
      const [name = '', up] = names.split('...');
      branch = name;
      upstream = up;
      ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
      behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
      continue;
    }
    const x = record[0] ?? ' ';
    const y = record[1] ?? ' ';
    const file = record.slice(3);
    let from: string | undefined;
    if (x === 'R' || x === 'C') { i += 1; from = records[i]; }
    const path = fromRepo(file);
    if (path === undefined || x === '!') { continue; }
    const fromPath = from === undefined ? undefined : fromRepo(from) ?? from;
    changes.push({ path, state: stateOf(x, y), staged: x !== ' ' && x !== '?', unstaged: y !== ' ', ...(fromPath === undefined ? {} : { from: fromPath }) });
  }
  return { branch, ...(upstream === undefined ? {} : { upstream }), ahead, behind, changes };
}

/** Lines added and removed per file from `--numstat -z` output, by repository path. */
export function parseNumstat(out: string): Map<string, { added: number; removed: number }> {
  const counts = new Map<string, { added: number; removed: number }>();
  const records = out.split('\0');
  for (let i = 0; i < records.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(records[i] ?? '');
    if (match === null) { continue; }
    let file = match[3] ?? '';
    // a rename is "added\tremoved\t\0old\0new"
    if (file === '') { i += 2; file = records[i] ?? ''; }
    if (match[1] !== '-') { counts.set(file, { added: Number(match[1]), removed: Number(match[2]) }); }
  }
  return counts;
}

/** What git asks of fs's settings. */
export interface GitViewOptions {
  readonly exec: Exec;
  readonly bytes?: GitBytes;
  readonly timeout: number;
  /** How long a repository found for a root is remembered (ms). */
  readonly remember?: number;
  readonly now?: () => number;
}

/** Git for the Files tab. */
export class GitView {
  readonly #exec: Exec;
  readonly #bytes: GitBytes;
  readonly #timeout: number;
  readonly #remember: number;
  readonly #now: () => number;
  readonly #repos = new Map<string, { at: RepoAt | undefined; until: number }>();

  constructor(options: GitViewOptions) {
    this.#exec = options.exec;
    this.#bytes = options.bytes ?? showBytes;
    this.#timeout = options.timeout;
    this.#remember = options.remember ?? 30_000;
    this.#now = options.now ?? Date.now;
  }

  /** The repository a root is in, or `undefined` when it is in none. */
  async repo(root: ResolvedRoot, signal?: AbortSignal): Promise<RepoAt | undefined> {
    const known = this.#repos.get(root.folder);
    if (known !== undefined && known.until > this.#now()) { return known.at; }
    const top = await runGit(this.#exec, root.folder, ['rev-parse', '--show-toplevel'], { timeout: this.#timeout, signal });
    let at: RepoAt | undefined;
    if (top.exitCode === 0 && top.ended === 'exit' && top.stdout.trim() !== '') {
      const real = await realpath(top.stdout.trim()).catch(() => top.stdout.trim());
      const folder = await realpath(root.folder).catch(() => root.folder);
      const prefix = relative(real, folder).split('\\').join('/');
      at = prefix.startsWith('..') ? undefined : { top: real, prefix, root };
    }
    this.#repos.set(root.folder, { at, until: this.#now() + this.#remember });
    return at;
  }

  /** A repository path as a path in the root, or `undefined` when it is outside the root. */
  fromRepo(repo: RepoAt, path: string): string | undefined {
    if (repo.prefix === '') { return path; }
    if (path === repo.prefix) { return ''; }
    return path.startsWith(`${repo.prefix}/`) ? path.slice(repo.prefix.length + 1) : undefined;
  }

  /** A path in the root as a repository path. */
  repoPath(repo: RepoAt, path: string): string {
    if (repo.prefix === '') { return path; }
    return path === '' ? repo.prefix : `${repo.prefix}/${path}`;
  }

  async #git(repo: RepoAt, args: readonly string[], signal?: AbortSignal, ok: readonly number[] = [0]): Promise<string> {
    const run = await runGit(this.#exec, repo.top, args, { timeout: this.#timeout, signal });
    if (run.ended !== 'exit') { throw new FsProblem('timeout', `git ${args[0] ?? ''} took too long.`); }
    if (!ok.includes(run.exitCode)) { throw new FsProblem('not-found', (run.stderr.trim() || `git ${args[0] ?? ''} failed`).split('\n')[0] ?? 'git failed'); }
    return run.stdout;
  }

  /** Like `#git`, but '' when git fails (no upstream, no commits yet). */
  #maybe(repo: RepoAt, args: readonly string[], signal?: AbortSignal): Promise<string> {
    return this.#git(repo, args, signal).catch((error: unknown) => {
      if (error instanceof FsProblem && error.code !== 'timeout') { return ''; }
      throw error;
    });
  }

  #scope(repo: RepoAt): string[] {
    return repo.prefix === '' ? [] : ['--', repo.prefix];
  }

  /** The short hash of the commit the repository is at, or `undefined` before its first commit. */
  async head(repo: RepoAt, signal?: AbortSignal): Promise<string | undefined> {
    const short = (await this.#maybe(repo, ['rev-parse', '--short', 'HEAD'], signal)).trim();
    return short === '' ? undefined : short;
  }

  async hasHead(repo: RepoAt, signal?: AbortSignal): Promise<boolean> {
    return (await this.#maybe(repo, ['rev-parse', '--verify', '-q', 'HEAD'], signal)).trim() !== '';
  }

  /**
   * The branch, its upstream and the changed files (untracked ones each listed), with lines added and removed; only
   * those at or under `under` (a path in the root) when it is given.
   */
  async status(repo: RepoAt, signal?: AbortSignal, under?: string): Promise<RawStatus> {
    const scope = under === undefined || under === '' ? this.#scope(repo) : ['--', this.repoPath(repo, under)];
    const [raw, head] = await Promise.all([
      this.#git(repo, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all', ...scope], signal),
      this.#maybe(repo, ['rev-parse', '--short', 'HEAD'], signal),
    ]);
    const status = parseStatusZ(raw, (path) => this.fromRepo(repo, path));
    if (status.changes.length > 0) {
      const base = await this.hasHead(repo, signal) ? ['diff', 'HEAD'] : ['diff', '--cached'];
      const counts = parseNumstat(await this.#maybe(repo, [...base, '--numstat', '-z', '--no-ext-diff', '--no-textconv', ...scope], signal));
      for (const change of status.changes) {
        const count = counts.get(this.repoPath(repo, change.path));
        if (count !== undefined) { change.added = count.added; change.removed = count.removed; }
      }
    }
    return { ...status, ...(head.trim() === '' ? {} : { head: head.trim() }) };
  }

  /** One file's diff against the last commit, staged and unstaged together; an untracked file against nothing. */
  async diff(repo: RepoAt, path: string, signal?: AbortSignal): Promise<string> {
    const at = this.repoPath(repo, path);
    const tracked = (await this.#maybe(repo, ['ls-files', '--', at], signal)).trim() !== '';
    if (!tracked) {
      // `--no-index` exits 1 when the files differ, which is the point
      return this.#git(repo, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', at], signal, [0, 1]);
    }
    const base = await this.hasHead(repo, signal) ? ['diff', 'HEAD'] : ['diff', '--cached'];
    return this.#git(repo, [...base, '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--', at], signal);
  }

  /** A page of the commits that changed a file (following renames) or a folder, newest first. */
  async log(repo: RepoAt, path: string, options: { skip: number; limit: number; follow: boolean }, signal?: AbortSignal): Promise<{ commits: CommitLine[]; more: boolean }> {
    // git's `--skip` doesn't combine with `--follow` (it skips before following), so a followed file's earlier pages
    // are read and dropped here
    const window = options.follow ? [`-n${options.skip + options.limit + 1}`, '--follow'] : [`-n${options.limit + 1}`, `--skip=${options.skip}`];
    const out = await this.#maybe(repo, ['log', ...window, `--format=${LOG_FORMAT}`, '--', this.repoPath(repo, path)], signal);
    const all = parseLog(out, 'unknown').slice(options.follow ? options.skip : 0);
    const local = await this.#localSet(repo, all, signal);
    const commits = all.slice(0, options.limit).map((c) => ({ ...c, state: local === undefined ? 'unknown' as const : local.has(c.hash) ? 'local' as const : 'pushed' as const }));
    return { commits, more: all.length > options.limit };
  }

  /** The unpushed commits among these, or `undefined` when the repository has no remotes. */
  async #localSet(repo: RepoAt, commits: readonly CommitLine[], signal?: AbortSignal): Promise<Set<string> | undefined> {
    if ((await this.#maybe(repo, ['remote'], signal)).trim() === '') { return undefined; }
    if (commits.length === 0) { return new Set(); }
    const list = (await this.#maybe(repo, ['rev-list', `--max-count=${LOCAL_CAP + 1}`, 'HEAD', '--not', '--remotes'], signal)).split('\n').filter((l) => l !== '');
    if (list.length <= LOCAL_CAP) { return new Set(list); }
    // more unpushed commits than the list holds: ask again for this page's stretch of time (a day's slack for clocks)
    const oldest = Math.floor(Math.min(...commits.map((c) => c.time)) / 1000 - 86_400);
    return new Set((await this.#maybe(repo, ['rev-list', `--since=${oldest}`, 'HEAD', '--not', '--remotes'], signal)).split('\n').filter((l) => l !== ''));
  }

  /**
   * The repository's commits touching the root, newest first, each pushed or local, and on the first page the
   * upstream's commits not pulled yet. `query` finds words in messages (any case) or the start of a hash.
   */
  async history(repo: RepoAt, options: { skip: number; limit: number; query?: string | undefined }, signal?: AbortSignal): Promise<RawHistory> {
    const scope = this.#scope(repo);
    const query = options.query?.trim() ?? '';
    const find = query === '' ? [] : ['-i', '-F', `--grep=${query}`];
    const first = options.skip === 0 && query === '';
    const [remoteList, up, out, hashOut, incomingRaw, incomingCount, localScoped] = await Promise.all([
      this.#maybe(repo, ['remote'], signal),
      this.#maybe(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], signal),
      this.#maybe(repo, ['log', `-n${options.limit + 1}`, `--skip=${options.skip}`, `--format=${LOG_FORMAT}`, ...find, 'HEAD', ...scope], signal),
      /^[0-9a-f]{4,40}$/i.test(query) && options.skip === 0 ? this.#maybe(repo, ['log', '-n1', `--format=${LOG_FORMAT}`, query, '--'], signal) : Promise.resolve(''),
      first ? this.#maybe(repo, ['log', '-n50', `--format=${LOG_FORMAT}`, 'HEAD..@{u}', ...scope], signal) : Promise.resolve(''),
      first ? this.#maybe(repo, ['rev-list', '--count', 'HEAD..@{u}', ...scope], signal) : Promise.resolve(''),
      first ? this.#maybe(repo, ['rev-list', '--count', `--max-count=${LOCAL_CAP + 1}`, 'HEAD', '--not', '--remotes', ...scope], signal) : Promise.resolve(''),
    ]);
    const remotes = remoteList.trim() !== '';
    const upstream = up.trim() === '' ? undefined : up.trim();
    let all = parseLog(out, 'unknown');
    const more = all.length > options.limit;
    all = all.slice(0, options.limit);
    const hit = parseLog(hashOut, 'unknown')[0];
    if (hit !== undefined && !all.some((c) => c.hash === hit.hash)) { all.unshift(hit); }
    const local = remotes ? await this.#localSet(repo, all, signal) : undefined;
    const commits = all.map((c) => ({ ...c, state: !remotes ? 'unknown' as const : local?.has(c.hash) === true ? 'local' as const : 'pushed' as const }));
    const incoming = upstream === undefined ? [] : parseLog(incomingRaw, 'incoming');
    const count = Number(localScoped.trim());
    return {
      commits, incoming, incomingTotal: upstream === undefined ? 0 : Number(incomingCount.trim()) || incoming.length, more, remotes,
      ...(upstream === undefined ? {} : { upstream }),
      ...(remotes && first ? { localTotal: count > LOCAL_CAP ? `${LOCAL_CAP}+` : String(Number.isFinite(count) ? count : 0) } : {}),
    };
  }

  async #parentOf(repo: RepoAt, full: string, signal?: AbortSignal): Promise<string> {
    return (await this.#maybe(repo, ['rev-parse', '--verify', '-q', `${full}^1`], signal)).trim() || EMPTY_TREE;
  }

  /** What a commit was, and which files in the root it changed, against its first parent. */
  async commit(repo: RepoAt, rev: string, signal?: AbortSignal): Promise<RawCommit> {
    const raw = await this.#git(repo, ['show', '-s', '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%P%x1f%s%x1f%b', checkRev(rev), '--'], signal);
    const [hash = '', short = '', author = '', email = '', time = '0', parents = '', subject = '', ...rest] = raw.replace(/\n$/, '').split('\x1f');
    const base = await this.#parentOf(repo, hash, signal);
    const scope = this.#scope(repo);
    const [names, numbers] = await Promise.all([
      this.#git(repo, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', '--no-textconv', base, hash, ...scope], signal),
      this.#git(repo, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', base, hash, ...scope], signal),
    ]);
    const files: RawChange[] = [];
    const records = names.split('\0');
    for (let i = 0; i < records.length; i++) {
      const code = records[i] ?? '';
      if (code === '') { continue; }
      i += 1;
      let file = records[i] ?? '';
      let from: string | undefined;
      if (code.startsWith('R') || code.startsWith('C')) { from = file; i += 1; file = records[i] ?? ''; }
      const path = this.fromRepo(repo, file);
      if (path === undefined) { continue; }
      const state: GitMark = code.startsWith('A') || code.startsWith('C') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : 'modified';
      const fromPath = from === undefined ? undefined : this.fromRepo(repo, from) ?? from;
      files.push({ path, state, staged: false, unstaged: false, ...(fromPath === undefined ? {} : { from: fromPath }) });
    }
    const counts = parseNumstat(numbers);
    for (const file of files) {
      const count = counts.get(this.repoPath(repo, file.path));
      if (count !== undefined) { file.added = count.added; file.removed = count.removed; }
    }
    // the remote state of the one commit
    const local = await this.#localSet(repo, [{ hash, short, author, time: Number(time) * 1000, parents: [], subject, state: 'unknown' }], signal);
    const state: CommitState = local === undefined ? 'unknown' : local.has(hash) ? 'local' : 'pushed';
    return {
      commit: { hash, short, author, email, time: Number(time) * 1000, parents: parents.split(' ').filter((p) => p !== ''), subject, body: rest.join('\x1f').trim(), state },
      files,
    };
  }

  /** One file's diff in a commit, against the commit's first parent (a rename needs its old path too). */
  async commitDiff(repo: RepoAt, rev: string, path: string, from: string | undefined, signal?: AbortSignal): Promise<string> {
    const full = (await this.#git(repo, ['rev-parse', '--verify', `${checkRev(rev)}^{commit}`], signal)).trim();
    const base = await this.#parentOf(repo, full, signal);
    const paths = [this.repoPath(repo, path), ...(from === undefined ? [] : [this.repoPath(repo, from)])];
    return this.#git(repo, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', base, full, '--', ...paths], signal);
  }

  /** A file's bytes as of a commit, or `undefined` when it wasn't there or is larger than `max`. */
  async bytes(repo: RepoAt, path: string, rev: string, max: number, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    return this.#bytes(repo.top, `${checkRev(rev)}:${this.repoPath(repo, path)}`, { timeout: this.#timeout, max, signal });
  }
}
