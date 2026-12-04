/**
 * A context file's header (`ContextFileHeader`): its lists default empty, its last change is read as a date, an ISO
 * time or ms since the epoch, an unknown key is refused, and with its body it becomes the item's declaration.
 */
import { describe, expect, it } from 'vitest';
import { ContextFileHeader, contextDeclOf } from './context-files.ts';

const header = (more: object = {}) => ContextFileHeader.parse({ key: 'guide', description: 'How it works.', summary: 'How it works.', ...more });

describe('a context file\'s header', () => {
  it('reads its last change as a day, a time with its offset, or ms', () => {
    expect(header({ lastModified: '2026-11-28' }).lastModified).toBe(Date.UTC(2026, 10, 28));
    expect(header({ lastModified: '2026-11-28T10:00:00+02:00' }).lastModified).toBe(Date.UTC(2026, 10, 28, 8));
    expect(header({ lastModified: 1_795_000_000_000 }).lastModified).toBe(1_795_000_000_000);
    expect(() => header({ lastModified: 'last week' })).toThrow();
  });

  it('fills its lists, refuses keys it doesn\'t know, and becomes a declaration with its body', () => {
    const read = header();
    expect(read).toMatchObject({ imports: [], fns: [], suggestFns: [], tags: [], suggest: 'both', visible: 'both' });
    expect(() => header({ colour: 'blue' })).toThrow();
    const decl = contextDeclOf(read, '# Guide\nRead me.');
    expect(decl).toMatchObject({ name: 'guide', content: '# Guide\nRead me.', summary: 'How it works.' });
    expect(decl).not.toHaveProperty('key');
  });
});
