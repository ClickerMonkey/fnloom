/**
 * Live events between two hubs on one pub/sub channel: what one hub's browsers hear reaches the other hub's remote bus
 * (and its merged bus, which the browser relay listens to), never its own bus; a hub never hears its own batches back;
 * events that stay inside one process don't cross; with no channel the relay is off.
 */
import { memoryPubSub } from '@ayepi/work';
import { ActorId, SystemName } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { RecordingBus, memoryLog, settle } from '../testing.ts';
import type { HubEvents } from '../bus.ts';
import { BusRelay } from './relay.ts';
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
