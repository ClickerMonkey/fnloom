<script setup lang="ts">
/**
 * A deck drawn as slides: each slide a box of the deck's shape (16:9 or 4:3) in its theme's colours, its Markdown
 * drawn by the caller's slot (the document preview, so diagrams and widgets draw too), its layout and id named, and its speaker notes
 * under it. The exact look of a slide (Typst's own, as in the PDF and PNG) is the page's Exact look.
 */
import { computed } from 'vue';
import { deckSlides } from './library.ts';

const props = defineProps<{
  source: string;
  /** At most this many slides (the card shows a few). */
  limit?: number | undefined;
}>();

const deck = computed(() => deckSlides(props.source));
const slides = computed(() => deck.value.slides.slice(0, props.limit ?? deck.value.slides.length));
const ratio = computed(() => (deck.value.size === '4:3' ? '4 / 3' : '16 / 9'));
</script>

<template>
  <div class="deck" :class="`theme-${deck.theme}`" data-testid="deck-slides">
    <figure v-for="(slide, index) in slides" :key="`${slide.id}:${String(index)}`" class="slide" :data-slide="slide.id">
      <div class="face" :class="`layout-${slide.layout}`" :style="{ aspectRatio: ratio }">
        <!-- the caller draws the slide's Markdown (the document preview), so diagrams and widgets draw too -->
        <slot :markdown="slide.markdown" />
      </div>
      <figcaption>
        <span class="number">{{ index + 1 }}</span>
        <span class="id">{{ slide.id }}</span>
        <span class="layout">{{ slide.layout }}</span>
        <span v-if="slide.notes !== ''" class="notes">{{ slide.notes }}</span>
      </figcaption>
    </figure>
    <p v-if="slides.length < deck.slides.length" class="more">{{ deck.slides.length - slides.length }} more slides</p>
  </div>
</template>

<style scoped>
.deck { display: grid; gap: var(--space-4); min-width: 0; }
.slide { display: grid; gap: var(--space-1); margin: 0; }
.face {
  width: 100%; overflow: hidden; padding: 4% 6%; border: 1px solid var(--border); border-radius: var(--radius-md);
  background: #fff; color: #1f2937; font-size: clamp(10px, 1.6vw, 16px); box-shadow: 0 1px 3px rgb(0 0 0 / 8%);
}
.theme-dark .face { background: #111827; color: #f3f4f6; }
.theme-classic .face { background: #fdfaf3; color: #2b2118; font-family: Georgia, serif; }
.layout-title, .layout-section { display: grid; align-content: center; text-align: center; }
.layout-quote { display: grid; align-content: center; font-size: 1.2em; font-style: italic; }
figcaption { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); color: var(--text-faint); font-size: var(--text-xs); }
.number { font-weight: var(--weight-medium); color: var(--text-dim); }
.notes { flex-basis: 100%; color: var(--text-dim); white-space: pre-wrap; }
.more { margin: 0; color: var(--text-faint); font-size: var(--text-sm); }
</style>
