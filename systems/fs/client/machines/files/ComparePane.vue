<script setup lang="ts">
/**
 * A picture before and after: as it was in a commit (`before`, default the last commit) beside how it is now, or a
 * commit's own change (`rev` against the commit before it). Side by side on a wide screen, one above the other on a
 * phone; "Swipe" lays one over the other with a slider between them.
 */
import { onMounted, ref, watch } from 'vue';
import { useFiles } from './state.ts';

const props = defineProps<{ path: string; current?: string | undefined; rev?: string | undefined }>();
const { api, ui } = useFiles();
const before = ref<string | undefined>(undefined);
const after = ref<string | undefined>(undefined);
const problem = ref('');
const mode = ref<'side' | 'swipe'>('side');
const split = ref(50);

async function load(): Promise<void> {
  problem.value = '';
  const asUrl = (blob: { mime: string; data: string }) => `data:${blob.mime};base64,${blob.data}`;
  try {
    if (props.rev === undefined) {
      before.value = asUrl(await api.blob(props.path, 'HEAD'));
      after.value = props.current;
    } else {
      const [was, now] = await Promise.all([api.blob(props.path, `${props.rev}~1`).catch(() => undefined), api.blob(props.path, props.rev).catch(() => undefined)]);
      before.value = was === undefined ? undefined : asUrl(was);
      after.value = now === undefined ? undefined : asUrl(now);
    }
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  }
}
onMounted(load);
watch(() => [props.path, props.rev, props.current], load);
</script>

<template>
  <div class="compare">
    <div class="bar">
      <div class="shape" role="group" aria-label="Show as">
        <button type="button" class="seg" :aria-pressed="mode === 'side'" @click="mode = 'side'">Side by side</button>
        <button type="button" class="seg" :aria-pressed="mode === 'swipe'" @click="mode = 'swipe'">Swipe</button>
      </div>
    </div>
    <p v-if="problem" class="bad">{{ problem }}</p>
    <div v-if="mode === 'side'" class="side">
      <figure class="pane"><figcaption>Before</figcaption><img v-if="before" :src="before" alt="Before" /><p v-else class="none">Not there before.</p></figure>
      <figure class="pane"><figcaption>After</figcaption><img v-if="after" :src="after" alt="After" /><p v-else class="none">Gone now.</p></figure>
    </div>
    <div v-else class="swipe">
      <div class="layers">
        <img v-if="after" class="under" :src="after" alt="After" />
        <img v-if="before" class="over" :src="before" alt="Before" :style="{ clipPath: `inset(0 ${100 - split}% 0 0)` }" />
        <span class="line" :style="{ left: `${split}%` }" aria-hidden="true" />
      </div>
      <input v-model.number="split" class="slider" type="range" min="0" max="100" aria-label="Before and after" />
    </div>
    <component :is="ui.Skeleton" v-if="!before && !after && !problem" shape="block" :size="160" />
  </div>
</template>

<style scoped>
.compare { display: grid; gap: var(--space-2); min-width: 0; }
.bar { display: flex; }
.shape { display: inline-flex; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.seg { padding: 4px 12px; border: 0; background: var(--surface); color: var(--text-dim); font: inherit; font-size: var(--text-sm); cursor: pointer; }
.seg[aria-pressed='true'] { background: var(--accent-soft); color: var(--accent); }
.side { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--space-3); }
.pane { display: grid; gap: 6px; margin: 0; min-width: 0; padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.pane figcaption { color: var(--text-dim); font-size: var(--text-xs); font-weight: 600; }
.pane img { display: block; max-width: 100%; max-height: 60vh; margin: 0 auto; }
.none { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.swipe { display: grid; gap: var(--space-2); }
.layers { position: relative; display: inline-block; justify-self: center; max-width: 100%; line-height: 0; }
.layers img { display: block; max-width: 100%; max-height: 60vh; }
.over { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.line { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--accent); transform: translateX(-1px); }
.slider { width: 100%; }
.bad { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
