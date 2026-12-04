/**
 * Live events between two hubs on one pub/sub channel: what one hub's browsers hear reaches the other hub's remote bus
 * (and its merged bus, which the browser relay listens to), never its own bus; a hub never hears its own batches back;
 * events that stay inside one process don't cross; with no channel the relay is off.
 */
import { memoryPubSub } from '@ayepi/work';
import { ActorId, MessageId, mintId, SessionId, SystemName } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { RecordingBus, memoryLog, settle } from '../testing.ts';
import type { HubEvents } from '../bus.ts';
import { BusRelay, coalesce } from './relay.ts';
import { crossHubEvents } from '../api/events.ts';

const notice = (title: string): HubEvents['system.notice'] => ({ system: SystemName.parse('fs'), title, body: '' });

describe('the bus relay', () => {
  it('carries the events browsers hear to the other hub, never back to its own bus', async () => {
    const pubsub = memoryPubSub();
    const busA = new RecordingBus();
    const busB = new RecordingBus();
    const a = new BusRelay({ bus: busA, pubsub, boot: 'hub_a', events: crossHubEvents(), log: memoryLog().log, flushEvery: 5 });
    const b = new BusRelay({ bus: busB, pubsub, boot: 'hub_b', events: crossHubEvents(), log: memoryLog().log, flushEvery: 5 });
    expect(a.on).toBe(true);
    const stopA = a.start();
    const stopB = b.start();
    const heardRemote: string[] = [];
    const heardMerged: string[] = [];
    b.remote.subscribe('capabilities.changed', () => { heardRemote.push('capabilities'); });
    b.merged.subscribe('capabilities.changed', () => { heardMerged.push('capabilities'); });
    b.merged.subscribe('access.ended', (ended) => { heardMerged.push(`ended:${ended.user}`); });
    const ownRemote: string[] = [];
    a.remote.subscribe('capabilities.changed', () => { ownRemote.push('own'); });

    busA.publish('capabilities.changed', {});
    busA.publish('access.ended', { user: ActorId.parse('act_1') });
    // an event only one process cares about stays there
    busA.publish('system.notice', notice('local'));
    await settle(60);
    expect(heardRemote).toEqual(['capabilities']);
    expect(heardMerged).toEqual(['capabilities', 'ended:act_1']);
    expect(ownRemote).toEqual([]);
    // b's own bus never hears a's events (nothing on b acts twice on a's work)
    expect(busB.of('capabilities.changed')).toHaveLength(0);
    expect(b.remote.listenerCount('system.notice')).toBe(0);

    // b's own events reach b's merged bus straight from its bus
    busB.publish('capabilities.changed', {});
    await settle(60);
    expect(heardMerged).toEqual(['capabilities', 'ended:act_1', 'capabilities']);
    stopA();
    stopB();
  });

  it('ignores what isn\'t a batch, and an event it doesn\'t relay', async () => {
    const pubsub = memoryPubSub();
    const bus = new RecordingBus();
    const relay = new BusRelay({ bus, pubsub, boot: 'hub_b', events: ['capabilities.changed'], log: memoryLog().log });
    relay.start();
    const heard: string[] = [];
    relay.remote.subscribe('capabilities.changed', () => { heard.push('yes'); });
    void pubsub.publish('not json');
    void pubsub.publish(JSON.stringify({ kind: 'cancel', id: 'w1' }));
    void pubsub.publish(JSON.stringify({ kind: 'fnloom.bus', boot: 'hub_a', events: [['identity', {}], ['capabilities.changed', {}]] }));
    await settle(20);
    expect(heard).toEqual(['yes']);
    relay.stop();
  });

  it('is off without a channel', () => {
    const relay = new BusRelay({ bus: new RecordingBus(), pubsub: undefined, boot: 'hub_a', events: crossHubEvents(), log: memoryLog().log });
    expect(relay.on).toBe(false);
    relay.start()();
  });
});

const MSG_1 = mintId('message');
const MSG_2 = mintId('message');

describe('a relay with no other hub', () => {
  it('gathers and publishes nothing while alone, and joins streamed text per message in a batch', async () => {
    const pubsub = memoryPubSub();
    let others = false;
    const busA = new RecordingBus();
    const a = new BusRelay({ bus: busA, pubsub, boot: 'hub_a', events: crossHubEvents(), log: memoryLog().log, flushEvery: 5, active: () => others });
    const b = new BusRelay({ bus: new RecordingBus(), pubsub, boot: 'hub_b', events: crossHubEvents(), log: memoryLog().log, flushEvery: 5 });
    a.start();
    b.start();
    const published: string[] = [];
    pubsub.subscribe((message) => { published.push(message); });
    const tokens: string[] = [];
    b.remote.subscribe('message.token', ({ text }) => { tokens.push(text); });
    busA.publish('capabilities.changed', {});
    await settle(30);
    expect(published).toEqual([]);
    others = true;
    const at = { session: SessionId.parse('ses_1'), message: MessageId.parse(MSG_1) };
    busA.publish('message.token', { ...at, text: 'Hel' });
    busA.publish('message.token', { ...at, text: 'lo' });
    busA.publish('message.token', { ...at, message: MessageId.parse(MSG_2), text: '!' });
    await settle(30);
    expect(published).toHaveLength(1);
    expect(tokens).toEqual(['Hello', '!']);
    a.stop();
    b.stop();
  });

  it('joins only consecutive streamed text for the same message', () => {
    expect(coalesce([
      ['message.token', { session: 's', message: 'm', text: 'a' }], ['message.token', { session: 's', message: 'm', text: 'b' }],
      ['run.update', { run: 'r' }], ['message.token', { session: 's', message: 'm', text: 'c' }], ['message.reasoning', { session: 's', message: 'm', text: 'd' }],
    ])).toEqual([
      ['message.token', { session: 's', message: 'm', text: 'ab' }], ['run.update', { run: 'r' }],
      ['message.token', { session: 's', message: 'm', text: 'c' }], ['message.reasoning', { session: 's', message: 'm', text: 'd' }],
    ]);
  });
});
