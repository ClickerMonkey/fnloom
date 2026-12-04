<script setup lang="ts">
/**
 * A picture (hitl's `ink.js` and `zoom.js`): the app's picture (`components.Image`, fitted to the pane; click opens it
 * large with its actions: Add to chat, Mark up, …), earlier comments' marks drawn over it with numbered pins, and "Mark an area": the app's markup component (pen, arrow, box, circle;
 * mouse, pen or finger; undo and redo, zoom) over the picture, then say what should change. The comment carries the
 * marks as strokes, the area they cover in the picture's pixels, and a copy of the picture with the marks drawn on.
 */
import { computed, ref, watch } from 'vue';
import { ResourceUri, type Markup } from '@fnloom/core';
import type { Comment, Strokes } from '../../../shared/files-page.ts';
import type { PhotoData } from './api.ts';
import CommentComposer from './CommentComposer.vue';
import { areaOf, COMMENT_MARKS, markedCopy, markupStrokes, svgPoints } from './ink.ts';
import { useFiles } from './state.ts';

const props = defineProps<{
  src: string;
  alt: string;
  /** The file's resource uri, so the picture's actions work on it. */
  uri?: string | undefined;
  comments?: readonly Comment[];
  commentable?: boolean;
  busy?: boolean;
  /** How many markups have been saved: a new one ends drawing. */
  saved?: number;
}>();
const emit = defineEmits<{
  markup: [{ body: string; photos: PhotoData[]; strokes: Strokes; area: { x: number; y: number; w: number; h: number }; markup: string | undefined }];
  pin: [string];
}>();
const { ui, host } = useFiles();

const drawing = ref(false);
const marks = ref<Markup | undefined>(undefined);
/** The picture's box, to find its `<img>` for the marked copy. */
const wrap = ref<HTMLElement | null>(null);
const resource = computed(() => (props.uri === undefined ? undefined : ResourceUri.safeParse(props.uri).data));

const marked = computed(() => (props.comments ?? []).filter((c) => c.strokes !== undefined && c.strokes.length > 0));

function start(): void {
  drawing.value = true;
  marks.value = undefined;
}
function stop(): void {
  drawing.value = false;
  marks.value = undefined;
}
watch(() => props.saved, stop);

function submit(input: { body: string; photos: PhotoData[] }): void {
  const pic = wrap.value?.querySelector('img') ?? null;
  const kept = marks.value === undefined ? [] : markupStrokes(marks.value);
  if (kept.length === 0 || pic === null) { host.notify.error('Draw on the picture first'); return; }
  const width = pic.naturalWidth || marks.value?.width || pic.clientWidth;
  const height = pic.naturalHeight || marks.value?.height || pic.clientHeight;
  emit('markup', { ...input, strokes: kept, area: areaOf(kept, width, height), markup: markedCopy(pic, kept) });
}
</script>

<template>
  <div class="image">
    <div class="tools">
      <template v-if="drawing">
        <span class="hint"><component :is="ui.Icon" name="edit" :size="14" /> Draw around what you mean, then say what should change.</span>
        <span class="grow" />
        <component :is="ui.Button" variant="ghost" size="sm" @click="stop">Cancel</component>
      </template>
      <template v-else>
        <component :is="ui.Button" v-if="commentable" variant="secondary" size="sm" icon="edit" @click="start">Mark an area</component>
        <span class="hint dim">Click it to open it large</span>
      </template>
    </div>
    <div v-show="!drawing" class="stage">
      <div ref="wrap" class="wrap">
        <component :is="ui.Image" class="pic" :src="src" :alt="alt" :name="alt" :uri="resource" where="page" size="fit" />
        <svg class="marks" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <template v-for="c in marked" :key="c.id">
            <polyline v-for="(stroke, i) in c.strokes" :key="i" :class="c.status" :points="svgPoints(stroke)" />
          </template>
        </svg>
        <button
          v-for="(c, i) in marked" :key="c.id" type="button" class="pin" :class="c.status"
          :style="{ left: `${(c.strokes?.[0]?.[0] ?? 0) * 100}%`, top: `${(c.strokes?.[0]?.[1] ?? 0) * 100}%` }"
          :aria-label="`Marked area ${i + 1}`" @click="emit('pin', c.id)"
        >
          {{ i + 1 }}
        </button>
      </div>
    </div>
    <component
      :is="ui.ImageMarkup" v-if="drawing" class="markup" :src="src" :alt="alt" mode="edit" :marks="COMMENT_MARKS" :markup="marks" :buttons="false"
      @update:markup="(next: Markup) => { marks = next; }" @cancel="stop"
    >
      <template #edit>
        <CommentComposer title="Comment on the marked area" :busy="busy" placeholder="What should change here?" @submit="submit" @cancel="stop" />
      </template>
    </component>
  </div>
</template>

<style scoped>
.image { display: grid; gap: var(--space-2); min-width: 0; }
.tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.hint { display: inline-flex; align-items: center; gap: 6px; font-size: var(--text-sm); }
.dim { color: var(--text-dim); font-size: var(--text-xs); }
.grow { flex: 1; }
.stage { display: grid; place-items: center; min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); overflow: auto;
  background: repeating-conic-gradient(var(--surface-2) 0% 25%, var(--surface) 0% 50%) 50% / 20px 20px; }
.wrap { position: relative; display: inline-block; max-width: 100%; line-height: 0; }
.pic { display: block; }
.pic :deep(img) { max-height: 70vh; }
.marks { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.marks polyline { fill: none; stroke: #ff2d55; stroke-width: 3px; vector-effect: non-scaling-stroke; stroke-linecap: round; stroke-linejoin: round; }
.marks polyline.resolved { stroke: var(--ok); opacity: 0.6; }
.pin { position: absolute; transform: translate(-50%, -50%); display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 2px solid #fff; border-radius: 50%; background: #ff2d55; color: #fff; font: 700 11px/1 var(--font, sans-serif); cursor: pointer; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4); }
.pin.resolved { background: var(--ok); }
</style>
