/**
 * The connect page's cards (`instanceCards`): an instance-scoped system's (the mcp system: one card per server, with
 * the person's own connection, and a shared sign-in only an admin connects), and a key-scoped one's (the api system:
 * one card per service, with the person's own and the shared connections, and the host a token goes to).
 */
import { ActorId, ConnectKey, ConnectPage, mintId } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { instanceCards, scopedPage } from './logic.ts';

describe('connect page instance cards', () => {
  it('lists instances with their own connections, and only an admin connects a shared sign-in', () => {
    const page = ConnectPage.parse({
      system: 'mcp', ready: true, decl: { title: 'MCP servers', description: '', how: { flow: 'oauth' }, settings: { name: 'obj', props: {} }, fns: {}, scope: 'instance' },
      connections: [{ id: 'cnx_1', system: 'mcp', instance: 'linear', owner: 'act_me', status: 'connected', settings: {}, fns: {}, share: { visibility: 'private', with: [] }, createdAt: 1, updatedAt: 1 }],
      instances: [
        { instance: 'linear', label: 'Linear', connect: { flow: { flow: 'oauth' }, share: false, title: 'Sign in to Linear' } },
        { instance: 'docs', label: 'Docs', connect: { share: true, flow: { flow: 'oauth' }, title: 'Sign in to Docs' } },
        { instance: 'local', label: 'A local one', connect: { share: false, title: 'Nothing to do' } },
      ],
    });
    const cards = instanceCards(page, ActorId.parse('act_me'), false);
    expect(cards.map((c) => [c.id, c.flow, c.mayConnect, c.own?.id])).toEqual([
      ['local', 'none', false, undefined], ['docs', 'oauth', false, undefined], ['linear', 'oauth', true, 'cnx_1'],
    ]);
    expect(instanceCards(page, undefined, true).find((c) => c.id === 'docs')?.mayConnect).toBe(true);
  });
});

describe('the connect page of a key-scoped system', () => {
  it('shows a card per service, with the person\'s own and the shared connections to it', () => {
    const me = ActorId.parse('act_me');
    const admin = ActorId.parse('act_admin');
    const connection = (owner: ActorId, key: string) => ({
      id: mintId('connection'), system: 'api', key: ConnectKey.parse(key), owner, status: 'connected' as const, settings: {}, fns: {},
      share: { visibility: owner === admin ? 'public' as const : 'private' as const, with: [] }, createdAt: 1, updatedAt: 1,
    });
    const page = ConnectPage.parse({
      system: 'api', ready: true,
      decl: { title: 'API sign-ins', description: '', how: { flow: 'oauth' }, settings: { name: 'obj', props: {} }, fns: {}, scope: 'key', keys: { type: 'api/Service' } },
      connections: [connection(me, 'tracker'), connection(admin, 'board')],
      keys: [
        { key: ConnectKey.parse('tracker'), label: 'Tracker', host: 'tracker.test', connect: { flow: { flow: 'form', form: { name: 'obj', props: {} } }, share: false, title: 'Connect to Tracker' } },
        { key: ConnectKey.parse('board'), label: 'Board', connect: { flow: { flow: 'form', form: { name: 'obj', props: {} } }, share: true, title: 'Set Board\'s sign-in for everyone' } },
      ],
    });
    expect(scopedPage(page)).toBe(true);
    const cards = instanceCards(page, me, false);
    expect(cards.map((card) => [card.id, card.target, card.own?.owner, card.shared.map((c) => c.owner), card.mayConnect])).toEqual([
      ['board', { key: 'board' }, undefined, [admin], false],
      ['tracker', { key: 'tracker' }, me, [], true],
    ]);
    // the host a token goes to is on the card, before anyone types one
    expect(cards.map((card) => card.host)).toEqual([undefined, 'tracker.test']);
  });
});
