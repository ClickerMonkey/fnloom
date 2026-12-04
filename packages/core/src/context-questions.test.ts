/**
 * The short answer a search hit for an answered question shows (`hitAnswer`): the first line of its content, a plan's
 * pick with the person's words after it, cut to `HIT_ANSWER_MAX`; nothing for an item with no question, no content
 * or a plan question still open.
 */
import { describe, expect, it } from 'vitest';
import { HIT_ANSWER_MAX, hitAnswer } from './context-questions.ts';

const item = (content: string | undefined) => ({ decl: { question: 'Which database?', content } });

describe('a question\'s answer on its search hit', () => {
  it('is the first line of what was decided', () => {
    expect(hitAnswer(item('\n  Postgres, for its JSON columns.  \nMore detail.'))).toBe('Postgres, for its JSON columns.');
  });

  it('is a plan\'s pick, with the person\'s words after it unless the options come next', () => {
    expect(hitAnswer(item('Picked: Postgres\nIt needs JSON columns.\nOptions:\n- Postgres\n- SQLite'))).toBe('Postgres — It needs JSON columns.');
    expect(hitAnswer(item('Picked: SQLite\nOptions:\n- Postgres\n- SQLite'))).toBe('SQLite');
    expect(hitAnswer(item('Picked: SQLite'))).toBe('SQLite');
  });

  it('is cut to a short line', () => {
    const answer = hitAnswer(item('x'.repeat(HIT_ANSWER_MAX + 50))) ?? '';
    expect(answer).toHaveLength(HIT_ANSWER_MAX);
    expect(answer.endsWith('…')).toBe(true);
  });

  it('is nothing without a question, content or an answer yet', () => {
    expect(hitAnswer({ decl: { content: 'Postgres' } })).toBeUndefined();
    expect(hitAnswer(item(undefined))).toBeUndefined();
    expect(hitAnswer(item(' \n \n'))).toBeUndefined();
    expect(hitAnswer({ ...item('Picked: Postgres'), status: 'pending_plan' })).toBeUndefined();
  });
});
