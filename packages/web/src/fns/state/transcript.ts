/**
 * A run's transcript, kept fresh while the run goes: asked when the run changes, then again every `every` ms until
 * the transcript says the run has settled. Stops when the component that asked goes away. Outside the app (no
 * stores) there is nothing to ask, so it stays empty.
 */
import { isSettled, type RunId, type RunTranscript } from '@fnloom/core';
import { onBeforeUnmount, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import { useStoresIfAny } from '../../state/stores.ts';

/** How often a going run's transcript is asked again. */
export const TRANSCRIPT_POLL = 1_500;

/** A run's transcript, live until it settles. */
export function useTranscript(run: () => RunId | undefined, every = TRANSCRIPT_POLL): {
  readonly transcript: ShallowRef<RunTranscript | undefined>;
  readonly loading: Ref<boolean>;
  readonly problem: Ref<string>;
  readonly reload: () => Promise<void>;
} {
  const store = useStoresIfAny()?.llmFns;
  const transcript = shallowRef<RunTranscript | undefined>(undefined);
  const loading = ref(false);
  const problem = ref('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const stop = (): void => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };

  async function load(id: RunId, quiet: boolean): Promise<void> {
    if (store === undefined) { return; }
    const mine = generation;
    if (!quiet) { loading.value = true; }
    const answer = await store.transcript(id);
    if (mine !== generation) { return; }
    loading.value = false;
    if (answer.ok) {
      transcript.value = answer.value;
      problem.value = '';
      if (!isSettled(answer.value.status)) { timer = setTimeout(() => { void load(id, true); }, every); }
    } else {
      problem.value = answer.problem;
    }
  }

  watch(run, (id) => {
    generation++;
    stop();
    transcript.value = undefined;
    problem.value = '';
    if (id !== undefined) { void load(id, false); }
  }, { immediate: true });
  onBeforeUnmount(() => { generation++; stop(); });

  return {
    transcript, loading, problem,
    reload: async () => { const id = run(); if (id !== undefined) { generation++; stop(); await load(id, false); } },
  };
}
