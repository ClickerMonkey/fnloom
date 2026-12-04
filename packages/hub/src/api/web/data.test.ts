/**
 * The data slice over the web API (`data.ts`): each endpoint runs the hub's data service as the signed-in person (their
 * actor and access scope), and answers in the slice's shapes: a record that isn't there is an empty answer, a removal
 * says whether it removed one.
 */
import { DataRecord, mintId, QualifiedName, type ActorId } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { rig, webRig } from '../testing/rig.ts';

const TASK = QualifiedName.parse('todo/Task');
const ID = mintId('record');

describe('the data endpoints', () => {
  it('runs each data operation as the signed-in person and answers in the slice\'s shapes', async () => {
    const asked: Array<{ op: string; actor: ActorId; scoped: boolean }> = [];
    const record = DataRecord.parse({ id: ID, type: TASK, value: { title: 'Milk' }, title: 'Milk', version: 1, createdAt: 1, updatedAt: 1 });
    const as = (op: string, asker: { actor: ActorId; access: unknown }) => { asked.push({ op, actor: asker.actor, scoped: asker.access !== undefined }); };
    const r = await rig({
      data: {
        sets: (_query, asker) => { as('sets', asker); return Promise.resolve({ items: [] }); },
        find: (_query, asker) => { as('find', asker); return Promise.resolve({ items: [record] }); },
        get: (query, asker) => { as('get', asker); return Promise.resolve(query.id === ID ? record : undefined); },
        table: (_query, asker) => { as('table', asker); return Promise.resolve({ columns: [], rows: [], offset: 0, truncated: false, sort: [] }); },
        save: (_save, asker) => { as('save', asker); return Promise.resolve(record); },
        update: (_update, asker) => { as('update', asker); return Promise.resolve({ ...record, version: 2 }); },
        remove: (remove, asker) => { as('remove', asker); return Promise.resolve(remove.id === ID); },
        versions: (_query, asker) => { as('versions', asker); return Promise.resolve({ items: [] }); },
      },
    });
    const web = await webRig(r);
    const tokens = await web.admin();
    const signed = web.as(tokens);
    expect(await web.client.call('dataSets', {}, signed)).toEqual({ items: [] });
    expect((await web.client.call('records', { type: TASK }, signed)).items).toEqual([record]);
    expect(await web.client.call('record', { type: TASK, id: ID }, signed)).toEqual({ record });
    expect(await web.client.call('record', { type: TASK, id: mintId('record') }, signed)).toEqual({});
    expect(await web.client.call('recordTable', { type: TASK }, signed)).toMatchObject({ rows: [] });
    expect(await web.client.call('saveRecord', { type: TASK, value: { title: 'Milk' } }, signed)).toEqual(record);
    expect(await web.client.call('updateRecord', { type: TASK, id: ID, set: { title: 'Oat milk' } }, signed)).toMatchObject({ version: 2 });
    expect(await web.client.call('removeRecord', { type: TASK, id: ID }, signed)).toEqual({ removed: true });
    expect(await web.client.call('removeRecord', { type: TASK, id: mintId('record') }, signed)).toEqual({ removed: false });
    expect(await web.client.call('recordVersions', { type: TASK, id: ID }, signed)).toEqual({ items: [] });
    expect(asked.map((one) => one.op)).toEqual(['sets', 'find', 'get', 'get', 'table', 'save', 'update', 'remove', 'remove', 'versions']);
    // every one as the same person, with their access scope
    expect(new Set(asked.map((one) => one.actor)).size).toBe(1);
    expect(asked.every((one) => one.scoped)).toBe(true);
  });
});
