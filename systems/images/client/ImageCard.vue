<script setup lang="ts">
/**
 * What an images write made or changed, drawn under its run in the chat: the picture (or a grid of them), each with
 * the app's image actions; for an edit, a before and after slider over the picture it replaced; the version, the
 * model and the cost; how an edit's marks reached the model; and, when the run waits for the person to agree to its
 * cost, what it will cost. Open shows the image on the Images page. Undo is the run card's own.
 */
import { APP_COMPONENTS, CHAT_HOST } from '@fnloom/sdk';
import { computed, inject, ref } from 'vue';
import type { Markup } from '@fnloom/core';
import type { HowValue, ImageViewValue } from '../shared/index.ts';
import { costLine, libraryHref, originLabel, stepLabel } from './library.ts';

const props = defineProps<{
  images: readonly ImageViewValue[];
  /** The picture before an edit, for the before and after slider. */
  before?: { uri: string; version: number } | undefined;
  model?: string | undefined;
  cost?: number | undefined;
  how?: HowValue | undefined;
  waiting?: { cost: number; says: string } | undefined;
  note?: string | undefined;
  /** Marks a model drew on the picture (images/mark), shown over it. */
  markup?: Markup | undefined;
  run?: string | undefined;
  session?: string | undefined;
}>();

const parts = inject(APP_COMPONENTS, undefined);
const chat = inject(CHAT_HOST, undefined);
/** Where the slider sits, from 0 (all before) to 100 (all after). */
const split = ref(50);
const first = computed(() => props.images[0]);
const compare = computed(() => props.before !== undefined && props.images.length === 1 && first.value !== undefined && props.before.uri !== first.value.file.uri);
const meta = computed(() => {
  const image = first.value;
  return [
    image === undefined ? '' : `${stepLabel(image.step.kind)}${image.version > 1 ? `, version ${String(image.version)}` : ''}`,
    props.model ?? image?.step.model ?? '',
    costLine(props.cost ?? image?.step.cost),
  ].filter((part) => part !== '').join(' · ');
});

function open(id: string): void { chat?.navigate(libraryHref(id)); }
</script>

<template>
  <article class="card" data-testid="image-card">
    <p v-if="waiting" class="waiting" data-testid="image-card-waiting">
      Waiting for you to agree to about {{ costLine(waiting.cost) }} before it runs.
    </p>
    <template v-else-if="first && parts">
      <div v-if="compare && before" class="compare" data-testid="image-card-compare" :style="{ aspectRatio: `${String(first.file.width)} / ${String(first.file.height)}` }">
        <component :is="parts.Image" class="layer" :src="before.uri" :uri="before.uri" :name="`${first.title} (before)`" :mime="first.file.mime" where="result" :run="run" :session="session" size="fit" :actions="false" />
        <div class="after" :style="{ clipPath: `inset(0 0 0 ${String(split)}%)` }">
          <component :is="parts.Image" class="layer" :src="first.file.uri" :uri="first.file.uri" :name="first.title" :mime="first.file.mime" where="result" :run="run" :session="session" size="fit" />
        </div>
        <span class="mark" :style="{ left: `${String(split)}%` }" aria-hidden="true" />
        <input v-model.number="split" class="slider" type="range" min="0" max="100" aria-label="Before and after" data-testid="image-card-slider">
        <span class="tag left">Before</span><span class="tag right">After</span>
      </div>
      <div v-else class="grid" :class="{ many: images.length > 1 }">
        <figure v-for="image in images" :key="image.id" class="cell" data-testid="image-card-picture" :data-id="image.id">
          <component :is="parts.Image" :src="image.file.uri" :uri="image.file.uri" :name="image.title" :alt="image.title" :mime="image.file.mime" where="result" :run="run" :session="session" :markup="images.length === 1 ? markup : undefined" size="fit" />
          <figcaption v-if="images.length > 1">{{ image.title }}</figcaption>
        </figure>
      </div>
    </template>
    <footer v-if="first" class="foot">
      <div class="words">
        <strong class="title">{{ images.length === 1 ? first.title : `${String(images.length)} pictures` }}</strong>
        <span class="meta" data-testid="image-card-meta">{{ meta }}</span>
        <span v-if="images.length === 1 && first.origin !== 'generated'" class="origin">{{ originLabel(first.origin) }}</span>
      </div>
      <component :is="parts.Button" v-if="parts && chat" size="sm" variant="secondary" icon="image" data-testid="image-card-open" @click="open(first.id)">Open</component>
    </footer>
    <p v-if="how && !waiting" class="how" :class="{ spill: how.mask === 'dropped' || how.mask === 'described' }" data-testid="image-card-how">{{ how.says }}</p>
    <p v-if="note" class="note">{{ note }}</p>
  </article>
</template>

<style scoped>
.card { display: grid; gap: var(--space-2); min-width: 0; }
.grid { display: grid; gap: var(--space-2); }
.grid.many { grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr)); }
.cell { display: grid; gap: var(--space-1); margin: 0; min-width: 0; }
.cell figcaption { color: var(--text-dim); font-size: var(--text-xs); overflow-wrap: anywhere; }
.compare { position: relative; max-height: 28rem; width: 100%; overflow: hidden; border-radius: var(--radius-md); background: var(--surface-2); }
.compare .layer, .compare .after { position: absolute; inset: 0; }
.compare .mark { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--surface); box-shadow: 0 0 0 1px var(--border); pointer-events: none; }
.compare .slider { position: absolute; inset: auto var(--space-2) var(--space-2); width: calc(100% - 2 * var(--space-2)); }
.compare .tag { position: absolute; top: var(--space-2); padding: 0 var(--space-1); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-dim); font-size: var(--text-xs); }
.compare .left { left: var(--space-2); }
.compare .right { right: var(--space-2); }
.foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
.words { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); min-width: 0; }
.title { font-size: var(--text-sm); overflow-wrap: anywhere; }
.meta, .origin { color: var(--text-faint); font-size: var(--text-xs); }
.how, .note { margin: 0; color: var(--text-dim); font-size: var(--text-xs); }
.how.spill { color: var(--warn, var(--text-dim)); }
.waiting { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
</style>
