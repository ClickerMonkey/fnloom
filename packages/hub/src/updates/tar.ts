/**
 * Runtime bundles are `.tar.gz` files. This reads and writes the plain ustar subset they use (files and folders, long
 * names through pax headers), so the hub needs no tar program. Unpacking refuses any entry that would land outside the
 * target folder, links, and devices, and an archive that unpacks to more than a limit (a small download can't fill the
 * memory or the disk).
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const BLOCK = 512;
/** The most an archive may unpack to, by default: well above any runtime bundle. */
export const MAX_UNPACKED = 2 * 1024 * 1024 * 1024;

function header(name: string, size: number, type: '0' | '5' | 'x', mode: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(name.slice(0, 100), 0, 'utf8');
  block.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

function padded(data: Buffer): Buffer {
  const rest = data.length % BLOCK;
  return rest === 0 ? data : Buffer.concat([data, Buffer.alloc(BLOCK - rest)]);
}

/** Pack a folder into a `.tar.gz` (its contents at the archive's root). */
export function packTarGz(folder: string): Buffer {
  const parts: Buffer[] = [];
  const add = (path: string, data: Buffer | undefined, mode: number): void => {
    if (Buffer.byteLength(path) > 100) {
      const record = `path=${path}\n`;
      let length = Buffer.byteLength(record) + 3;
      while (`${String(length)} ${record}`.length !== length) length = `${String(length)} ${record}`.length;
      const pax = Buffer.from(`${String(length)} ${record}`);
      parts.push(header('PaxHeader', pax.length, 'x', 0o644), padded(pax));
    }
    parts.push(header(path, data?.length ?? 0, data === undefined ? '5' : '0', mode));
    if (data !== undefined) parts.push(padded(data));
  };
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const rel = relative(folder, full).split(sep).join('/');
      const stat = statSync(full);
      if (stat.isDirectory()) { add(`${rel}/`, undefined, 0o755); walk(full); } else if (stat.isFile()) add(rel, readFileSync(full), stat.mode & 0o111 ? 0o755 : 0o644);
    }
  };
  walk(folder);
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts));
}

/** Unpack a `.tar.gz` into a folder; returns how many files it wrote. Refuses one that unpacks to more than `maxBytes`. */
export function unpackTarGz(archive: Buffer, into: string, maxBytes: number = MAX_UNPACKED): number {
  let data: Buffer;
  try {
    data = gunzipSync(archive, { maxOutputLength: maxBytes });
  } catch (error) {
    if (error instanceof RangeError || (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE')) {
      throw new Error(`the archive unpacks to more than ${String(Math.round(maxBytes / 1024 / 1024))} MB`, { cause: error });
    }
    throw error;
  }
  const root = resolve(into);
  mkdirSync(root, { recursive: true });
  let at = 0;
  let files = 0;
  let longName: string | undefined;
  while (at + BLOCK <= data.length) {
    const block = data.subarray(at, at + BLOCK);
    if (block.every((byte) => byte === 0)) break;
    const field = (start: number, length: number): string => block.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1) || '0';
    const prefix = field(345, 155);
    const name = longName ?? (prefix === '' ? field(0, 100) : `${prefix}/${field(0, 100)}`);
    const body = data.subarray(at + BLOCK, at + BLOCK + size);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'x') {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      longName = path?.[1];
      continue;
    }
    if (type === 'g') continue;
    longName = undefined;
    const target = resolve(root, name);
    if (target !== root && !target.startsWith(root + sep)) throw new Error(`the archive has an entry outside its folder: ${name}`);
    if (type === '5') { mkdirSync(target, { recursive: true }); continue; }
    if (type !== '0' && type !== '7') throw new Error(`the archive has an entry of a kind not allowed here (${type}): ${name}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
    const mode = parseInt(field(100, 8).trim() || '644', 8);
    if (mode & 0o111) chmodSync(target, 0o755);
    files += 1;
  }
  return files;
}
