/**
 * The notes about fnloom Pro someone closed, remembered in this browser (`localStorage`), so a closed note stays
 * closed. Storage that can't be read or written (a private window, blocked site data) only means a note shows again
 * next time.
 */
import { ref, type Ref } from 'vue';

export const DISMISSED_KEY = 'fnloom.pro.dismissed';

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function read(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(DISMISSED_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** The closed notes, shared by every note on the page. */
let shared: Ref<ReadonlySet<string>> | undefined;

/** The closed notes: whether one is closed, and closing one. */
export function useDismissed(): { readonly has: (id: string) => boolean; readonly dismiss: (id: string) => void } {
  const closed = shared ??= ref<ReadonlySet<string>>(read());
  return {
    has: (id) => closed.value.has(id),
    dismiss: (id) => {
      const next = new Set([...read(), ...closed.value, id]);
      closed.value = next;
      try {
        storage()?.setItem(DISMISSED_KEY, JSON.stringify([...next]));
      } catch {
        // not remembered: it shows again next time
      }
    },
  };
}

/** Forget what was read (tests: storage changed under the app). */
export function resetDismissed(): void {
  shared = undefined;
}
