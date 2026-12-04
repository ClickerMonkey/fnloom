/**
 * A picture's actions for any component that shows one (the app's picture, the resource viewer's image view, a
 * resource card): the picture as actions see it (`ImageActionView`) and its actions now, from the app's source
 * (`IMAGE_ACTIONS`) and the chat around it (`IMAGE_CHAT`).
 */
import type { ContentRef, ResourceUri, RunId, SessionId } from '@fnloom/core';
import type { ImageActionView, ImageWhere } from '@fnloom/sdk';
import { computed, inject, type ComputedRef } from 'vue';
import { IMAGE_ACTIONS, IMAGE_CHAT, PLAIN_IMAGE_ACTIONS, type ImageActionContext, type ImageActionItem } from './actions.ts';

/** What a component knows of the picture it shows. */
export interface PictureInput {
  readonly src: string;
  readonly name?: string | undefined;
  readonly mime?: string | undefined;
  readonly uri?: ResourceUri | undefined;
  readonly contentRef?: ContentRef | undefined;
  readonly where: ImageWhere;
  readonly session?: SessionId | undefined;
  readonly run?: RunId | undefined;
  readonly outside?: boolean | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly staged?: ImageActionContext['staged'] | undefined;
}

/** A name for a picture with none: its address's last part, or `picture.png`. */
export function pictureFileName(input: Pick<PictureInput, 'name' | 'uri' | 'src'>): string {
  if (input.name !== undefined && input.name !== '') { return input.name; }
  const last = (input.uri ?? input.src).split(/[?#]/)[0]?.split('/').pop() ?? '';
  if (last === '' || input.src.startsWith('data:') || input.src.startsWith('blob:')) { return 'picture.png'; }
  try { return decodeURIComponent(last); } catch { return last; }
}

/** The picture as image actions see it. */
export function pictureView(input: PictureInput): ImageActionView {
  return {
    src: input.src, name: pictureFileName(input), mime: input.mime ?? input.contentRef?.mime ?? 'image/*', where: input.where,
    ...(input.uri === undefined ? {} : { uri: input.uri }), ...(input.contentRef === undefined ? {} : { ref: input.contentRef }),
    ...(input.width === undefined || input.height === undefined ? {} : { width: input.width, height: input.height }),
    ...(input.session === undefined ? {} : { session: input.session }), ...(input.run === undefined ? {} : { run: input.run }),
    ...(input.outside === true ? { outside: true } : {}),
  };
}

/** A picture's actions: its view, and the actions it has now (`open` opens it large). */
export function usePictureActions(input: () => PictureInput, open: () => void): { readonly view: ComputedRef<ImageActionView>; list(): ImageActionItem[] } {
  const source = inject(IMAGE_ACTIONS, PLAIN_IMAGE_ACTIONS);
  const chat = inject(IMAGE_CHAT, undefined);
  const view = computed(() => pictureView(input()));
  return {
    view,
    list(): ImageActionItem[] {
      const staged = input().staged;
      const context: ImageActionContext = { open, chat, ...(staged === undefined ? {} : { staged }) };
      try {
        return source.actions(view.value, context);
      } catch (error) {
        console.warn('ui.image.actions-failed', { error });
        return [];
      }
    },
  };
}
