/**
 * The callers of a fn's view, made once from the one hub client: finding the fn (its description, kind and
 * signature) by a search in the hub's database, its facts (mode, types read and written, cost, run times) and pages
 * of its examples; and saved llm fns (read, try, save, remove, run) with any agent run's transcript. Open to every signed-in person, for the fns they may see. Stores receive only the callers they use.
 */
import type { Hub } from '../api/client.ts';

/** Make the fn view's callers. */
export function fnsApi(hub: Hub) {
  return {
    searchFns: hub.caller('searchFns', { cache: { ttl: 30_000 }, dedupe: true }),
    fnFacts: hub.caller('fnFacts', { dedupe: true }),
    fnExamples: hub.caller('fnExamples', { dedupe: true }),
    fnsOfModelNames: hub.caller('fnsOfModelNames', { dedupe: true }),
    // saved llm fns: read one, dry-run, save, remove, run with args, and a run's transcript
    llmFnGet: hub.caller('llmFnGet', { dedupe: true }),
    llmFnTry: hub.caller('llmFnTry'),
    llmFnSave: hub.caller('llmFnSave'),
    llmFnRemove: hub.caller('llmFnRemove'),
    llmFnRun: hub.caller('llmFnRun'),
    runTranscript: hub.caller('runTranscript'),
    // the model categories everyone may pick from (names, what each is for, its models), and the fns the person saved
    modelCategoryList: hub.caller('modelCategoryList', { dedupe: true }),
    myFns: hub.caller('myFns', { dedupe: true }),
  };
}

/** The fn view's callers. */
export type FnsApi = ReturnType<typeof fnsApi>;
