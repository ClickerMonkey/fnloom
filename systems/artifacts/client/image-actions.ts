/**
 * The artifacts system's image action: "Put in a document" on any picture the hub holds. It puts a prepared request
 * in the chat's composer (the open chat, or outside one the chat the person picks): the picture written as the
 * Markdown a document takes (`![caption](<its uri>)`), for the person to say which document and where, and the agent
 * adds it with the document's ops (a picture of the images library it may write as `images:<id>`, as the guide says).
 */
import type { ImageActionEntry, ImageActionView } from '@fnloom/sdk';

/** The words before the picture in the composer. */
export const PUT_IN_DOCUMENT = 'Put this picture in a document';

/** A picture's caption for Markdown: its name without the extension, with no brackets that would end it. */
export function captionOf(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, '').replace(/[[\]]/g, ' ').trim() || 'Picture';
}

/** The request put in the composer for a picture. */
export function putRequest(view: Pick<ImageActionView, 'name' | 'uri'>): string {
  return `${PUT_IN_DOCUMENT}: ![${captionOf(view.name)}](${view.uri ?? ''})\nWhich document, and where: `;
}

/** The artifacts system's actions, by the names its contract lists under `hub/image-actions`. */
export const IMAGE_ACTIONS: Readonly<Record<'put_in_document', ImageActionEntry>> = {
  put_in_document: {
    label: 'Put in a document', icon: 'file', group: 'share',
    // a picture the hub holds (the app imports an outside one first), not one still in the composer
    offered: (view) => view.uri !== undefined && view.where !== 'composer' && view.mime.startsWith('image/'),
    async run(view, host) {
      if (view.uri === undefined) { return; }
      const asked = await host.ask(putRequest(view), false);
      if (!asked) { host.notify("Couldn't put the request in a chat.", 'warn'); }
    },
  },
};
