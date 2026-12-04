/**
 * The My fns page's words: what kind of fn each saved one is, in a person's words (an llm fn, a code fn, an api fn, a
 * query, a form), whether the web has a page to edit it on (only llm fns have one), and the list narrowed by words.
 */
import { LLM_FN_KIND, VISIBILITY_LABELS, type MyFn } from '@fnloom/core';

/** The saved fn kinds with a name people use; any other shows its kind's own name. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  [LLM_FN_KIND]: 'llm fn',
  'code/program': 'code fn',
  'api/request': 'api fn',
  'database/query': 'query',
  'input/form': 'form',
};

/** A saved fn's kind in words: `llm fn`, `code fn`, `api fn`, or its kind's name. */
export function kindWords(kind: string): string {
  return KIND_WORDS[kind] ?? kind;
}

/** Whether a saved fn is edited on its own web page (an llm fn's editor); the others are changed by asking in the chat. */
export function editsOnPage(fn: Pick<MyFn, 'kind'>): boolean {
  return fn.kind === LLM_FN_KIND;
}

/** Who may use it, in words. */
export function visibilityWords(fn: Pick<MyFn, 'visibility'>): string {
  return VISIBILITY_LABELS[fn.visibility];
}

/** The saved fns whose name, description or kind has every word typed (any case). */
export function matchingFns(fns: readonly MyFn[], text: string): readonly MyFn[] {
  const words = text.toLowerCase().split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) { return fns; }
  return fns.filter((fn) => {
    const hay = `${fn.name} ${fn.description} ${kindWords(fn.kind)}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}
