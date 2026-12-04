/**
 * Fn names as a model gives them to `hub/fns_search`'s `names`, read back as the fns they mean. A model knows a fn's
 * name in several spellings: its tools' (`hub__make_llm`, or a cut one only the registry reads), the qualified one it
 * read in a prompt or a guide (`hub/make_llm`), or only the part after the system, guessed or half remembered
 * (`make_llm`). Each is looked up rather than refused: the last in every system the hub knows, so it finds that name
 * wherever it is. A name that means no fn comes back as given, for the page's `missing`.
 */
import { FN_LOCAL_NAME_PATTERN, fnOfModelNameByRule, QualifiedName, qualify, type ModelFnNameRegistry, type SystemName } from '@fnloom/core';
import type { HubStore } from '../store/index.ts';
import { allRows } from '../store/rows.ts';

/** Quotes, brackets and sentence marks a model may leave around a name. */
const NAME_EDGES = /^[`'"([{<]+|[`'")\]}>,;:.?!]+$/g;

/**
 * The fns a name may mean by its spelling alone: a qualified name as it is, the tools' spelling read back by the rule,
 * and a bare local name in each of `systems`. None for what can't be a fn's name.
 */
export function fnNameCandidates(given: string, systems: readonly SystemName[]): QualifiedName[] {
  const name = given.trim().replace(NAME_EDGES, '');
  if (name === '' || /\s/.test(name)) return [];
  const qualified = QualifiedName.safeParse(name);
  if (qualified.success) return [qualified.data];
  const ruled = fnOfModelNameByRule(name);
  if (ruled !== undefined) return [ruled];
  return FN_LOCAL_NAME_PATTERN.test(name) ? systems.map((system) => qualify(system, name)) : [];
}

/** What reading names back needs: the hub's tables, the systems it knows, and its model-name registry (cut names). */
export interface FnNamesDeps {
  readonly store: HubStore;
  readonly systems: readonly SystemName[];
  readonly registry: Pick<ModelFnNameRegistry, 'fnsOf'>;
}

/** The names read back: the fns they mean (in the order given, each once), and the names that mean none, as given. */
export interface ReadFnNames {
  readonly names: QualifiedName[];
  readonly unknown: string[];
}

/** Read the names a model gave back as fns the hub has (in `fnFacts`), whatever spelling each came in. */
export async function resolveFnNames(deps: FnNamesDeps, given: readonly string[]): Promise<ReadFnNames> {
  const cut = await deps.registry.fnsOf(given.map((name) => name.trim()));
  const candidates = new Map(given.map((name) => {
    const known = cut.get(name.trim());
    return [name, known === undefined ? fnNameCandidates(name, deps.systems) : [known]] as const;
  }));
  const all = [...new Set([...candidates.values()].flat())];
  const facts = all.length === 0 ? [] : await allRows(deps.store.table('fnFacts'), { where: { fn: { in: all } } });
  const existing = new Set<string>(facts.map((row) => row.fn));
  const names = new Set<QualifiedName>();
  const unknown: string[] = [];
  for (const [name, fns] of candidates) {
    const found = fns.filter((fn) => existing.has(fn));
    if (found.length === 0) unknown.push(name);
    for (const fn of found) names.add(fn);
  }
  return { names: [...names], unknown };
}
