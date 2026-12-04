<script setup lang="ts">
/**
 * The markup component (the SDK's `SharedComponents.ImageMarkup`): draw marks over a picture to show what you mean.
 * Pen, arrow, box, circle, text on the picture, numbered pins with notes, a painted "change only here" area (and its
 * eraser), and a crop box; pick a mark to move it, resize it by its handles, give it a note, recolor or delete it; undo
 * and redo; zoom and pan. Mouse, pen and finger: one finger draws, two pan and zoom (the wheel zooms with a mouse).
 *
 * Marks are drawn with core's `markupSvg`, exactly as the images system draws them into a picture, and kept as
 * fractions of the picture (`v-model:markup`). Modes: `show` (marks are notes), `edit` (the same, with the `edit` slot
 * under the picture for a prompt and a model), `look` (saved marks only). Done emits `done` with the marks; Cancel
 * emits `cancel`.
 */
import { isNumbered, markWords, numberShapes, MARK_KINDS, type Markup, type MarkKind, type MarkPoint, type MarkupShape } from '@fnloom/core';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import UiButton from '../UiButton.vue';
import UiIcon from '../UiIcon.vue';
import UiIconButton from '../UiIconButton.vue';
import {
  addMark, COLORED, growMark, handlesOf, keepsMark, MARK_PALETTE, MARK_SIZES, MARK_TOOLS, markAt, MarkHistory, markupOf, moveMark, ONE_POINT, pointIn,
  replaceMark, resizeMark, restyle, scaleOf, startMark, withText, type MarkTool,
} from './edit.ts';
import { overlayId, overlaySvg } from './render.ts';

const props = withDefaults(defineProps<{
  src: string;
  markup?: Markup | undefined;
  mode: 'show' | 'edit' | 'look';
  /** The marks offered (every kind by default). */
  marks?: readonly MarkKind[] | undefined;
  width?: number | undefined;
  height?: number | undefined;
  /** The picture's name, for its accessible label. */
  alt?: string | undefined;
  /** The words on the Done button. */
  doneLabel?: string | undefined;
  /** Cancel and Done under the picture; false when the page has its own. */
  buttons?: boolean | undefined;
}>(), { markup: undefined, marks: undefined, width: undefined, height: undefined, alt: '', doneLabel: 'Done', buttons: true });

const emit = defineEmits<{ 'update:markup': [markup: Markup]; done: [markup: Markup]; cancel: [] }>();
defineSlots<{ edit?: () => unknown }>();

const uid = overlayId();
const root = ref<HTMLElement | null>(null);
const stage = ref<HTMLElement | null>(null);
const img = ref<HTMLImageElement | null>(null);
const noteField = ref<HTMLTextAreaElement | null>(null);
const textField = ref<HTMLInputElement | null>(null);

// ── the picture's size ──────────────────────────────────────────────────────

const natural = ref<{ width: number; height: number } | undefined>(props.width !== undefined && props.height !== undefined ? { width: props.width, height: props.height } : undefined);
const loaded = ref(false);
const failed = ref(false);
function onLoad(): void {
  const pic = img.value;
  loaded.value = true;
  if (pic !== null && pic.naturalWidth > 0) { natural.value = { width: pic.naturalWidth, height: pic.naturalHeight }; }
  natural.value ??= { width: 1000, height: 750 };
  void nextTick(fit);
}
watch(() => [props.width, props.height] as const, ([w, h]) => { if (w !== undefined && h !== undefined) { natural.value = { width: w, height: h }; } });
watch(() => props.src, () => { loaded.value = false; failed.value = false; });
const W = computed(() => natural.value?.width ?? props.markup?.width ?? 1000);
const H = computed(() => natural.value?.height ?? props.markup?.height ?? 750);

// ── marks and history ───────────────────────────────────────────────────────

const shapes = shallowRef<readonly MarkupShape[]>(props.markup?.shapes ?? []);
const history = new MarkHistory(shapes.value);
const canUndo = ref(false);
const canRedo = ref(false);
/** The last field typed into, so a run of keystrokes in one note is one undo. */
let typing: string | undefined;
/** The markup this component last gave out, to tell its own echo from a new markup coming in. */
let given: Markup | undefined;

function out(): Markup {
  return markupOf(props.markup, W.value, H.value, shapes.value);
}
function sync(): void {
  canUndo.value = history.canUndo;
  canRedo.value = history.canRedo;
  given = out();
  emit('update:markup', given);
}
function commit(next: readonly MarkupShape[], amend = false): void {
  if (amend) { history.amend(next); } else { history.push(next); typing = undefined; }
  shapes.value = next;
  sync();
}
watch(() => props.markup, (now) => {
  if (now === given || now === undefined) { return; }
  shapes.value = now.shapes;
  history.reset(now.shapes);
  canUndo.value = false;
  canRedo.value = false;
});
function undo(): void { typing = undefined; shapes.value = history.undo(); dropMissingSelection(); sync(); }
function redo(): void { typing = undefined; shapes.value = history.redo(); dropMissingSelection(); sync(); }

const numbered = computed(() => numberShapes(shapes.value));
const notes = computed(() => numbered.value.filter(isNumbered).sort((a, b) => (a.n ?? 0) - (b.n ?? 0)));

// ── tools and style ─────────────────────────────────────────────────────────

const editing = computed(() => props.mode !== 'look');
const offered = computed<readonly MarkKind[]>(() => (props.marks ?? MARK_KINDS).filter((kind) => MARK_KINDS.includes(kind)));
const tools = computed<readonly MarkTool[]>(() => ['select', ...offered.value]);
const tool = ref<MarkTool>(offered.value.includes('pen') ? 'pen' : (offered.value[0] ?? 'select'));
const color = ref(MARK_PALETTE[0] ?? '#e11d48');
const scale = ref(1);
const selectedId = ref<string | undefined>(undefined);
const selected = computed(() => numbered.value.find((s) => s.id === selectedId.value));
/** The kind the style row is for: the picked mark's, or the tool's. */
const styledKind = computed<MarkKind | undefined>(() => selected.value?.kind ?? (tool.value === 'select' ? undefined : tool.value));
const showColors = computed(() => styledKind.value !== undefined && COLORED.has(styledKind.value));
const showSizes = computed(() => styledKind.value !== undefined && styledKind.value !== 'crop');
const hint = computed(() => MARK_TOOLS[tool.value].hint);

function pickTool(next: MarkTool): void {
  tool.value = next;
  if (next !== 'select') { select(undefined); }
}
function pickColor(next: string): void {
  color.value = next;
  const mark = selected.value;
  if (mark !== undefined) { commit(replaceMark(shapes.value, restyle(mark, { color: next }))); }
}
function pickSize(next: number): void {
  scale.value = next;
  const mark = selected.value;
  if (mark !== undefined) { commit(replaceMark(shapes.value, restyle(mark, { scale: next }))); }
}
function select(id: string | undefined): void {
  const before = selected.value;
  // an empty text label left behind says nothing: it goes
  if (before !== undefined && before.id !== id && before.kind === 'text' && (before.text ?? '').trim() === '') {
    commit(shapes.value.filter((s) => s.id !== before.id), true);
  }
  selectedId.value = id;
  typing = undefined;
  const mark = selected.value;
  if (mark !== undefined) {
    if (mark.color !== undefined) { color.value = mark.color; }
    scale.value = scaleOf(mark);
  }
}
function dropMissingSelection(): void {
  if (selectedId.value !== undefined && !shapes.value.some((s) => s.id === selectedId.value)) { selectedId.value = undefined; }
}
function remove(): void {
  const id = selectedId.value;
  if (id === undefined) { return; }
  selectedId.value = undefined;
  commit(shapes.value.filter((s) => s.id !== id));
}
function setText(field: 'note' | 'text', value: string): void {
  const mark = shapes.value.find((s) => s.id === selectedId.value);
  if (mark === undefined) { return; }
  const key = `${mark.id}:${field}`;
  const amend = typing === key;
  commit(replaceMark(shapes.value, withText(mark, field, value)), amend);
  typing = key;
}
const noteText = computed({ get: () => selected.value?.note ?? '', set: (value: string) => { setText('note', value); } });
const labelText = computed({ get: () => selected.value?.text ?? '', set: (value: string) => { setText('text', value); } });

// ── zoom and pan ────────────────────────────────────────────────────────────

const view = ref({ scale: 1, x: 0, y: 0 });
const base = ref({ width: 0, height: 0 });
const MAX_ZOOM = 8;
let observer: ResizeObserver | undefined;

/** Fit the picture to the stage, centered. */
function fit(): void {
  const box = stage.value;
  if (box === null) { return; }
  const sw = box.clientWidth;
  const sh = box.clientHeight;
  const k = Math.min(sw / W.value, sh / H.value) || 1;
  base.value = { width: W.value * k, height: H.value * k };
  view.value = { scale: 1, x: (sw - base.value.width) / 2, y: (sh - base.value.height) / 2 };
}
/** Zoom by `by` around a point on the stage (its center by default). */
function zoomAt(by: number, cx?: number, cy?: number): void {
  const box = stage.value;
  if (box === null) { return; }
  const now = view.value;
  const next = Math.min(MAX_ZOOM, Math.max(1, now.scale * by));
  if (next === 1) { fit(); return; }
  const x = cx ?? box.clientWidth / 2;
  const y = cy ?? box.clientHeight / 2;
  const k = next / now.scale;
  view.value = { scale: next, x: x - (x - now.x) * k, y: y - (y - now.y) * k };
}
const zoomed = computed(() => view.value.scale > 1.001);
const canvasStyle = computed(() => ({
  width: `${base.value.width}px`, height: `${base.value.height}px`,
  transform: `translate(${view.value.x}px, ${view.value.y}px) scale(${view.value.scale})`,
}));

onMounted(() => {
  if (stage.value !== null && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => { if (!zoomed.value) { fit(); } });
    observer.observe(stage.value);
  }
  fit();
});
onBeforeUnmount(() => { observer?.disconnect(); });
watch([W, H], () => { void nextTick(fit); });

// ── pointers ────────────────────────────────────────────────────────────────

type Gesture =
  | { readonly kind: 'draw'; mark: MarkupShape }
  | { readonly kind: 'move'; readonly id: string; readonly from: MarkPoint; readonly start: MarkupShape; moved: boolean }
  | { readonly kind: 'resize'; readonly id: string; readonly handle: number; moved: boolean }
  | { readonly kind: 'pan'; readonly x: number; readonly y: number; readonly from: { x: number; y: number } }
  | { readonly kind: 'pinch'; readonly distance: number; readonly mid: { x: number; y: number }; readonly from: { scale: number; x: number; y: number } };

const pointers = new Map<number, { x: number; y: number; type: string }>();
const gesture = shallowRef<Gesture | undefined>(undefined);
/** The mark being drawn, shown before it is kept. */
const draft = computed(() => (gesture.value?.kind === 'draw' ? gesture.value.mark : undefined));

/** A pointer's place on the picture, as fractions. */
function pointAt(event: { clientX: number; clientY: number }): MarkPoint {
  const box = img.value?.getBoundingClientRect() ?? { left: 0, top: 0, width: 1, height: 1 };
  return pointIn(box, event.clientX, event.clientY);
}
/** A pointer's place on the stage, in its pixels. */
function stageAt(event: { clientX: number; clientY: number }): { x: number; y: number } {
  const box = stage.value?.getBoundingClientRect() ?? { left: 0, top: 0 };
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}
/** How near (in the picture's pixels) a press must be to pick a mark: about 12 screen pixels. */
function reach(): number {
  const shown = img.value?.getBoundingClientRect().width ?? 0;
  return shown > 0 ? (12 * W.value) / shown : 12;
}

function pinchOf(): { distance: number; mid: { x: number; y: number } } | undefined {
  const [a, b] = [...pointers.values()];
  if (a === undefined || b === undefined) { return undefined; }
  const box = stage.value?.getBoundingClientRect() ?? { left: 0, top: 0 };
  return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top } };
}

function onDown(event: PointerEvent): void {
  if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) { return; }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
  try { stage.value?.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer can't be captured */ }
  event.preventDefault();
  root.value?.focus({ preventScroll: true });
  if (pointers.size === 2) {
    // a second finger: whatever the first started is dropped, and the two pan and zoom
    const pinch = pinchOf();
    if (pinch !== undefined) { gesture.value = { kind: 'pinch', ...pinch, from: { ...view.value } }; }
    return;
  }
  if (pointers.size > 2) { return; }
  const at = pointAt(event);
  const pan = (): void => { gesture.value = { kind: 'pan', ...stageAt(event), from: { x: view.value.x, y: view.value.y } }; };
  if (!editing.value || event.button === 1) { pan(); return; }
  if (tool.value === 'select') {
    const hit = markAt(shapes.value, at, W.value, H.value, reach());
    if (hit === undefined) { select(undefined); pan(); return; }
    select(hit.id);
    gesture.value = { kind: 'move', id: hit.id, from: at, start: hit, moved: false };
    return;
  }
  const style = { color: color.value, scale: scale.value };
  if (ONE_POINT.has(tool.value)) {
    const mark = startMark(tool.value, at, style, shapes.value);
    commit(addMark(shapes.value, mark));
    select(mark.id);
    void nextTick(() => { (mark.kind === 'text' ? textField.value : noteField.value)?.focus(); });
    return;
  }
  gesture.value = { kind: 'draw', mark: startMark(tool.value, at, style, shapes.value) };
}

function onHandleDown(event: PointerEvent, handle: number): void {
  const mark = selected.value;
  if (mark === undefined || !editing.value) { return; }
  event.stopPropagation();
  event.preventDefault();
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
  try { stage.value?.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer can't be captured */ }
  gesture.value = { kind: 'resize', id: mark.id, handle, moved: false };
}

function onMove(event: PointerEvent): void {
  if (!pointers.has(event.pointerId)) { return; }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
  const now = gesture.value;
  if (now === undefined) { return; }
  switch (now.kind) {
    case 'pinch': {
      const pinch = pinchOf();
      if (pinch === undefined) { return; }
      const next = Math.min(MAX_ZOOM, Math.max(1, now.from.scale * (pinch.distance / now.distance)));
      const k = next / now.from.scale;
      view.value = { scale: next, x: pinch.mid.x - (now.mid.x - now.from.x) * k, y: pinch.mid.y - (now.mid.y - now.from.y) * k };
      return;
    }
    case 'pan': {
      const at = stageAt(event);
      view.value = { ...view.value, x: now.from.x + at.x - now.x, y: now.from.y + at.y - now.y };
      return;
    }
    case 'draw': {
      gesture.value = { ...now, mark: growMark(now.mark, pointAt(event)) };
      return;
    }
    case 'move': {
      const at = pointAt(event);
      const moved = moveMark(now.start, at[0] - now.from[0], at[1] - now.from[1]);
      now.moved = true;
      shapes.value = replaceMark(shapes.value, moved);
      return;
    }
    case 'resize': {
      const mark = shapes.value.find((s) => s.id === now.id);
      if (mark === undefined) { return; }
      now.moved = true;
      shapes.value = replaceMark(shapes.value, resizeMark(mark, now.handle, pointAt(event)));
      return;
    }
  }
}

function onUp(event: PointerEvent): void {
  pointers.delete(event.pointerId);
  const now = gesture.value;
  if (now === undefined) { return; }
  if (now.kind === 'pinch') {
    // the finger left behind carries on as a pan, not a stroke
    const [rest] = [...pointers.values()];
    gesture.value = rest === undefined ? undefined : { kind: 'pan', ...stageAt({ clientX: rest.x, clientY: rest.y }), from: { x: view.value.x, y: view.value.y } };
    if (view.value.scale <= 1.001 && rest === undefined) { fit(); }
    return;
  }
  if (pointers.size > 0) { return; }
  gesture.value = undefined;
  if (now.kind === 'draw') {
    if (keepsMark(now.mark)) {
      commit(addMark(shapes.value, now.mark));
      if (now.mark.kind === 'crop') { select(now.mark.id); }
    }
  } else if ((now.kind === 'move' || now.kind === 'resize') && now.moved) {
    commit(shapes.value);
  }
}

function onWheel(event: WheelEvent): void {
  const at = stageAt(event);
  zoomAt(event.deltaY < 0 ? 1.2 : 1 / 1.2, at.x, at.y);
}

function onKey(event: KeyboardEvent): void {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    if (event.key === 'Escape') { (target).blur(); root.value?.focus(); event.stopPropagation(); }
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) { redo(); } else { undo(); } return; }
  if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); return; }
  if (!editing.value) { return; }
  if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId.value !== undefined) { event.preventDefault(); remove(); return; }
  if (event.key === 'Escape' && selectedId.value !== undefined) { event.preventDefault(); event.stopPropagation(); select(undefined); }
}

// ── drawing ─────────────────────────────────────────────────────────────────

const svg = computed(() => overlaySvg({ shapes: draft.value === undefined ? [...shapes.value] : [...shapes.value, draft.value] }, W.value, H.value, uid, { kinds: ['pen', 'arrow', 'box', 'ellipse', 'text', 'pin', 'crop'] }));
/** The picked mark's box, as percentages of the picture, with a little room. */
const selectionBox = computed(() => {
  const mark = selected.value;
  if (mark === undefined || !editing.value) { return undefined; }
  const xs = mark.points.map((p) => p[0]);
  const ys = mark.points.map((p) => p[1]);
  // a pin is its numbered circle (core's markupSvg draws it at least 8 pixels, else 1.8% of the longer side)
  const radius = mark.kind === 'pin' ? Math.max(8, 0.018 * Math.max(W.value, H.value)) : 0;
  const padX = mark.kind === 'pin' ? radius / W.value + 0.005 : 0.01;
  const padY = mark.kind === 'pin' ? radius / H.value + 0.005 : 0.01;
  const l = Math.max(0, Math.min(...xs) - padX);
  const t = Math.max(0, Math.min(...ys) - (mark.kind === 'text' ? 0.05 : padY));
  const r = Math.min(1, Math.max(...xs) + (mark.kind === 'text' ? Math.max(0.04, (mark.text ?? '').length * 0.02) : padX));
  const b = Math.min(1, Math.max(...ys) + padY);
  return { left: `${l * 100}%`, top: `${t * 100}%`, width: `${(r - l) * 100}%`, height: `${(b - t) * 100}%` };
});
const handles = computed(() => (selected.value === undefined || !editing.value ? [] : handlesOf(selected.value)));

/** What a mark is, for the panel and the notes list. */
function wordsOf(mark: MarkupShape): string {
  return markWords(mark).replace(/^the /, '');
}
const label = computed(() => {
  const count = shapes.value.length;
  const name = props.alt === '' ? 'Picture' : props.alt;
  return count === 0 ? name : `${name}, ${count} ${count === 1 ? 'mark' : 'marks'}`;
});

function done(): void {
  select(undefined);
  emit('done', out());
}

defineExpose({ undo, redo, fit, zoomAt });
</script>

<template>
  <div ref="root" class="ui-markup" :class="[mode, { zoomed }]" tabindex="-1" data-testid="image-markup" @keydown="onKey">
    <div v-if="editing" class="toolbar" role="toolbar" aria-label="Marks">
      <div class="tools" data-testid="markup-tools">
        <button
          v-for="t in tools" :key="t" type="button" class="tool" :class="{ on: tool === t }" :aria-pressed="tool === t ? 'true' : 'false'"
          :title="MARK_TOOLS[t].label" :data-tool="t" @click="pickTool(t)"
        >
          <UiIcon :name="MARK_TOOLS[t].icon" :size="18" />
          <span class="tool-label">{{ MARK_TOOLS[t].label }}</span>
        </button>
      </div>
      <div class="style">
        <div v-if="showColors" class="colors" role="radiogroup" aria-label="Color">
          <button
            v-for="c in MARK_PALETTE" :key="c" type="button" role="radio" class="swatch" :class="{ on: color === c }" :style="{ '--swatch': c }"
            :aria-checked="color === c ? 'true' : 'false'" :aria-label="`Color ${c}`" :data-color="c" @click="pickColor(c)"
          />
        </div>
        <div v-if="showSizes" class="sizes" role="radiogroup" aria-label="Width">
          <button
            v-for="(s, i) in MARK_SIZES" :key="s.label" type="button" role="radio" class="size" :class="{ on: scale === s.scale }"
            :aria-checked="scale === s.scale ? 'true' : 'false'" :aria-label="s.label" :title="s.label" @click="pickSize(s.scale)"
          >
            <span class="dot" :style="{ width: `${4 + i * 4}px`, height: `${4 + i * 4}px` }" />
          </button>
        </div>
        <span class="grow" />
        <UiIconButton icon="undo" size="sm" label="Undo" :disabled="!canUndo" data-testid="markup-undo" @click="undo" />
        <UiIconButton icon="redo" size="sm" label="Redo" :disabled="!canRedo" data-testid="markup-redo" @click="redo" />
      </div>
    </div>

    <div
      ref="stage" class="stage" :class="[`tool-${tool}`, gesture?.kind]" role="img" :aria-label="label"
      @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp" @wheel.prevent="onWheel" @dblclick="!editing && zoomAt(zoomed ? 1 / MAX_ZOOM : 2)"
    >
      <div class="canvas" :style="canvasStyle">
        <img ref="img" :src="src" :alt="alt ?? ''" draggable="false" @load="onLoad" @error="failed = true" />
        <!-- eslint-disable-next-line vue/no-v-html -- core's markupSvg, which escapes every text it writes -->
        <div class="marks" aria-hidden="true" v-html="svg" />
        <div v-if="selectionBox" class="picked" :style="selectionBox" aria-hidden="true" />
        <span
          v-for="(h, i) in handles" :key="i" class="handle" :style="{ left: `${h[0] * 100}%`, top: `${h[1] * 100}%` }" aria-hidden="true"
          @pointerdown="onHandleDown($event, i)"
        />
      </div>
      <div v-if="!loaded && !failed" class="loading" aria-hidden="true" />
      <p v-if="failed" class="failed"><UiIcon name="warning" :size="16" /> The picture couldn't be loaded.</p>
      <div class="zoom" @pointerdown.stop>
        <UiIconButton icon="zoom-out" size="sm" label="Zoom out" :disabled="!zoomed" @click="zoomAt(1 / 1.5)" />
        <button type="button" class="level" title="Fit" @click="fit">{{ Math.round(view.scale * 100) }}%</button>
        <UiIconButton icon="zoom-in" size="sm" label="Zoom in" :disabled="view.scale >= MAX_ZOOM" @click="zoomAt(1.5)" />
      </div>
    </div>

    <p v-if="editing && selected === undefined" class="hint" aria-live="polite">{{ hint }}</p>

    <div v-if="editing && selected" class="panel" data-testid="markup-panel">
      <div class="panel-head">
        <span class="badge" :style="{ '--mark': selected.color ?? undefined }">
          <UiIcon :name="MARK_TOOLS[selected.kind].icon" :size="14" />
          <template v-if="selected.n !== undefined">{{ selected.n }}</template>
        </span>
        <span class="panel-title">{{ MARK_TOOLS[selected.kind].label }}</span>
        <span class="grow" />
        <UiButton size="sm" variant="ghost" icon="trash" data-testid="markup-delete" @click="remove">Delete</UiButton>
      </div>
      <label v-if="selected.kind === 'text'" class="field">
        <span class="field-label">Words on the picture</span>
        <input ref="textField" v-model="labelText" class="input" type="text" maxlength="200" placeholder="Type the label" data-testid="markup-text" />
      </label>
      <label v-if="selected.kind !== 'crop' && selected.kind !== 'erase'" class="field">
        <span class="field-label">{{ selected.kind === 'pin' ? 'What is this spot about?' : 'Note (optional)' }}</span>
        <textarea
          ref="noteField" v-model="noteText" class="input note" rows="2" maxlength="2000"
          :placeholder="mode === 'edit' ? 'What should change here?' : 'What do you mean by this mark?'" data-testid="markup-note"
        />
      </label>
    </div>

    <ol v-if="notes.length > 0" class="notes" data-testid="markup-notes">
      <li v-for="mark in notes" :key="mark.id" :class="{ on: mark.id === selectedId }">
        <button type="button" class="note-row" :disabled="!editing" @click="select(mark.id)">
          <span class="num" :style="{ '--mark': mark.color ?? undefined }">{{ mark.n }}</span>
          <span class="note-text">
            <span class="note-body">{{ mark.note ?? (mark.kind === 'text' ? mark.text : '') ?? '' }}<span v-if="!mark.note && mark.kind !== 'text'" class="empty">No note yet</span></span>
            <span class="note-where">{{ wordsOf(mark) }}</span>
          </span>
        </button>
      </li>
    </ol>

    <div v-if="mode === 'edit'" class="edit-slot"><slot name="edit" /></div>

    <div v-if="editing && buttons" class="actions">
      <UiButton variant="ghost" data-testid="markup-cancel" @click="emit('cancel')">Cancel</UiButton>
      <UiButton variant="primary" icon="check" data-testid="markup-done" @click="done">{{ doneLabel ?? 'Done' }}</UiButton>
    </div>
  </div>
</template>

<style scoped>
.ui-markup { display: grid; gap: var(--space-2); min-width: 0; container-type: inline-size; outline: none; }
.toolbar { display: grid; gap: var(--space-2); }
.tools { display: flex; gap: 2px; padding: 3px; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); scrollbar-width: none; }
.tools::-webkit-scrollbar { display: none; }
.tool {
  display: inline-flex; flex: none; align-items: center; gap: 6px; height: 34px; padding: 0 10px; border: 0; border-radius: var(--radius-sm);
  background: transparent; color: var(--text-dim); font: inherit; font-size: var(--text-sm); white-space: nowrap; cursor: pointer;
  transition: background-color var(--fast) var(--ease), color var(--fast) var(--ease);
}
.tool:hover { background: var(--surface-3); color: var(--text); }
.tool.on { background: var(--surface); color: var(--accent); box-shadow: var(--shadow-sm); }
.tool:focus-visible { outline: none; box-shadow: var(--ring); }
@container (max-width: 720px) { .tool-label { display: none; } .tool { padding: 0 9px; } }
.style { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); min-height: 32px; }
.colors, .sizes { display: flex; align-items: center; gap: 4px; }
.swatch { width: 24px; height: 24px; padding: 0; border: 2px solid var(--surface); border-radius: 50%; background: var(--swatch); box-shadow: 0 0 0 1px var(--border-strong); cursor: pointer; }
.swatch.on { box-shadow: 0 0 0 2px var(--accent); }
.swatch:focus-visible { outline: none; box-shadow: var(--ring); }
.size { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 1px solid transparent; border-radius: var(--radius-sm); background: transparent; color: var(--text); cursor: pointer; }
.size.on { border-color: var(--border-strong); background: var(--surface-2); }
.size:focus-visible { outline: none; box-shadow: var(--ring); }
.dot { display: block; border-radius: 50%; background: currentColor; }
.grow { flex: 1; }

.stage {
  position: relative; height: min(62dvh, 640px); min-height: 220px; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius);
  background-color: var(--surface-2);
  background-image: linear-gradient(45deg, var(--surface-3) 25%, transparent 25%, transparent 75%, var(--surface-3) 75%), linear-gradient(45deg, var(--surface-3) 25%, transparent 25%, transparent 75%, var(--surface-3) 75%);
  background-position: 0 0, 8px 8px; background-size: 16px 16px; touch-action: none; user-select: none; -webkit-user-select: none; cursor: crosshair;
}
.look .stage { height: min(70dvh, 720px); cursor: grab; }
.stage.tool-select { cursor: default; }
.stage.pan { cursor: grabbing; }
.canvas { position: absolute; top: 0; left: 0; transform-origin: 0 0; will-change: transform; }
.canvas img { display: block; width: 100%; height: 100%; pointer-events: none; -webkit-user-drag: none; }
.marks { position: absolute; inset: 0; pointer-events: none; }
.marks :deep(svg) { display: block; width: 100%; height: 100%; overflow: visible; }
.picked { position: absolute; border: 1.5px dashed var(--accent); border-radius: 3px; pointer-events: none; box-shadow: 0 0 0 1px color-mix(in oklab, white 70%, transparent); }
.handle {
  position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border: 2px solid var(--accent); border-radius: 50%; background: var(--surface);
  box-shadow: var(--shadow-sm); cursor: grab; touch-action: none;
}
.handle::after { content: ''; position: absolute; inset: -10px; }
.loading { position: absolute; inset: 0; background: linear-gradient(90deg, transparent, color-mix(in oklab, var(--surface) 50%, transparent), transparent); background-size: 200% 100%; animation: ui-shimmer 1.4s infinite; }
.failed { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: var(--space-2); margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.zoom {
  position: absolute; right: var(--space-2); bottom: var(--space-2); display: flex; align-items: center; gap: 2px; padding: 2px;
  border: 1px solid var(--border); border-radius: var(--radius-full); background: color-mix(in oklab, var(--surface) 88%, transparent); box-shadow: var(--shadow-sm);
  backdrop-filter: blur(6px); cursor: default;
}
.level { min-width: 5ch; padding: 0 2px; border: 0; background: transparent; color: var(--text-dim); font: inherit; font-size: var(--text-xs); font-variant-numeric: tabular-nums; cursor: pointer; }
.hint { margin: 0; color: var(--text-faint); font-size: var(--text-xs); }

.panel { display: grid; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); animation: ui-pop-in var(--fast) var(--ease); }
.panel-head { display: flex; align-items: center; gap: var(--space-2); }
.panel-title { font-weight: var(--weight-medium); font-size: var(--text-sm); }
.badge, .num {
  display: inline-flex; align-items: center; justify-content: center; gap: 3px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: var(--radius-full);
  background: var(--mark, #e11d48); color: #fff; font-size: var(--text-xs); font-weight: var(--weight-strong);
}
.field { display: grid; gap: 4px; }
.field-label { color: var(--text-dim); font-size: var(--text-xs); }
.input {
  width: 100%; min-height: var(--control); padding: 6px 10px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); background: var(--surface);
  color: var(--text); font: inherit; font-size: var(--text-md);
}
.input:focus { outline: none; border-color: var(--accent); box-shadow: var(--ring); }
.note { resize: vertical; line-height: var(--leading); }

.notes { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.note-row {
  display: flex; align-items: flex-start; gap: var(--space-2); width: 100%; padding: 6px var(--space-2); border: 0; border-radius: var(--radius-sm);
  background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer;
}
.note-row:disabled { cursor: default; }
.note-row:not(:disabled):hover, .on .note-row { background: var(--surface-2); }
.note-row:focus-visible { outline: none; box-shadow: var(--ring); }
.note-text { display: grid; gap: 1px; min-width: 0; }
.note-body { font-size: var(--text-sm); overflow-wrap: anywhere; }
.empty { color: var(--text-faint); font-style: italic; }
.note-where { color: var(--text-faint); font-size: var(--text-xs); }
.edit-slot:empty { display: none; }
.actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
</style>
