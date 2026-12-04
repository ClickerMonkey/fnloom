/**
 * Image actions as the picture component sees them: what a click on a picture can do, grouped (open, chat, edit,
 * share), each with its words, icon and what it runs. The app provides the source (`IMAGE_ACTIONS`): its own actions
 * (Open large, Download, Copy, Add to chat, Mark up, Ask about this) and the ones loaded systems add
 * (`client({ imageActions })`). Without a source a picture still opens large, downloads and copies.
 *
 * A chat provides `IMAGE_CHAT` around its thread, so "Add to chat" there puts the picture in that chat's composer.
 */
import type { ContentRef, Json, Markup, QualifiedName, ResourceUri } from '@fnloom/core';
import type { AttachOptions, ImageActionView, RunOutcome } from '@fnloom/sdk';
import type { InjectionKey } from 'vue';
import type { IconName } from '../icons.ts';

/** The groups actions sit in, in the order the action bar and menu show them. */
export const IMAGE_ACTION_GROUPS = ['open', 'chat', 'edit', 'share'] as const;
export type ImageActionGroup = (typeof IMAGE_ACTION_GROUPS)[number];

/** One action on one picture, ready to run. */
export interface ImageActionItem {
  /** Unique among a picture's actions (`app:download`, `images:edit`). */
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly group: ImageActionGroup;
  run(): Promise<void> | void;
}

/** What a picture knows about where it is shown, for its actions. */
export interface ImageActionContext {
  /** Open the picture large (the lightbox). */
  readonly open: () => void;
  /** The chat around the picture, if it is shown in one. */
  readonly chat: ImageChat | undefined;
  /**
   * In the composer: the staged picture's marks, read and set (Mark up there changes the chip's marks rather than
   * adding the picture again).
   */
  readonly staged?: { readonly markup: Markup | undefined; mark(markup: Markup | undefined): void };
}

/** Where the actions come from. */
export interface ImageActionsSource {
  actions(view: ImageActionView, context: ImageActionContext): ImageActionItem[];
}

/** The chat a picture is shown in: its session, and putting a picture or words in its composer. */
export interface ImageChat {
  readonly session: string;
  attach(picture: ContentRef | ResourceUri, options?: AttachOptions & { readonly preview?: string }): Promise<boolean>;
  ask(text: string, send: boolean): Promise<boolean>;
  /** Run a fn as the person's own run in this chat; resolves with how it ended. */
  run(fn: QualifiedName, args: Json): Promise<RunOutcome>;
}

/** The app's image actions (provided once, at the app's root). */
export const IMAGE_ACTIONS: InjectionKey<ImageActionsSource> = Symbol('image-actions');
/** How a picture given as a hub resource's uri gets an address to draw from (the app provides it). */
export const IMAGE_RESOLVER: InjectionKey<(uri: ResourceUri) => Promise<string>> = Symbol('image-resolver');
/** The chat around a picture (provided by a chat's thread). */
export const IMAGE_CHAT: InjectionKey<ImageChat> = Symbol('image-chat');

/** Actions in their groups, in group order (empty groups left out), for drawing with a line between groups. */
export function groupActions(items: readonly ImageActionItem[]): ImageActionItem[][] {
  return IMAGE_ACTION_GROUPS.map((group) => items.filter((item) => item.group === group)).filter((list) => list.length > 0);
}

/** Download a picture from its address, saved as `name`. */
export function downloadPicture(src: string, name: string): void {
  const link = document.createElement('a');
  link.href = src;
  link.download = name;
  link.rel = 'noopener';
  link.click();
}

/** Whether this browser can put a picture on the clipboard. */
export function canCopyPictures(): boolean {
  return typeof ClipboardItem !== 'undefined' && typeof navigator !== 'undefined' && hasClipboardWrite(navigator.clipboard);
}

/** Whether a clipboard (absent in insecure pages) can write. */
function hasClipboardWrite(clipboard: Clipboard | undefined): boolean {
  return typeof clipboard?.write === 'function';
}

/**
 * Put a picture on the clipboard (as PNG, which every browser takes; other types are redrawn as PNG). False when the
 * browser refused or couldn't read the picture.
 */
export async function copyPicture(src: string): Promise<boolean> {
  if (!canCopyPictures()) { return false; }
  try {
    const png = (async (): Promise<Blob> => {
      const response = await fetch(src);
      const blob = await response.blob();
      if (blob.type === 'image/png') { return blob; }
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
      return await new Promise<Blob>((resolve, reject) => { canvas.toBlob((b) => { if (b === null) { reject(new Error('no PNG')); } else { resolve(b); } }, 'image/png'); });
    })();
    // the item is made at once (Safari wants the write inside the click), its bytes follow
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  } catch {
    return false;
  }
}

/** The actions a picture has with no app around it (a test, a bare page): open, download, copy. */
export const PLAIN_IMAGE_ACTIONS: ImageActionsSource = {
  actions: (view, context) => [
    { id: 'app:open', label: 'Open large', icon: 'maximize', group: 'open', run: context.open },
    { id: 'app:download', label: 'Download', icon: 'download', group: 'share', run: () => { downloadPicture(view.src, view.name); } },
  ],
};
