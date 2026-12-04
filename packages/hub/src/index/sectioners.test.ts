import { ResourceUri, SectionKey, type ConvertedVersion, type ResourceStat } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { versionText } from '@aeye/resources/versions';
import { globToRegExp, hubSectioners, matchScore, shapeSections, TABLE_SECTION_ROWS, type Sectioner } from './sectioners.ts';
import { breadcrumb, shapeMarkdown, withBreadcrumb, type SectionShape } from './section-shape.ts';

const stat = (uri: string, extra: Partial<ResourceStat> = {}): ResourceStat => ({ uri: ResourceUri.parse(uri), name: uri.split('/').at(-1) ?? uri, type: 'file', version: 'v1', ...extra });

/** Only sections with nothing in them merge: the structure as written. */
const AS_WRITTEN: SectionShape = { minChars: 0, maxChars: 100_000 };

function sectioner(local: string, shape?: SectionShape): Sectioner {
  const found = hubSectioners(shape).find((s) => s.name === `hub/${local}`);
  if (found === undefined) { throw new Error(`no hub/${local}`); }
  return found;
}

/** Each section's key and its text (as written unless a shape is given). */
function cut(local: string, text: string, uri = 'file:///a.md', shape: SectionShape = AS_WRITTEN) {
  return sectioner(local, shape).sections({ text, stat: stat(uri) }).map((s) => [s.key, text.slice(s.start, s.end)]);
}

/** A handbook with title-only headings, a one-line section and an empty heading at the end. */
const HANDBOOK = [
  '# Payroll Handbook', '', '## Getting paid', '', '### Pay schedule', '',
  'Employees are paid every other Friday by direct deposit. When a payday falls on a bank holiday, pay arrives on the last business day before it. Pay stubs are available in the portal the morning of payday.',
  '', '### Direct deposit', '',
  'Set up or change your bank account in the portal under Profile, then Banking. Changes made before Wednesday at noon apply to that week\'s payday; later changes apply to the next one.',
  '', '### Questions', '', 'Email payroll.', '', '## Overtime', '', '### Who qualifies', '',
  'Hourly employees earn overtime for hours over 40 in a work week. Salaried staff do not earn overtime unless their offer letter says otherwise.',
  '', '### Rates', '', 'Overtime is paid at one and a half times the regular rate. Holiday hours worked are paid at double time, and they do not count toward the 40 hours.',
  '', '## Contacts', '',
].join('\n');

describe('shaped sections (no title-only or uselessly small sections)', () => {
  it('folds a heading with nothing under it into its first subsection', () => {
    const text = '# Guide\n## Setup\n### Install\nRun the installer and follow the prompts.\n';
    expect(cut('headings', text)).toEqual([['Guide > Setup > Install', text]]);
  });

  it('merges small sections into their closest relatives, covering the text', () => {
    const sections = sectioner('headings', { minChars: 200, maxChars: 4_000 }).sections({ text: HANDBOOK, stat: stat('file:///handbook.md') });
    expect(sections.map((s) => s.key)).toEqual(['Payroll Handbook > Getting paid', 'Payroll Handbook > Overtime']);
    expect(sections.map((s) => HANDBOOK.slice(s.start, s.end)).join('')).toBe(HANDBOOK);
    expect(HANDBOOK.slice(sections[0]?.start, sections[0]?.end)).toContain('Email payroll.');
    expect(HANDBOOK.slice(sections[1]?.start, sections[1]?.end).trimEnd().endsWith('## Contacts')).toBe(true);
    // a smaller minimum keeps the real sections; the one-liner joins its sibling, the empty heading the one before it
    expect(cut('headings', HANDBOOK, 'file:///handbook.md', { minChars: 20, maxChars: 4_000 }).map(([key]) => key)).toEqual([
      'Payroll Handbook > Getting paid > Pay schedule', 'Payroll Handbook > Getting paid', 'Payroll Handbook > Overtime > Who qualifies', 'Payroll Handbook > Overtime > Rates',
    ]);
  });

  it('splits a long section on paragraphs (never in a fence), every piece keeping its headings', () => {
    const body = [1, 2, 3, 4, 5].map((n) => `Paragraph ${n} ${'words '.repeat(40).trim()}.`);
    body.splice(2, 0, '```\none\n\ntwo\n```');
    const text = `# Manual\n\n## Long part\n\n${body.join('\n\n')}\n`;
    const pieces = shapeMarkdown(text, { minChars: 50, maxChars: 600 });
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.map((p) => text.slice(p.start, p.end)).join('')).toBe(text);
    for (const piece of pieces) {
      expect(piece.path).toEqual(['Manual', 'Long part']);
      expect((text.slice(piece.start, piece.end).match(/```/g) ?? []).length % 2).toBe(0);
    }
  });

  it('merges a short import preamble and a run of one-line declarations, and short paragraphs', () => {
    const code = "import x from 'x';\n\nexport const A = 1;\nexport const B = 2;\n\nexport function read(): number {\n  // reads the value from the store, checking that it is there first\n  return x.read();\n}\n";
    expect(cut('symbols', code, 'file:///a.ts', { minChars: 40, maxChars: 4_000 }).map(([key]) => key)).toEqual(['A, B', 'read']);
    expect(cut('paragraphs', 'Short.\n\nAlso short.\n\nA much longer paragraph that says enough to stand on its own.\n', 'file:///a.txt', { minChars: 30, maxChars: 4_000 }).map(([key]) => key))
      .toEqual(['Short.']);
  });

  it('merges a system sectioner\'s small sections the same way', () => {
    const text = 'one\ntwo two two two two two two two two\n';
    const sections = shapeSections([
      { key: SectionKey.parse('a'), path: ['a'], title: 'a', start: 0, end: 4 },
      { key: SectionKey.parse('b'), path: ['b'], title: 'b', start: 4, end: text.length },
    ], text, { minChars: 10, maxChars: 4_000 });
    expect(sections.map((s) => [s.key, s.start, s.end])).toEqual([['(root)', 0, text.length]]);
  });

  it('gives breadcrumbs led by the document name', () => {
    expect(breadcrumb(['Overtime', 'Rates'], 'Payroll Handbook')).toBe('Payroll Handbook > Overtime > Rates');
    expect(withBreadcrumb('Paid at 1.5x.', ['Payroll Handbook', 'Rates'], 'Payroll Handbook')).toBe('Payroll Handbook > Rates\n\nPaid at 1.5x.');
  });
});

describe('the hub sectioners', () => {
  it('cuts markdown by heading path, keeping the preamble and ignoring headings in code fences', () => {
    const text = 'intro\n# Guide\nhello\n```\n# not a heading\n```\n## Usage\nrun it\n# Guide\nagain\n';
    expect(cut('headings', text)).toEqual([
      ['(root)', 'intro\n'],
      ['Guide', '# Guide\nhello\n```\n# not a heading\n```\n'],
      ['Guide > Usage', '## Usage\nrun it\n'],
      ['Guide ~2', '# Guide\nagain\n'],
    ]);
  });

  it('keys survive content moving', () => {
    const before = cut('headings', '# A\none\n# B\ntwo\n').map(([key]) => key);
    const after = cut('headings', 'new intro\n# B\ntwo, longer\n# A\none\n').map(([key]) => key);
    expect(after).toEqual(['(root)', ...before.slice().reverse()]);
  });

  it('cuts code at top-level symbols', () => {
    const text = "import x from 'x';\n\nexport function read() {\n  return 1;\n}\nclass Store {}\nexport const LIMIT = 3;\n";
    expect(cut('symbols', text, 'file:///a.ts').map(([key]) => key)).toEqual(['(root)', 'read', 'Store', 'LIMIT']);
  });

  it('cuts pages, paragraphs and the whole', () => {
    expect(cut('pages', 'one\ftwo')).toEqual([['Page 1', 'one'], ['Page 2', 'two']]);
    expect(cut('paragraphs', 'First one here.\nStill first.\n\nSecond.\n')).toEqual([['First one here. Still first.', 'First one here.\nStill first.'], ['Second.', 'Second.']]);
    expect(cut('paragraphs', '')).toEqual([['(root)', '']]);
    expect(cut('whole', 'all of it')).toEqual([['(root)', 'all of it']]);
  });
});

describe('matching sectioners to resources', () => {
  it('turns globs into patterns over URIs', () => {
    expect(globToRegExp('**/*.{ts,md}').test('file:///repo/src/a.ts')).toBe(true);
    expect(globToRegExp('**/*.{ts,md}').test('file:///repo/src/a.tsx')).toBe(false);
    expect(globToRegExp('docs/*.md').test('file:///repo/docs/a.md')).toBe(true);
    expect(globToRegExp('docs/*.md').test('file:///repo/docs/deep/a.md')).toBe(false);
    expect(globToRegExp('a?.txt').test('file:///ab.txt')).toBe(true);
  });

  it('scores a match by how much it pins down', () => {
    const md = stat('file:///a.md', { format: 'markdown', mime: 'text/markdown' });
    expect(matchScore({}, md)).toBe(0);
    expect(matchScore({ format: 'markdown' }, md)).toBe(1);
    expect(matchScore({ format: 'markdown', mime: 'text/markdown', glob: '*.md' }, md)).toBe(3);
    expect(matchScore({ format: 'pdf' }, md)).toBeUndefined();
    expect(matchScore({ mime: 'text/plain' }, md)).toBeUndefined();
    expect(matchScore({ glob: '*.txt' }, md)).toBeUndefined();
  });
});

describe('sectioning forms', () => {
  const tableVersion = (rows: number): ConvertedVersion => ({
    kind: 'table', converter: 'test', from: 'excel',
    tables: [
      { name: 'Sales', sheetName: 'Sales', sheetIndex: 0, headers: ['region', 'total'], rows: [['north', '1'], ['south', '2']] },
      { name: 'Stock', sheetName: 'Stock', sheetIndex: 1, headers: ['item', 'count'], rows: Array.from({ length: rows }, (_, i) => [`item ${i + 1}`, String(i)]) },
    ],
  });

  it('gives a two-sheet workbook one section per table', () => {
    const version = tableVersion(3);
    const text = versionText(version);
    const sections = sectioner('tables').sections({ text, stat: stat('file:///book.xlsx', { format: 'excel' }), form: 'table', version });
    expect(sections.map((s) => [s.key, s.form])).toEqual([['Sales', 'table'], ['Stock', 'table']]);
    expect(text.slice(sections[1]?.start, sections[1]?.end)).toContain('item 3');
  });

  it('splits a large table into row groups with the header repeated in each', () => {
    const version = tableVersion(TABLE_SECTION_ROWS + 5);
    const text = versionText(version);
    const sections = sectioner('tables').sections({ text, stat: stat('file:///book.xlsx', { format: 'excel' }), form: 'table', version });
    expect(sections.map((s) => s.key)).toEqual(['Sales', `Stock > rows 1-${TABLE_SECTION_ROWS}`, `Stock > rows ${TABLE_SECTION_ROWS + 1}-${2 * TABLE_SECTION_ROWS}`]);
    const second = sections[2];
    expect(second?.embedText).toContain('| item | count |');
    expect(second?.embedText).toContain(`item ${TABLE_SECTION_ROWS + 5}`);
    expect(text.slice(second?.start, second?.end).startsWith(`| item ${TABLE_SECTION_ROWS + 1} |`)).toBe(true);
  });

  it('cuts a table form it was not given the version of as one whole section', () => {
    expect(sectioner('tables').sections({ text: 'a,b', stat: stat('file:///t.csv'), form: 'table' }).map((s) => s.key)).toEqual(['(root)']);
  });

  it('matches by the form a resource is read in', () => {
    const page = stat('https://site.dev/a', { format: 'html' });
    expect(matchScore({ format: 'markdown' }, page)).toBeUndefined();
    expect(matchScore({ format: 'markdown' }, page, 'markdown')).toBe(1);
    expect(matchScore({ format: 'html' }, page, 'markdown')).toBe(1);
    expect(matchScore({ form: 'table' }, page, 'markdown')).toBeUndefined();
    expect(matchScore({ form: 'table' }, stat('file:///b.xlsx', { format: 'excel' }), 'table')).toBe(1);
  });

  it('marks sections with the form they are of', () => {
    expect(sectioner('headings').sections({ text: '# A\nb\n', stat: stat('https://site.dev/a', { format: 'html' }), form: 'markdown' })[0]?.form).toBe('markdown');
    expect(sectioner('headings').sections({ text: '# A\nb\n', stat: stat('file:///a.md') })[0]?.form).toBeUndefined();
  });
});
