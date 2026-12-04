/**
 * The extensions as components reach them: provided once at the root (`main.ts`), read with `useExtensions()` and
 * `useCapabilities()`. Where nothing provided them (a component mounted alone in a test) both read an empty registry
 * with the public build's capabilities, so every page draws as it does without extensions.
 */
import { computed, inject, type InjectionKey } from 'vue';
import { capabilityComposable, type UseCapabilities } from './capabilities.ts';
import { Extensions } from './registry.ts';

export const EXTENSIONS: InjectionKey<Extensions> = Symbol('extensions');

/** The registry everything reads when no app provided one. */
const NONE = new Extensions();

/** The app's extensions, or an empty registry. */
export function useExtensions(): Extensions {
  return inject(EXTENSIONS, NONE);
}

/**
 * What this hub may do, for a component: `has`, `all`, `any` read the live set (inside a template or computed they
 * follow it), and `can(...)` makes a computed for a `v-if`:
 *
 * ```vue
 * const capabilities = useCapabilities();
 * <PeopleAdmin v-if="capabilities.has('people.manage')" />
 * ```
 *
 * A hub without extensions has the public build's set: one person, SQLite, local files.
 */
export function useCapabilities(): UseCapabilities {
  const extensions = useExtensions();
  return capabilityComposable(computed(() => extensions.capabilities));
}
