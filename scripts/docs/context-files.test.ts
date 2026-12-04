import { CONTEXT_BODY_REFERENCE } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { contextFiles } from './context-files.ts';
import { AUTHORING_GROUPS } from './context-graph.ts';
import { OUTLINE } from './outline.ts';
import { guideParts } from './parts.ts';

/** A guide with every topic of the real outline, the first with an API reference under it. */
const GUIDE = OUTLINE.map((topic, index) => `## ${index + 1}. ${topic.title}\n\nAbout ${topic.id}.${index === 0 ? '\n\n### Reference: start here\n\n#### `x`\n\nAn export.' : ''}`).join('\n\n');

/** A header's key and the qualified names it links to. */
function linksOf(text: string): { key: string; links: string[] } {
  const key = /^key: "([^"]+)"$/m.exec(text)?.[1] ?? '';
  const header = text.slice(0, text.indexOf('\n---', 4));
  const links = [...header.matchAll(/"(fs\/[^"]+)"/g)].map((match) => match[1] ?? '');
  const body = [...text.matchAll(CONTEXT_BODY_REFERENCE)].map((match) => match[2] ?? '');
  return { key: `fs/${key}`, links: [...links, ...body] };
}

describe('the authoring guide as a context folder', () => {
  const files = contextFiles(guideParts(GUIDE, OUTLINE));

  it('starts with a shallow index whose choices are the topic groups, each worded as a decision', () => {
    const index = files[0]?.text ?? '';
    expect(files[0]?.path).toBe('index.md');
    expect([...index.matchAll(/^ {2}- to: /gm)]).toHaveLength(AUTHORING_GROUPS.length);
    expect([...index.matchAll(/^ {4}when: "Pick this/gm)]).toHaveLength(AUTHORING_GROUPS.length);
    expect(index).toContain('fn:fs/install_system');
  });

  it('gives every part a stable key, a summary, its group as parent and the fns it is written with; a reference brings none', () => {
    const fns = files.find((file) => file.path === 'parts/fns.md')?.text ?? '';
    expect(fns).toContain('key: "authoring.fns"');
    expect(fns).toContain('parent: "fs/authoring.topics.fns"');
    expect(fns).toContain('fns: ["fs/read", "fs/write", "fs/edit", "fs/bash"]');
    expect(files.find((file) => file.path === 'parts/packaging.md')?.text).toContain('"fs/install_system"');
    const reference = files.find((file) => file.path === 'parts/start.reference.md')?.text ?? '';
    expect(reference).toContain('suggest: "none"');
    expect(reference).not.toContain('fns:');
    expect(files.find((file) => file.path === 'parts/start.md')?.text).toContain('to: "fs/authoring.start.reference"');
  });

  // ordinary requests found these guides before the fns they needed
  it('marks every piece as developer material, so a search ranks it below what an ordinary request needs', () => {
    expect(files.filter((file) => !file.text.includes('niche: "developer"')).map((file) => file.path)).toEqual([]);
  });

  it('links only to items it writes, apart from the fs fns it brings', () => {
    const keys = new Set(files.map((file) => linksOf(file.text).key));
    const broken = files.flatMap((file) => linksOf(file.text).links.filter((link) => !keys.has(link) && !/^fs\/(read|write|edit|bash|install_system|system_status)$/.test(link)).map((link) => `${file.path} → ${link}`));
    expect(broken).toEqual([]);
    expect(keys.size).toBe(files.length);
  });
});

describe('every item as one question', () => {
  /** The real outline's guide, its store part with two question sections and a section that is no question. */
  const guide = OUTLINE.map((topic, index) => `## ${index + 1}. ${topic.title}\n\nAbout ${topic.id}.${topic.id === 'store' ? '\n\n### How do I declare a store in a system\'s contract?\n\nWith store().\n\n### Not a question\n\nStays.\n\n### Where does a system\'s store live?\n\nWhere the admin says.' : ''}`).join('\n\n');
  const files = contextFiles(guideParts(guide, OUTLINE), { today: '2026-11-28' });
  const scalar = (text: string, name: string) => new RegExp(`^${name}: "([^"]*)"$`, 'm').exec(text)?.[1];

  it('gives every item one question ending with its only "?", a when, askedBy system and the day it last changed', () => {
    for (const file of files) {
      const question = scalar(file.text, 'question') ?? '';
      expect(question.endsWith('?') && question.indexOf('?') === question.length - 1, `${file.path}: ${question}`).toBe(true);
      expect(scalar(file.text, 'when'), file.path).toMatch(/^(When|Only when) /);
      expect(scalar(file.text, 'askedBy'), file.path).toBe('system');
      expect(scalar(file.text, 'lastModified'), file.path).toBe('2026-11-28');
    }
  });

  it('writes a section whose heading is a question as an item of its own under its part, chained in order', () => {
    const part = files.find((file) => file.path === 'parts/store.md')?.text ?? '';
    const declare = files.find((file) => file.path === 'parts/store/declare.md')?.text ?? '';
    expect(scalar(declare, 'question')).toBe('How do I declare a store in a system\'s contract?');
    expect(declare).toContain('parent: "fs/authoring.store"');
    expect(declare).toContain('next: "fs/authoring.store.placement"');
    expect(declare).toContain('With store().');
    expect(part).toContain('to: "fs/authoring.store.declare"');
    expect(part).toContain('[Where does a system\'s store live?](context:fs/authoring.store.placement)');
    // what is no question stays in the part
    expect(part).toContain('### Not a question\n\nStays.');
    expect(part).not.toContain('With store().');
  });

  it('keeps the day an item last changed while its file is the same, and dates a changed one today', () => {
    const before = new Map(files.map((file) => [file.path, file.text.replace('lastModified: "2026-11-28"', 'lastModified: "2026-10-01"')]));
    const again = contextFiles(guideParts(guide, OUTLINE), { today: '2026-11-28', previous: (path) => before.get(path) });
    expect(scalar(again.find((file) => file.path === 'parts/fns.md')?.text ?? '', 'lastModified')).toBe('2026-10-01');
    const edited = new Map([...before].map(([path, text]) => [path, path === 'parts/fns.md' ? text.replace('About fns.', 'About fns, before.') : text]));
    const changed = contextFiles(guideParts(guide, OUTLINE), { today: '2026-11-28', previous: (path) => edited.get(path) });
    expect(scalar(changed.find((file) => file.path === 'parts/fns.md')?.text ?? '', 'lastModified')).toBe('2026-11-28');
  });

  it('refuses a question section the words do not know', () => {
    const unknown = guide.replace('### Where does a system\'s store live?', '### Is this asked anywhere?');
    expect(() => contextFiles(guideParts(unknown, OUTLINE))).toThrow(/QUESTION_WORDS has no words/);
  });
});

describe('a part over the item budget', () => {
  it('is cut into pieces under it, each a choice of the part and linked to the next', () => {
    const big = Array.from({ length: 12 }, (_, n) => `### Section ${String(n + 1)}\n\n${'Words. '.repeat(600)}`).join('\n\n');
    const guide = OUTLINE.map((topic, index) => `## ${index + 1}. ${topic.title}\n\nAbout ${topic.id}.${topic.id === 'hub' ? `\n\n${big}` : ''}`).join('\n\n');
    const files = contextFiles(guideParts(guide, OUTLINE));
    const part = files.find((file) => file.path === 'parts/hub.md')?.text ?? '';
    const pieces = files.filter((file) => file.path.startsWith('parts/hub/'));
    expect(pieces.length).toBeGreaterThan(1);
    expect(part).toContain(`This part is in ${String(pieces.length)} pieces`);
    expect([...part.matchAll(/^ {2}- to: "fs\/authoring\.hub\./gm)]).toHaveLength(pieces.length);
    expect(pieces[0]?.text).toContain('parent: "fs/authoring.hub"');
    expect(pieces[0]?.text).toContain('next: "fs/authoring.hub.');
    expect(pieces.every((file) => file.text.length <= 25_000)).toBe(true);
  });
});
