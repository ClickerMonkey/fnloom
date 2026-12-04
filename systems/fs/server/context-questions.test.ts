/**
 * fs's context as questions: every item, in the contract and in the context
 * folder (the hand-written files and the generated authoring guide), is the answer to one question. Each must say its
 * `question`, its `when` and its `lastModified`, and a question with more than one `?` is taken to ask several, so it
 * fails: split the item into one item per question.
 */
import { fileURLToPath } from 'node:url';
import { checkContextFolder } from '@fnloom/build';
import { qualify } from '@fnloom/core';
import { hub } from '@fnloom/sdk';
import { describe, expect, it } from 'vitest';
import { fs } from '../shared/index.ts';

/** fs's context folder. */
const CONTEXT = fileURLToPath(new URL('../context', import.meta.url));

/** What is wrong with an item's question metadata (none when it is one question with its `when` and `lastModified`). */
export function questionProblems(item: { readonly question?: string | undefined; readonly when?: string | undefined; readonly lastModified?: number | undefined }): string[] {
  const problems: string[] = [];
  const question = item.question?.trim();
  if (question === undefined || question === '') { problems.push('no question'); }
  else {
    const marks = question.split('?').length - 1;
    if (marks > 1) { problems.push(`more than one question (${String(marks)} "?"): split it into one item per question`); }
    if (!question.endsWith('?')) { problems.push('the question does not end with "?"'); }
  }
  if (item.when === undefined || item.when.trim() === '') { problems.push('no when'); }
  if (item.lastModified === undefined || !Number.isFinite(item.lastModified)) { problems.push('no lastModified'); }
  return problems;
}

describe('questionProblems', () => {
  it('passes one question with its when and lastModified, and names each missing or doubled part', () => {
    expect(questionProblems({ question: 'How do I read a file?', when: 'When reading.', lastModified: 1 })).toEqual([]);
    expect(questionProblems({ when: 'When reading.', lastModified: 1 })).toEqual(['no question']);
    expect(questionProblems({ question: 'What is a root? How do I list one?', when: 'When.', lastModified: 1 })[0]).toMatch(/more than one question/);
    expect(questionProblems({ question: 'Reading files', when: 'When.', lastModified: 1 })).toEqual(['the question does not end with "?"']);
    expect(questionProblems({ question: 'How?' })).toEqual(['no when', 'no lastModified']);
  });
});

describe('fs context as questions', () => {
  it('gives every context item of the contract one question, a when and a lastModified', () => {
    const problems = Object.entries(fs.defs.context).flatMap(([name, def]) => questionProblems(def).map((problem) => `fs/${name}: ${problem}`));
    expect(problems).toEqual([]);
  });

  // reads every file of the folder (the authoring guide is large); slow on a loaded machine
  it('gives every file of the context folder one question, a when and a lastModified, and every link checks out', { timeout: 30_000 }, async () => {
    const checked = await checkContextFolder(CONTEXT, {
      system: 'fs',
      fns: new Set([...Object.keys(fs.defs.fns).map((name) => qualify('fs', name)), ...Object.keys(hub.defs.fns).map((name) => qualify('hub', name))]),
      context: new Set(Object.keys(fs.defs.context).map((name) => qualify('fs', name))),
    });
    expect(checked.problems).toEqual([]);
    const problems = checked.files.flatMap((file) => questionProblems(file.header).map((problem) => `${file.file}: ${problem}`));
    expect(problems).toEqual([]);
    // the hand-written items say who asks; the generated guide says it on every item
    expect(checked.files.filter((file) => file.header.askedBy === undefined).map((file) => file.file)).toEqual([]);
  });

  it('keeps no two items on the same question', async () => {
    const { files } = await checkContextFolder(CONTEXT, { system: 'fs', fns: new Set(), context: new Set() });
    const questions = [...files.map((file) => file.header.question), ...Object.values(fs.defs.context).map((def) => def.question)].map((question) => question?.toLowerCase());
    expect(questions.filter((question, index) => questions.indexOf(question) !== index)).toEqual([]);
  });
});
