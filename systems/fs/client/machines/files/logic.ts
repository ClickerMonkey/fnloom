/**
 * The Files tab's pure parts, so the components only draw: which viewer and tabs a file gets, the change bars of a
 * file's lines from its diff, CSV rows, quick open's matching, a hex dump's rows, comments by line, sizes and paths.
 */
import type { Comment, FileKind, FileView, GitMark } from '../../../shared/files-page.ts';
import { patchBlocks } from '../../diff.ts';

/** The viewer each kind is drawn with. */
export type ViewerName = 'code' | 'markdown' | 'image' | 'media' | 'pdf' | 'csv' | 'json' | 'html' | 'hex';

/** Which viewer draws a kind's preview. SVG is a picture; plain text is drawn as code with no colours. */
export function viewerFor(kind: FileKind): ViewerName {
  switch (kind) {
    case 'code': case 'text': return 'code';
    case 'markdown': return 'markdown';
    case 'image': case 'svg': return 'image';
    case 'audio': case 'video': return 'media';
    case 'pdf': return 'pdf';
    case 'csv': return 'csv';
    case 'json': return 'json';
    case 'html': return 'html';
    case 'binary': return 'hex';
  }
}

/** A file view's tabs. */
export type FileTab = 'preview' | 'source' | 'changes' | 'compare' | 'history';

/** The tabs a file has: Source only where the preview isn't the source already, Changes and History in git, Compare for a changed picture. */
export function tabsFor(file: Pick<FileView, 'kind' | 'repo' | 'git'>): FileTab[] {
  const tabs: FileTab[] = ['preview'];
  if (['markdown', 'svg', 'csv', 'json', 'html'].includes(file.kind)) { tabs.push('source'); }
  if (file.repo && file.git !== undefined) { tabs.push(file.kind === 'image' || file.kind === 'svg' ? 'compare' : 'changes'); }
  if (file.repo) { tabs.push('history'); }
  return tabs;
}

export const TAB_LABELS: Readonly<Record<FileTab, string>> = { preview: 'Preview', source: 'Source', changes: 'Changes', compare: 'Compare', history: 'History' };

/** How a line differs from the last commit, for its change bar. */
export type LineMark = 'added' | 'modified';

/** Each changed line's mark (new line numbers, 1-based), and the lines that have removed lines just above them. */
export function lineMarks(diff: string): { marks: Map<number, LineMark>; removedAbove: Set<number> } {
  const marks = new Map<number, LineMark>();
  const removedAbove = new Set<number>();
  for (const block of patchBlocks(diff)) {
    if (block.kind === 'gap') { continue; }
    let removed = 0;
    for (const line of block.lines) {
      if (line.kind === 'removed') { removed += 1; continue; }
      if (line.kind === 'added') {
        marks.set(line.new, removed > 0 ? 'modified' : 'added');
        if (removed > 0) { removed -= 1; }
        continue;
      }
      if (removed > 0) { removedAbove.add(line.new); }
      removed = 0;
    }
  }
  return { marks, removedAbove };
}

/** Split CSV (or TSV) text into rows of cells: quoted cells, doubled quotes and line breaks inside quotes. */
export function parseCsv(text: string, maxRows = 2000): { rows: string[][]; truncated: boolean } {
  const tab = text.split('\n', 1)[0]?.includes('\t') === true && !(text.split('\n', 1)[0]?.includes(',') ?? false);
  const sep = tab ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') { quoted = false; } else { cell += c; }
      continue;
    }
    if (c === '"' && cell === '') { quoted = true; } else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') { i += 1; }
      row.push(cell); cell = ''; rows.push(row); row = [];
      if (rows.length >= maxRows) { return { rows, truncated: i < text.length - 1 }; }
    } else { cell += c; }
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  return { rows, truncated: false };
}

/** How well a path matches quick open's letters (higher is better), or -1 when the letters aren't all in it in order. */
export function fuzzyScore(path: string, query: string): number {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (q === '') { return 0; }
  const p = path.toLowerCase();
  const name = p.slice(p.lastIndexOf('/') + 1);
  if (name.startsWith(q)) { return 1000 - name.length; }
  if (name.includes(q)) { return 800 - name.length; }
  if (p.includes(q)) { return 600 - p.length; }
  let at = 0;
  let score = 400;
  let last = -1;
  for (const ch of q) {
    const found = p.indexOf(ch, at);
    if (found < 0) { return -1; }
    // letters together, and letters that start a word, score more
    if (found === last + 1) { score += 5; }
    if (found === 0 || '/._- '.includes(p[found - 1] ?? '')) { score += 3; }
    score -= found - at;
    last = found;
    at = found + 1;
  }
  return Math.max(0, score - p.length / 10);
}

/** The best matches for quick open, best first. */
export function quickMatches(paths: readonly string[], query: string, limit = 50): string[] {
  if (query.trim() === '') { return paths.slice(0, limit); }
  return paths.map((path) => ({ path, score: fuzzyScore(path, query) })).filter((m) => m.score >= 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit).map((m) => m.path);
}

/** One row of a hex dump: its offset, its bytes as hex, and as text (`.` for what isn't printable). */
export interface HexRow { readonly offset: string; readonly hex: string; readonly text: string }

/** A hex dump of bytes, 16 to a row. */
export function hexRows(bytes: Uint8Array): HexRow[] {
  const rows: HexRow[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const slice = [...bytes.subarray(i, i + 16)];
    rows.push({
      offset: i.toString(16).padStart(8, '0'),
      hex: slice.map((b) => b.toString(16).padStart(2, '0')).join(' '),
      text: slice.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''),
    });
  }
  return rows;
}

/** Bytes from base64. */
export function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const raw = atob(data.replace(/\s+/g, ''));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) { out[i] = raw.charCodeAt(i); }
  return out;
}

/** A size in words: "812 B", "4.2 KB", "12 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) { return `${bytes} B`; }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[unit] ?? 'TB'}`;
}

/** A page path's parts: the folder above it ('' for a root), and its own name. */
export function splitPath(path: string): { parent: string; name: string } {
  const at = path.lastIndexOf('/');
  return at < 0 ? { parent: '', name: path } : { parent: path.slice(0, at), name: path.slice(at + 1) };
}

/** The crumbs of a page path: each folder from the root down, with its name. */
export function crumbsOf(path: string): Array<{ path: string; name: string }> {
  const parts = path.split('/').filter((p) => p !== '');
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}

/** The words for a git mark, and the letter its badge shows. */
export const MARK_WORDS: Readonly<Record<GitMark, { word: string; letter: string }>> = {
  new: { word: 'New, not in git yet', letter: 'U' }, added: { word: 'Added', letter: 'A' }, modified: { word: 'Changed', letter: 'M' },
  deleted: { word: 'Deleted', letter: 'D' }, renamed: { word: 'Renamed', letter: 'R' }, conflict: { word: 'In conflict', letter: '!' },
};

/** The comments that end on each line (where their thread is drawn), and those on the whole file. */
export function commentsByLine(comments: readonly Comment[]): { byLine: Map<number, Comment[]>; whole: Comment[] } {
  const byLine = new Map<number, Comment[]>();
  const whole: Comment[] = [];
  for (const comment of comments) {
    if (comment.line === undefined || comment.area !== undefined) { whole.push(comment); continue; }
    const at = comment.endLine ?? comment.line;
    byLine.set(at, [...(byLine.get(at) ?? []), comment]);
  }
  return { byLine, whole };
}

/** A comment's place in words: "Lines 12–14", "Line 3", "Selected text on line 3", "Marked area", "The file". */
export function placeOf(comment: Pick<Comment, 'line' | 'endLine' | 'selected' | 'area'>): string {
  if (comment.area !== undefined) { return 'Marked area'; }
  if (comment.line === undefined) { return 'The file'; }
  const range = comment.endLine !== undefined && comment.endLine !== comment.line ? `lines ${comment.line}–${comment.endLine}` : `line ${comment.line}`;
  return comment.selected === true ? `Selected text on ${range}` : `${range.charAt(0).toUpperCase()}${range.slice(1)}`;
}

/** A line range from two clicked lines, in order. */
export function rangeOf(a: number, b: number): { line: number; endLine: number } {
  return { line: Math.min(a, b), endLine: Math.max(a, b) };
}

/** The text of a comment and its lines, for "Send to chat". */
export function chatText(comment: Comment, lines?: { start: number; text: string }): string {
  const parts = [`Comment on ${comment.path} (${placeOf(comment).toLowerCase()}) by ${comment.author.name}:`, '', comment.body];
  if (comment.quote !== undefined) { parts.push('', 'On:', '```', comment.quote, '```'); }
  if (lines !== undefined) { parts.push('', `The file now, from line ${lines.start}:`, '```', lines.text, '```'); }
  for (const reply of comment.replies) { parts.push('', `${reply.author.name}${reply.from === 'agent' ? ' (agent)' : ''}: ${reply.body}`); }
  return parts.join('\n');
}
