/**
 * The image actions slot (`client({ imageActions })`, images plan § 6): every action must be listed in the contract's
 * contributes under `hub/image-actions` (so the app loads the build for pictures), the runtime offers only the actions
 * whose `offered` says yes for a picture, and one whose `offered` throws is left out without taking the others away.
 */
import { mintId, ResourceUri } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { client, HUB_IMAGE_ACTIONS, imageAction, type ImageActionEntry, type ImageActionView } from './client.ts';
import { ClientRuntime, type ClientBridge } from './client-runtime.ts';
import { hub } from './hub.ts';
import { system } from './system.ts';

const bridge: ClientBridge = {
  online: () => true,
  act: () => Promise.resolve(mintId('delivery')),
  submit: () => Promise.resolve(mintId('delivery')),
  invoke: () => Promise.resolve(mintId('run')),
  follow: () => Promise.resolve(true),
};

const painter = system('painter', {
  description: 'Paints.',
  contributes: [imageAction({ name: 'repaint', label: 'Repaint', icon: 'palette' }), imageAction({ name: 'broken', label: 'Broken' })],
});

const repaint: ImageActionEntry = { label: 'Repaint', icon: 'palette', group: 'edit', offered: (view) => view.where !== 'composer' && view.uri !== undefined, run: () => Promise.resolve() };
const broken: ImageActionEntry = { label: 'Broken', offered: () => { throw new Error('no'); }, run: () => Promise.resolve() };

const CAT = ResourceUri.parse('hub://resources/uploads/2026-12-03/cat.png');
const view = (over: { where?: ImageActionView['where']; hub?: boolean } = {}): ImageActionView => ({
  src: 'blob:x', name: 'cat.png', mime: 'image/png', where: over.where ?? 'message', ...(over.hub === false ? {} : { uri: CAT }),
});

describe('client({ imageActions })', () => {
  it('lists the registry and the Markup type in the hub contract, and makes contributions under it', () => {
    expect(Object.keys(hub.registries)).toContain('image-actions');
    expect(Object.keys(hub.defs.types)).toContain('Markup');
    expect(imageAction({ name: 'repaint', label: 'Repaint' })).toEqual({ registry: HUB_IMAGE_ACTIONS, name: 'repaint', label: 'Repaint' });
  });

  it('refuses an action the contract does not list in contributes', () => {
    const bare = system('bare', { description: 'Bare.' });
    expect(() => client(bare, { imageActions: { repaint } })).toThrow(/image action repaint is not in the contract's contributes/);
  });

  it('offers only what each action says fits the picture, with its system and name, and skips one that throws', () => {
    const runtime = new ClientRuntime(bridge);
    runtime.register(client(painter, { imageActions: { repaint, broken } }));
    expect(runtime.imageActions(view()).map((a) => [a.system, a.name, a.label, a.group])).toEqual([['painter', 'repaint', 'Repaint', 'edit']]);
    expect(runtime.imageActions(view({ where: 'composer' }))).toEqual([]);
    expect(runtime.imageActions(view({ hub: false }))).toEqual([]);
  });
});
