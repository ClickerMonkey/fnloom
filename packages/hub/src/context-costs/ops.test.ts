/**
 * Every cost-bearing context operation names what it was for: the metadata model's wording of an item carries its
 * group and owner, a decider splitting questions over calls gives each call only its own shares, and items'
 * attributions come from where they live. (The crawl's and the search decision's sites are checked in their own tests;
 * the hooks' writing of shares and days in `execution/ai.test.ts`.)
 */
import { describe, expect, it } from 'vitest';
import { ActorId, itemAttribution, itemShare, QualifiedName, type ContextRecord } from '@fnloom/core';
import { contextRecord } from '../contextor/testing.ts';
import { MetadataExtractor } from '../questions/metadata.ts';
import { batchSite } from '../models/decide.ts';
import type { ModelSite } from '../models/index.ts';

const ALICE = ActorId.parse('act_alice');

function memory(name: string, group?: string): ContextRecord {
  const record = contextRecord(QualifiedName.parse(name), { description: 'Lunch is at noon.', content: 'Lunch is at noon on weekdays.', origin: { type: 'memory', author: ALICE, scope: { to: 'user', user: ALICE } } });
  return group === undefined ? record : { ...record, group };
}

describe('context cost attribution of each operation', () => {
  it('words an item as its group’s and owner’s spend', async () => {
    const sites: ModelSite[] = [];
    const extractor = new MetadataExtractor({
      llm: () => ({
        chat: (_input, site) => {
          sites.push(site);
          return Promise.resolve({ value: JSON.stringify({ questions: [{ question: 'When is lunch?', when: 'When planning the day', askedBy: 'person', validUntil: '', answer: 'Noon.' }] }), call: 'mdl_1', cost: 0.01, model: 'small' });
        },
      }),
      model: () => Promise.resolve({ model: 'small', provider: 'openai' }), clock: () => 0,
    });
    await extractor.extract(memory('hub/lunch', 'grp_team'), AbortSignal.timeout(1000));
    expect(sites).toEqual([{ purpose: 'context-metadata', attribution: { op: 'wording', group: 'grp_team', owner: ALICE, item: 'hub/lunch' } }]);
  });

  it('attributes an item to its home group and owner, and a share by its weight and question', () => {
    expect(itemAttribution(memory('hub/lunch'), 'dupe-check', { actor: ALICE, receipt: undefined })).toEqual({ op: 'dupe-check', group: `people/${ALICE}`, owner: ALICE, item: 'hub/lunch', actor: ALICE });
    expect(itemShare(memory('hub/lunch', 'shared'), 12, 'q3')).toEqual({ item: 'hub/lunch', group: 'shared', owner: ALICE, weight: 12, question: 'q3' });
  });

  it('gives each decide call only the shares of the questions it asks', () => {
    const site: ModelSite = { purpose: 'ctx_crawl', attribution: { op: 'crawl' }, shares: [{ item: 'hub/a', question: 'link0', weight: 1 }, { item: 'hub/b', question: 'link1', weight: 1 }, { group: 'shared', weight: 1 }] };
    expect(batchSite(site, ['link1']).shares).toEqual([{ item: 'hub/b', question: 'link1', weight: 1 }, { group: 'shared', weight: 1 }]);
    expect(batchSite({ purpose: 'x' }, ['link0'])).toEqual({ purpose: 'x' });
  });
});
