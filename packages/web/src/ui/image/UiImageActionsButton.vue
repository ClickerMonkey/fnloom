<script setup lang="ts">
/**
 * A picture's actions behind one small button (a resource card's corner): the same menu the app's picture opens from
 * its corner, for a place that draws the picture its own way. Open large opens the picture over the page with the
 * action bar under it.
 */
import type { ContentRef, ResourceUri } from '@fnloom/core';
import type { ImageWhere } from '@fnloom/sdk';
import { ref, shallowRef } from 'vue';
import UiIcon from '../UiIcon.vue';
import UiImageViewer from '../UiImageViewer.vue';
import UiPopover from '../UiPopover.vue';
import type { ImageActionItem } from './actions.ts';
import UiImageActionBar from './UiImageActionBar.vue';
import { pictureFileName, usePictureActions } from './use.ts';

const props = withDefaults(defineProps<{
  src: string;
  where: ImageWhere;
  name?: string | undefined;
  mime?: string | undefined;
  uri?: ResourceUri | undefined;
  contentRef?: ContentRef | undefined;
}>(), { name: undefined, mime: undefined, uri: undefined, contentRef: undefined });

const button = ref<HTMLElement | null>(null);
const open = ref(false);
const large = ref(false);
const shown = shallowRef<readonly ImageActionItem[]>([]);
const pictures = usePictureActions(() => ({ src: props.src, where: props.where, name: props.name, mime: props.mime, uri: props.uri, contentRef: props.contentRef }), () => {
  open.value = false;
  shown.value = pictures.list().filter((item) => item.id !== 'app:open');
  large.value = true;
});

function toggle(): void {
  if (open.value) { open.value = false; return; }
  shown.value = pictures.list();
  open.value = shown.value.length > 0;
}
</script>

<template>
  <button
    ref="button" type="button" class="ui-image-actions-button" aria-label="Picture actions" aria-haspopup="menu" :aria-expanded="open ? 'true' : 'false'"
    data-testid="image-menu" @click.stop="toggle"
  >
    <UiIcon name="more" :size="16" />
  </button>
  <UiPopover v-model:open="open" :anchor="button" side="bottom" align="end" role="menu" label="Picture actions">
    <UiImageActionBar :actions="shown" layout="menu" @ran="open = false" />
  </UiPopover>
  <UiImageViewer v-if="large" v-model:open="large" :src="src" :alt="pictureFileName({ name, uri, src })">
    <template v-if="shown.length > 0" #actions>
      <UiImageActionBar :actions="shown" @ran="(id) => { if (id !== 'app:download' && id !== 'app:copy') { large = false; } }" />
    </template>
  </UiImageViewer>
</template>

<style scoped>
.ui-image-actions-button {
  display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-full);
  background: color-mix(in oklab, var(--surface) 86%, transparent); color: var(--text); box-shadow: var(--shadow-sm); backdrop-filter: blur(6px); cursor: pointer;
}
.ui-image-actions-button:focus-visible { outline: none; box-shadow: var(--ring); }
</style>
