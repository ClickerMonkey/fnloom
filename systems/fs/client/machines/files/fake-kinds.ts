/** What a fake file is, from its name alone (the real machine reads its bytes too), for the fake machine. */
import type { FileKind } from '../../../shared/files-page.ts';

const BY_EXTENSION: Readonly<Record<string, { kind: FileKind; mime: string; language?: string }>> = {
  ts: { kind: 'code', mime: 'text/plain', language: 'typescript' },
  md: { kind: 'markdown', mime: 'text/markdown', language: 'markdown' },
  csv: { kind: 'csv', mime: 'text/csv' },
  json: { kind: 'json', mime: 'application/json', language: 'json' },
  png: { kind: 'image', mime: 'image/png' },
  html: { kind: 'html', mime: 'text/html', language: 'html' },
  bin: { kind: 'binary', mime: 'application/octet-stream' },
};

export function kindFromName(name: string): { kind: FileKind; mime: string; language?: string } {
  return BY_EXTENSION[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? { kind: 'text', mime: 'text/plain' };
}
