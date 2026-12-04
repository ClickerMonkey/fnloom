/**
 * How wide a chart is drawn, followed live: product's phone rules key on the chart's own width (a chart in a narrow
 * chat pane is a phone chart), not the viewport's. And whether the person asks for reduced motion.
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/** Below this width a chart follows the phone rules: legends at the bottom, fewer labels, no zoom slider. */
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

/** Whether a media query matches, followed live (false where there is no `matchMedia`). */
export function useMediaQuery(query: string): Readonly<Ref<boolean>> {
  const matches = ref(false);
  let media: MediaQueryList | undefined;
  const update = (): void => { matches.value = media?.matches ?? false; };
  onMounted(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') { return; }
    media = window.matchMedia(query);
    update();
    media.addEventListener('change', update);
  });
  onBeforeUnmount(() => { media?.removeEventListener('change', update); });
  return matches;
}
