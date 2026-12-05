/**
 * Context source rules, as the browser and the hub both apply them: paths, file families, name patterns, folders
 * included and excluded (an excluded folder rules out everything under it), hidden files and sizes; schedules.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOURCE_RULES, extensionOf, fileFamilyOf, globMatches, normalSourcePath, parentDirs, ruledOutBy, scheduleMinutes, SourceRules, underDir,
} from './context-sources.ts';

describe('paths', () => {
  it('are made plain, and never climb out', () => {
    expect(normalSourcePath('./docs\\a//b.md')).toBe('docs/a/b.md');
    expect(normalSourcePath('/x/./y')).toBe('x/y');
    expect(normalSourcePath('../etc/passwd')).toBeUndefined();
    expect(normalSourcePath('a/../../b')).toBeUndefined();
    expect(normalSourcePath('')).toBeUndefined();
    expect(parentDirs('a/b/c.md')).toEqual(['a', 'a/b']);
    expect(underDir('docs/a.md', 'docs')).toBe(true);
    expect(underDir('docs', 'docs/')).toBe(true);
    expect(underDir('docs2/a.md', 'docs')).toBe(false);
  });

  it('have extensions and families', () => {
    expect(extensionOf('a/B.PDF')).toBe('.pdf');
    expect(extensionOf('a/.env')).toBe('');
    expect(extensionOf('Makefile')).toBe('');
    expect(fileFamilyOf('x/report.docx')).toBe('documents');
    expect(fileFamilyOf('notes.md')).toBe('text');
    expect(fileFamilyOf('main.ts')).toBe('code');
    expect(fileFamilyOf('thing.bin')).toBeUndefined();
  });
});

describe('name patterns', () => {
  it('match a name anywhere, or a path from the top', () => {
    expect(globMatches('*.tmp', 'a/b/c.tmp')).toBe(true);
    expect(globMatches('draft-?.md', 'x/draft-1.md')).toBe(true);
    expect(globMatches('docs/**/*.md', 'docs/a/b/c.md')).toBe(true);
    expect(globMatches('docs/**/*.md', 'docs/c.md')).toBe(true);
    expect(globMatches('docs/*.md', 'docs/a/c.md')).toBe(false);
    expect(globMatches('*.{md,txt}', 'n.TXT')).toBe(true);
    expect(globMatches('node_modules/**', 'node_modules/x/y.js')).toBe(true);
  });
});

describe('the rules', () => {
  const rules = (more: Partial<SourceRules> = {}): SourceRules => SourceRules.parse({ ...DEFAULT_SOURCE_RULES, ...more });

  it('take documents and text by default', () => {
    expect(ruledOutBy({ path: 'a.pdf', size: 10 }, rules())).toBeUndefined();
    expect(ruledOutBy({ path: 'a.md', size: 10 }, rules())).toBeUndefined();
    expect(ruledOutBy({ path: 'a.png', size: 10 }, rules())).toBe('.png is not a chosen type');
    expect(ruledOutBy({ path: 'LICENSE', size: 10 }, rules())).toBe('no file type');
    expect(ruledOutBy({ path: 'a.ts', size: 10 }, rules({ types: ['code', '.md'] }))).toBeUndefined();
    expect(ruledOutBy({ path: 'a.md', size: 10 }, rules({ types: ['.md'] }))).toBeUndefined();
  });

  it('rule out everything under an excluded folder, and what is outside the included ones', () => {
    const r = rules({ dirsExclude: ['archive'], dirsInclude: ['docs'] });
    expect(ruledOutBy({ path: 'docs/archive.md', size: 1 }, r)).toBeUndefined();
    expect(ruledOutBy({ path: 'archive/old.md', size: 1 }, r)).toBe('under excluded folder archive');
    expect(ruledOutBy({ path: 'archive', dir: true, size: 0 }, r)).toBe('under excluded folder archive');
    expect(ruledOutBy({ path: 'src/a.md', size: 1 }, r)).toBe('outside the included folders');
    // a folder above an included one stays, so the walk can get there
    expect(ruledOutBy({ path: 'docs', dir: true, size: 0 }, rules({ dirsInclude: ['docs/policies'] }))).toBeUndefined();
  });

  it('skip hidden files, name patterns and large files', () => {
    expect(ruledOutBy({ path: '.git/HEAD.md', size: 1 }, rules())).toBe('hidden');
    expect(ruledOutBy({ path: '.notes/a.md', size: 1 }, rules({ hidden: true }))).toBeUndefined();
    expect(ruledOutBy({ path: 'a/draft.md', size: 1 }, rules({ exclude: ['draft*'] }))).toBe('matches draft*');
    expect(ruledOutBy({ path: 'a/b.md', size: 1 }, rules({ include: ['final-*'] }))).toBe('matches no include pattern');
    expect(ruledOutBy({ path: 'big.pdf', size: 60 * 1024 * 1024 }, rules())).toBe('larger than 50 MB');
  });
});

describe('schedules', () => {
  it('say their minutes', () => {
    expect(scheduleMinutes({ mode: 'manual' })).toBeUndefined();
    expect(scheduleMinutes({ mode: 'periodic', every: 'hourly' })).toBe(60);
    expect(scheduleMinutes({ mode: 'periodic', every: 'weekly' })).toBe(10_080);
    expect(scheduleMinutes({ mode: 'periodic', every: 'custom', minutes: 30 })).toBe(30);
    expect(scheduleMinutes({ mode: 'live', fallbackMinutes: 15 })).toBe(15);
  });
});
