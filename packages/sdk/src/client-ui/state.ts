/**
 * `@fnloom/sdk/client-ui/state`: the plain TypeScript half of `@fnloom/sdk/client-ui`, with no Vue single-file
 * components, so code that runs outside a Vite build (the web app's mock hub and scripts under tsx, a page's pure
 * logic) imports it: the page state helpers, the page host and app parts readers, and the remote-service form logic.
 */
export { Loaded, Task, type Outcome } from './loaded.ts';
export { checkForm, checkPaths, isSuperseded, Problem, problemText, type FieldProblems, type PathProblems } from './problems.ts';
export { draftFields } from './draft.ts';
export { plainClick, useAppParts, useParts, usePageHost } from './host.ts';
export {
  AUTH_WORDS, PER_WORDS, authCandidate, authDraft, authSummary, checkConfig, instanceNameOf, keptPaths, numberOr, recordOf, rowsOf, textOr, valueAt, withValueAt, withoutKept,
  type AuthDraft, type AuthSecret, type CheckedConfig, type PairRow, type RemoteAuthKind,
} from './remote-config.ts';
export type { ServiceRow, StatusLook } from './service-rows.ts';
