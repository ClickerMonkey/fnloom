/**
 * What a `.vue` file is to plain TypeScript: a system's `tsc -b` (which `fs/install_system` and `harness system build`
 * run) builds the SDK project with it, and can't read the single-file components `@fnloom/sdk/client-ui` exports, so
 * without this its imports fail with TS2307. `vue-tsc` (the repository's typecheck) reads the files themselves, and
 * Vite compiles them when a system's client is bundled; this only says that such an import is a Vue component.
 */
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  // each part's props are its own (typed in the file by `defineProps`), so any props fit here
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const component: DefineComponent<any, any, any>;
  export default component;
}
