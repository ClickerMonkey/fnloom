/**
 * Pairing by code (admin systems): a throwaway system started here connects without a token, its pairing card shows
 * the code it was given, and approving it connects the system. The system is stopped and removed afterwards. Against
 * the mock hub (which runs no system link) the request it always has waiting is approved instead.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemName, type PairingRequest } from '@fnloom/core';
import { system } from '@fnloom/sdk';
import { serve } from '@fnloom/sdk/server';
import { waitFor } from '../../scripts/hub-client.ts';
import { check, feature, find, open, settle, show, tid, type FeatureContext } from '../kit.ts';

/** A throwaway system that asks to pair by code, and its request; none against the mock hub. */
async function pairingSystem(ctx: FeatureContext): Promise<{ name: SystemName; pairing: PairingRequest; stop: () => Promise<void> }> {
  const { api } = ctx;
  if (ctx.mock) {
    const waiting = await waitFor('the system the mock has waiting', async () => (await api.hub.call('pairings', { status: 'pending' })).find((p) => p.method === 'code' && p.expiresAt > Date.now()), { timeout: 20_000, every: 250 });
    return { name: waiting.name, pairing: waiting, stop: () => Promise.resolve() };
  }
  const name = SystemName.parse(`uipair${Date.now().toString(36)}`);
  const state = mkdtempSync(join(tmpdir(), 'harness-ui-pair-'));
  const hub = new URL('/link', ctx.url('/'));
  hub.protocol = hub.protocol === 'https:' ? 'wss:' : 'ws:';
  const running = await serve(system(name, { description: 'A throwaway system the UI tests pair.' }), {}, { hub: hub.toString(), state, version: '0.0.1' });
  const stop = async (): Promise<void> => {
    await running.stop();
    await api.hub.call('removeSystem', { system: name }).catch(() => undefined);
    rmSync(state, { recursive: true, force: true });
  };
  try {
    const pairing = await waitFor(`${name} to ask to pair`, async () => (await api.hub.call('pairings', { status: 'pending' })).find((p) => p.name === name), { timeout: 20_000, every: 250 });
    return { name, pairing, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export default feature({
  id: 'pairing', ref: 'admin systems', title: 'Approve a system that pairs by code',
  async run(ctx) {
    const { page } = ctx;
    const { name, pairing, stop } = await pairingSystem(ctx);
    try {
      check(pairing.method === 'code' && pairing.code !== undefined, 'a system without a token pairs by code');
      await open(ctx, '/admin/systems', tid('systems'));
      const card = tid(`pairing-${pairing.id}`);
      await page.waitForSelector(card, { timeout: 20_000 });
      const shown = await page.$eval(`${card} ${tid('pairing-code')}`, (el) => el.textContent.replace(/\s/g, ''));
      check(shown === pairing.code.replace(/\s+/g, ''), `the card shows the code the system was given (${shown}, expected ${pairing.code})`);
      await show(page, card);
      await ctx.shot('waiting');
      await page.click(`${card} ${tid('pairing-approve')}`);
      await page.waitForFunction((selector) => document.querySelector(selector) === null, { timeout: 20_000 }, card);
      await find(page, `system-${name}`, 20_000);
      await page.waitForFunction((selector) => !(document.querySelector(selector)?.textContent ?? '').toLowerCase().includes('pairing'), { timeout: 20_000 }, tid(`system-${name}`));
      await show(page, tid(`system-${name}`));
      await settle(page);
      await ctx.shot('paired');
    } finally {
      await stop();
    }
  },
});
