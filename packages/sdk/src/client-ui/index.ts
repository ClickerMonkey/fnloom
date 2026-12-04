/**
 * `@fnloom/sdk/client-ui`: parts a system's pages share, drawn with the app's own components (`host.components`) so
 * they read like the hub's own pages. Bundled into each system's client build (unlike `@fnloom/sdk`, which the chat
 * shares), so import only what a page draws. Code that runs outside a Vite build imports `@fnloom/sdk/client-ui/state`
 * (no single-file components).
 *
 * - State: `Loaded` (one thing fetched), `Task` (something done), `problemText` (a failed call in one sentence),
 *   `checkPaths` (a schema's issues by field path) and `draftFields` (a form's draft, each field a ref).
 * - The page host and the app's parts for parts under a page: `usePageHost`, `useAppParts`, `useParts`, `plainClick`.
 * - Remote services (the mcp and api systems' admin pages): the sign-in draft and the kept secrets (`remote-config`),
 *   `RemoteAuthFields`, `PairRowsEditor`, `InstanceNameField`, `AddServiceDialog` and `ServiceRows`.
 */
// the plain TypeScript half, also `@fnloom/sdk/client-ui/state` for code outside a Vite build
export * from './state.ts';
export { default as RemoteAuthFields } from './RemoteAuthFields.vue';
export { default as PairRowsEditor } from './PairRowsEditor.vue';
export { default as InstanceNameField } from './InstanceNameField.vue';
export { default as AddServiceDialog } from './AddServiceDialog.vue';
export { default as ServiceRows } from './ServiceRows.vue';
