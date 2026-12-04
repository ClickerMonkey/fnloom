/**
 * How wide a visual is drawn, followed live: product's phone rules key on the visual's own width (a table in a narrow
 * chat pane is a phone table), not the viewport's. A chart hands its image export to the result view through the
 * sdk's `VISUAL_IMAGE` slot.
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/** Below this width a visual follows the phone rules: legends at the bottom, tables as cards, no zoom slider. */
export const PHONE_WIDTH = 600;

/** An element's width, updated as it resizes (0 until mounted, and where there is no `ResizeObserver`). */
export function useWidth(element: Readonly<Ref<HTMLElement | null>>): Readonly<Ref<number>> {
  const width = ref(0);
  let observer: ResizeObserver | undefined;
  onMounted(() => {
    const el = element.value;
    if (el === null) { return; }
    width.value = el.clientWidth;
    if (typeof ResizeObserver === 'undefined') { return; }
    observer = new ResizeObserver(([entry]) => { if (entry !== undefined) { width.value = entry.contentRect.width; } });
    observer.observe(el);
  });
  onBeforeUnmount(() => { observer?.disconnect(); });
  return width;
}

