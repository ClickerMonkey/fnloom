/**
 * The fonts every render uses, and only these, so an export looks the same on every machine: Inter (OFL) for the
 * modern theme, diagrams and charts, carried in the bundle (`inter.gen.ts`), beside the fonts the Typst compiler
 * carries (Libertinus Serif, New Computer Modern and its maths, DejaVu Sans Mono). System fonts are never loaded.
 * resvg reads fonts from files only, so they are written once to a folder of their own under the system's temp folder.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTER_TTF } from './inter.gen.ts';

/** The family name diagrams, charts and the modern theme are set in. */
export const SANS = 'Inter';

let loaded: Buffer[] | undefined;
let files: string[] | undefined;

/** Inter's files, decoded once. */
export function sansFonts(): Buffer[] {
  loaded ??= Object.values(INTER_TTF).map((text) => Buffer.from(text, 'base64'));
  return loaded;
}

/** Inter's files on disk (named by their content, so a stale copy is never used), written on first use. */
export function sansFontFiles(): string[] {
  if (files !== undefined) { return files; }
  const folder = join(tmpdir(), 'fnloom-artifacts-fonts');
  mkdirSync(folder, { recursive: true });
  files = sansFonts().map((bytes) => {
    const file = join(folder, `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.ttf`);
    if (!existsSync(file)) { writeFileSync(file, bytes); }
    return file;
  });
  return files;
}
