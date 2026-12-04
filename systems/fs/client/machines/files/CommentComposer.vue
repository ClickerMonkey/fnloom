<script setup lang="ts">
/**
 * The comment box (hitl's composer in `review.js`): what it is about, the words, and up to eight photos picked from the
 * camera or the library, shrunk on the device before they are sent and shown as thumbnails to remove. Ctrl+Enter
 * sends.
 */
import { computed, ref } from 'vue';
import { PHOTOS_MAX } from '../../../shared/files-page.ts';
import type { PhotoData } from './api.ts';
import { shrinkPhoto } from './ink.ts';
import { useFiles } from './state.ts';

/** `photos` is on unless turned off: every comment box takes photos (the file's and a marked area's). */
const props = withDefaults(defineProps<{ title: string; quote?: string | undefined; busy?: boolean; placeholder?: string; photos?: boolean }>(), {
  quote: undefined, placeholder: 'What should change, or what do you want to know?', photos: true,
});
const emit = defineEmits<{ submit: [{ body: string; photos: PhotoData[] }]; cancel: [] }>();
const { ui, host } = useFiles();

const body = ref('');
const picked = ref<Array<PhotoData & { url: string }>>([]);
const reading = ref(false);
const room = computed(() => PHOTOS_MAX - picked.value.length);

async function pick(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.files === null) { return; }
  const files = [...input.files].slice(0, room.value);
  if (input.files.length > files.length) { host.notify.error(`A comment takes at most ${PHOTOS_MAX} photos`); }
  reading.value = true;
  for (const file of files) {
    try {
      picked.value = [...picked.value, await shrinkPhoto(file)];
    } catch (error) {
      host.notify.error('Couldn\'t add that photo', error instanceof Error ? error.message : String(error));
    }
  }
  reading.value = false;
  input.value = '';
}

function send(): void {
  const text = body.value.trim();
  if (text === '' || props.busy) { return; }
  emit('submit', { body: text, photos: picked.value.map(({ mime, data }) => ({ mime, data })) });
}
function keys(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); }
  if (event.key === 'Escape') { emit('cancel'); }
}
</script>

<template>
  <form class="composer" @submit.prevent="send" @keydown="keys">
    <p class="title">{{ title }}</p>
    <pre v-if="quote" class="quote">{{ quote }}</pre>
    <component :is="ui.Textarea" v-model="body" label="Comment" hide-label :placeholder="placeholder" :rows="3" :max-rows="12" />
    <div v-if="picked.length > 0" class="thumbs">
      <span v-for="(photo, i) in picked" :key="i" class="thumb">
        <img :src="photo.url" alt="A photo to send" />
        <button type="button" class="remove" :aria-label="`Remove photo ${i + 1}`" @click="picked = picked.filter((_, at) => at !== i)">×</button>
      </span>
    </div>
    <div class="actions">
      <label v-if="photos && room > 0" class="photo">
        <component :is="ui.Icon" name="image" :size="16" />
        <span>{{ reading ? 'Adding…' : 'Photo' }}</span>
        <input type="file" accept="image/*" multiple hidden @change="pick" />
      </label>
      <span class="grow" />
      <component :is="ui.Button" variant="ghost" size="sm" @click="emit('cancel')">Cancel</component>
      <component :is="ui.Button" variant="primary" size="sm" type="submit" :loading="busy" :disabled="body.trim() === '' || reading">Comment</component>
    </div>
  </form>
</template>

<style scoped>
.composer { display: grid; gap: var(--space-2); min-width: 0; padding: var(--space-3); border: 1px solid var(--accent); border-radius: var(--radius); background: var(--surface); font-family: var(--font, inherit); }
.title { margin: 0; color: var(--text-dim); font-size: var(--text-xs); font-weight: 600; }
.quote { margin: 0; max-height: 8em; overflow: auto; padding: 4px var(--space-2); border-left: 3px solid var(--accent); background: var(--surface-2); font: var(--text-xs)/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.thumbs { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.thumb { position: relative; width: 64px; height: 64px; border-radius: var(--radius-sm, 6px); overflow: hidden; border: 1px solid var(--border); }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.remove { position: absolute; top: 2px; right: 2px; width: 20px; height: 20px; border: 0; border-radius: 50%; background: rgba(0, 0, 0, 0.6); color: #fff; font-size: 14px; line-height: 1; cursor: pointer; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.photo { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border: 1px solid var(--border); border-radius: var(--radius); color: var(--text); font-size: var(--text-sm); cursor: pointer; }
.photo:hover { border-color: var(--accent); }
.grow { flex: 1; }
</style>
