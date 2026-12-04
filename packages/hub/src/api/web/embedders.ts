/**
 * The index's embedders (admins): the pair with every embedder and why it can't be picked, the served space and the
 * one being built, and each pool's instances; and choosing the pair (`core/embedders.ts`, `index/embedder-setting.ts`).
 */
import { plugin } from '@ayepi/plugin';
import { embedderSlice } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { FullHandlers } from './access.ts';
import type { systemsPlugin } from './systems.ts';

/** The embedder plugin. Requires the systems plugin, which binds `adminOnly`. */
export function embedderPlugin(hub: HubServices, systems: ReturnType<typeof systemsPlugin>) {
  return plugin({ name: 'web.embedder', spec: embedderSlice, requires: [systems] })
    .handlers((): FullHandlers<typeof embedderSlice> => ({
      embedder: () => hub.index.choices.view(),
      setEmbedder: ({ data, user }) => hub.index.choices.set(data, user.id),
    }));
}
