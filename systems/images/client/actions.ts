/**
 * The images system's image actions: what every picture in the app offers through this system (its action bar when
 * opened large, and its corner menu). Each works on the picture's hub resource (the app imports an outside picture
 * first), and runs as the person's own run where it spends or keeps something, so approvals, cost and undo are as for
 * any run.
 *
 * - **Edit…**: mark the picture up, then put it with its marks in the chat's composer, asking for the change: the
 *   person says what to change and the agent runs `images/edit` with the marks.
 * - **Variations**, **Remove background**: run `images/variations` or `images/remove_background` on it as the
 *   person's own run (`host.run`: in the open chat, or outside one in the chat the person picks), so its approval,
 *   cost, card and undo are the chat's.
 * - **Save to my images** (the only way a chat's picture enters the library, decision `auto-library`): runs
 *   `images/save` the same way. Offered for pictures not in the library already.
 * - **Open in Images**: the image on the Images page (a library picture), or the page offering to keep it.
 */
import { QualifiedName } from '@fnloom/core';
import type { ImageActionEntry, ImageActionHost, ImageActionView } from '@fnloom/sdk';
import { folderOf, hrefForPicture } from './library.ts';

/** Whether a picture is one image models can take (not a vector drawing or an animation). */
function editable(view: ImageActionView): boolean {
  return view.uri !== undefined && /^image\/(png|jpeg|webp)$/.test(view.mime);
}

/** Run one of this system's fns on the picture as the person's own run, and say how it went. */
async function runOn(host: ImageActionHost, fn: string, args: Record<string, string>, done: string): Promise<void> {
  const outcome = await host.run(QualifiedName.parse(fn), args);
  if (outcome.ok) { host.notify(done, 'ok'); } else if (outcome.problem !== '') { host.notify(outcome.problem, 'warn'); }
}

/** The images system's actions, by the names its contract lists under `hub/image-actions`. */
export const IMAGE_ACTIONS: Readonly<Record<'edit' | 'variations' | 'remove_background' | 'save' | 'open', ImageActionEntry>> = {
  edit: {
    label: 'Edit…', icon: 'edit', group: 'edit',
    offered: editable,
    async run(view, host) {
      if (view.uri === undefined) { return; }
      const markup = await host.markup(view, 'show');
      if (markup === undefined) { return; }
      const staged = await host.attach(view.uri, { name: view.name, markup, note: 'Change this picture: ' });
      if (!staged) { host.notify('The picture could not be put in a chat.', 'warn'); }
    },
  },
  variations: {
    label: 'Variations', icon: 'copy', group: 'edit',
    offered: editable,
    run: (view, host) => (view.uri === undefined ? Promise.resolve() : runOn(host, 'images/variations', { image: view.uri }, 'Variations made')),
  },
  remove_background: {
    label: 'Remove background', icon: 'scissors', group: 'edit',
    offered: editable,
    run: (view, host) => (view.uri === undefined ? Promise.resolve() : runOn(host, 'images/remove_background', { image: view.uri }, 'Background removed')),
  },
  save: {
    label: 'Save to my images', icon: 'image', group: 'share',
    offered: (view) => view.uri !== undefined && view.mime.startsWith('image/') && folderOf(view.uri) === undefined,
    async run(view, host) {
      if (view.uri === undefined) { return; }
      await runOn(host, 'images/save', { uri: view.uri, title: view.name.replace(/\.[a-z0-9]+$/i, '') }, 'Saved to your images');
    },
  },
  open: {
    label: 'Open in Images', icon: 'external', group: 'open',
    offered: (view) => view.uri !== undefined && view.mime.startsWith('image/'),
    run(view, host) {
      if (view.uri !== undefined) { host.navigate(hrefForPicture(view.uri)); }
      return Promise.resolve();
    },
  },
};
