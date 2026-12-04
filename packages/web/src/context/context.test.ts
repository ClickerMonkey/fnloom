/**
 * The context pages: the URL and the drafts (pure), the store on fakes (list, item, links, memory, making from a
 * resource, live changes), the components alone, and both pages mounted in the app at a desktop and a phone width.
 */
import { pickIn } from '../test/pickers.ts';
import { QualifiedName, ResourceUri, SectionKey, type ContextRecord, type LinkTarget, type ShareRule } from '@fnloom/core';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import App from '../app/App.vue';
import { createAppRouter } from '../app/router.ts';
import { links, routes } from '../app/routes.ts';
import { STORES } from '../state/stores.ts';
import { fakeStores } from '../test/fakes.ts';
import ContextRow from './components/ContextRow.vue';
import FoundScores from './components/FoundScores.vue';
import LeftOut from './components/LeftOut.vue';
import { listSearchOf, optionCount, readSearchOptions, scoreLines, SCORE_ABOUT, withPer, writeSearchOptions } from './logic/search-options.ts';
import FromResourceDialog from './components/FromResourceDialog.vue';
import LinkDialog from './components/LinkDialog.vue';
import LinkGroups from './components/LinkGroups.vue';
import MemoryDialog from './components/MemoryDialog.vue';
import {
  bodyText, contextPlaceholder, emptyLinkDraft, filterOf, foundView, MATCHED_WORDS, fromResourceRequest, groupLinks, isFiltered, linkKey, linkRequest, memoryDraft, memoryRequest, memoryUpdate, ONLY_ME, PLAIN_OPTIONS, changedOptions, originOf, readContextQuery, removable, scopeText, sharedFacts, sharedText, sizeText, targetText, weightPercent,
} from './logic/context.ts';
import { targetRoute } from './logic/targets.ts';
import { contextLink, contextRecord, fakeContext, fixtureGraph, T_CONTEXT } from './test/fakes.ts';

const name = (text: string): QualifiedName => QualifiedName.parse(text);
const GUIDE = name('fs/guide');
const EVERYONE = { visibility: 'public', with: [] } as const satisfies ShareRule;
const MEMORY = name('memory/likes-tabs-ab12');

describe('the context URL and drafts', () => {
  it('leaves out of a titled item’s text the title and description its page header shows', () => {
    const decl = { title: 'Kinds', description: 'How kinds work' };
    expect(bodyText('# Kinds\n\nHow kinds work\n\nA kind is declared once.', decl)).toBe('A kind is declared once.');
    expect(bodyText('A kind is declared once.', decl)).toBe('A kind is declared once.');
    // a titled item may say nothing more; an untitled one (a memory reads as its words) keeps its text whole
    expect(bodyText('# Kinds\n\nHow kinds work', decl)).toBe('');
    expect(bodyText('Prefer short answers.', { description: 'Prefer short answers.' })).toBe('Prefer short answers.');
  });

  it('reads the query through its schema, dropping what does not parse', () => {
    expect(readContextQuery({ q: 'origin:memory files', remember: '1' })).toEqual({ q: 'origin:memory files', remember: '1' });
    expect(readContextQuery({ q: '', from: '2' })).toEqual({});
    expect(filterOf({ text: 'tabs' })).toEqual({ query: { text: 'tabs' } });
    expect(filterOf({})).toEqual({});
    expect(isFiltered({})).toBe(false);
    expect(isFiltered({ query: { sort: [{ field: 'name', dir: 'asc' }] } })).toBe(false);
    expect(isFiltered({ query: { filters: [{ field: 'origin', op: 'is', value: 'system' }] } })).toBe(true);
  });

  it('keeps the advanced search options in one written line, dropping what does not parse', () => {
    const written = 'match:text over:content scopes:user,everyone niches:developer names:fs/guide,memory/a per:100';
    const options = readSearchOptions(written);
    expect(options).toEqual({ match: 'text', semanticOver: 'content', scopes: ['user', 'everyone'], niches: ['developer'], names: ['fs/guide', 'memory/a'], per: 100 });
    expect(writeSearchOptions(options)).toBe(written);
    expect(optionCount(options)).toBe(6);
    // defaults are left out; unknown parts and values are dropped
    expect(readSearchOptions('match:hybrid over:question per:7 scopes:nobody names:not-a-name color:red')).toEqual({ match: 'hybrid', semanticOver: 'question' });
    expect(writeSearchOptions({ match: 'hybrid', semanticOver: 'question' })).toBe('');
    // the hub gets the search options without the page size, none when all are defaults; the page size goes in the query
    expect(listSearchOf(options)).toEqual({ match: 'text', semanticOver: 'content', scopes: ['user', 'everyone'], niches: ['developer'], names: ['fs/guide', 'memory/a'] });
    expect(listSearchOf({ per: 25 })).toBeUndefined();
    expect(withPer({ text: 'x' }, { per: 25 })).toEqual({ text: 'x', limit: 25 });
    expect(filterOf({ text: 'x' }, { match: 'text' })).toEqual({ query: { text: 'x' }, search: { match: 'text' } });
    expect(isFiltered({ search: { names: [GUIDE] } })).toBe(true);
    // judging is off unless turned on, and kept in the line like the rest
    expect(readSearchOptions('judge:on')).toEqual({ decide: true });
    expect(readSearchOptions('judge:off')).toEqual({});
    expect(writeSearchOptions({ decide: true, per: 25 })).toBe('judge:on per:25');
    expect(listSearchOf({ decide: true })).toEqual({ decide: true });
  });

  it('says each score of a found row with what it means, the combined rank apart from the fit', () => {
    expect(scoreLines(undefined)).toEqual([]);
    const lines = scoreLines({
      rank: 0.25, similarity: 0.82, matched: 'both',
      scores: { combined: 0.5, words: { position: 2, score: 3.456 }, meaning: { position: 1, similarity: 0.82 }, nicheWeight: 0.5 },
      decision: { by: 'decision', probability: 0.9 },
    });
    expect(lines.map((line) => [line.key, line.value])).toEqual([
      ['combined', '0.5'], ['words', '#2 · score 3.46'], ['meaning', '#1 · 82% similar'], ['niche', '× 0.5'], ['decision', 'Decision model: 90% likely'],
    ]);
    expect(lines[0]?.about).toBe(SCORE_ABOUT.combined);
    // an older hub's hit (no breakdown) still reads its rank and fit; an LLM's verdict reads its reason
    expect(scoreLines({ rank: 1, similarity: 0.4, decision: { by: 'llm', note: 'fits' } }).map((line) => line.value)).toEqual(['1', '40% similar', 'LLM: fits']);
  });

  it('makes links for every target the app has a page for', () => {
    expect(links.contextItem(GUIDE)).toEqual({ name: 'context-item', params: { system: 'fs', local: 'guide' } });
    expect(links.context({ q: 'origin:memory tabs' })).toEqual({ name: 'context', query: { q: 'origin:memory tabs' } });
    expect(targetRoute({ kind: 'context', name: GUIDE }, false)).toEqual(links.contextItem(GUIDE));
    expect(targetRoute({ kind: 'fn', name: name('fs/read') }, false)).toBeUndefined();
    expect(targetRoute({ kind: 'fn', name: name('fs/read') }, true)).toEqual(links.fn(name('fs/read')));
    expect(targetRoute({ kind: 'type', name: name('fs/path') }, true)).toBeUndefined();
    expect(targetRoute({ kind: 'resource', uri: ResourceUri.parse('fs://work/a.md') }, false)).toEqual(links.resources({ uri: 'fs://work/a.md' }));
  });

  it('says what a record and a link are in words', () => {
    const { records, links: edges } = fixtureGraph();
    expect(records.map(originOf)).toEqual(['system', 'system', 'memory', 'resource']);
    expect(scopeText({ to: 'everyone' })).toBe('Everyone');
    expect(targetText({ kind: 'resource', uri: ResourceUri.parse('fs://work/a.md') })).toBe('fs://work/a.md');
    expect(weightPercent(1.4)).toBe(100);
    expect(weightPercent(0.333)).toBe(33);
    expect(edges.filter(removable).map((l) => l.relation)).toEqual(['related']);
    expect(linkKey(edges[0] ?? contextLink('fs/a', { kind: 'context', name: GUIDE }))).toBe('fs/guide|context:fs/shell|imports');
  });

  it('groups links by relation in a fixed order, strongest first', () => {
    const groups = groupLinks([
      contextLink('fs/a', { kind: 'fn', name: name('fs/x') }, { relation: 'suggests', weight: 0.2 }),
      contextLink('fs/a', { kind: 'fn', name: name('fs/y') }, { relation: 'suggests', weight: 0.9 }),
      contextLink('fs/a', { kind: 'context', name: GUIDE }, { relation: 'imports', weight: 1 }),
    ]);
    expect(groups.map((g) => g.relation)).toEqual(['imports', 'suggests']);
    expect(groups[1]?.links.map((l) => l.to.kind === 'fn' ? l.to.name : '')).toEqual(['fs/y', 'fs/x']);
  });

  it('reads the add-link form into a target, or one plain problem', () => {
    const base = emptyLinkDraft();
    expect(linkRequest(base, GUIDE)).toEqual({ ok: false, problem: 'Give a name.' });
    expect(linkRequest({ ...base, target: 'nope' }, GUIDE)).toMatchObject({ ok: false });
    expect(linkRequest({ ...base, target: 'fs/guide' }, GUIDE)).toEqual({ ok: false, problem: "An item can't link to itself." });
    expect(linkRequest({ ...base, kind: 'fn', target: ' fs/read ', relation: 'brings', weight: 3 }, GUIDE)).toEqual({ ok: true, value: { to: { kind: 'fn', name: 'fs/read' }, relation: 'brings', weight: 1 } });
    expect(linkRequest({ ...base, kind: 'resource', target: 'README.md' }, GUIDE)).toMatchObject({ ok: false });
    expect(linkRequest({ ...base, kind: 'resource', target: 'fs://work/README.md', section: 'Usage' }, GUIDE)).toEqual({ ok: true, value: { to: { kind: 'resource', uri: 'fs://work/README.md', section: 'Usage' }, relation: 'related', weight: 0.5 } });
  });

  it('reads the memory and make-from-a-resource forms', () => {
    const options = PLAIN_OPTIONS;
    expect(memoryRequest({ title: '', text: '  ', share: ONLY_ME, options })).toEqual({ ok: false, problem: 'Write what to remember.' });
    expect(memoryRequest({ title: ' Tabs ', text: 'Use tabs.', share: EVERYONE, options }, [{ kind: 'context', name: GUIDE }])).toEqual({ ok: true, value: { text: 'Use tabs.', title: 'Tabs', scope: 'everyone', about: [{ kind: 'context', name: 'fs/guide' }] } });
    const memory = fixtureGraph().records[2];
    expect(memoryDraft(memory)).toMatchObject({ title: 'Likes tabs', text: 'The owner likes tabs, not spaces.', share: ONLY_ME });
    expect(memoryDraft()).toEqual({ title: '', text: '', share: ONLY_ME, options });
    // one sharing choice: only me is the author's own memory, shared and everyone are written for everyone
    expect(memoryRequest({ title: '', text: 'Tabs.', share: { visibility: 'shared', with: [] }, options })).toMatchObject({ ok: true, value: { scope: 'everyone' } });
    // the Advanced options: only those changed go with a new memory, every one with an edit, and a bad one is the problem
    const tied = { ...options, fns: [QualifiedName.parse('fs/read')], command: '/tabs', weight: 1.5 };
    expect(changedOptions(tied)).toBe(3);
    expect(memoryRequest({ title: '', text: 'Tabs.', share: ONLY_ME, options: tied })).toEqual({ ok: true, value: { text: 'Tabs.', scope: 'user', fns: ['fs/read'], command: 'tabs', weight: 1.5 } });
    expect(memoryUpdate(GUIDE, { title: 'T', text: 'Tabs.', share: ONLY_ME, options: tied })).toMatchObject({ ok: true, value: { name: GUIDE, tags: [], suggestFns: [], visible: 'both', fns: ['fs/read'] } });
    expect(memoryRequest({ title: '', text: 'Tabs.', share: ONLY_ME, options: { ...options, parent: 'not a name' } })).toMatchObject({ ok: false });
    expect(memoryRequest({ title: '', text: 'Tabs.', share: ONLY_ME, options: { ...options, command: 'Bad Name' } })).toMatchObject({ ok: false });
    expect(fromResourceRequest({ uri: 'readme', copy: 'live', command: '' })).toMatchObject({ ok: false });
    expect(fromResourceRequest({ uri: 'fs://work/README.md', copy: 'snapshot', command: '/readme' })).toEqual({ ok: true, value: { uri: 'fs://work/README.md', copy: 'snapshot', command: 'readme' } });
    expect(fromResourceRequest({ uri: 'fs://work/README.md', copy: 'live', command: 'Bad Name' })).toMatchObject({ ok: false });
    const bad = fromResourceRequest({ uri: 'readme', copy: 'live', command: '' });
    expect(bad.ok ? '' : bad.problem).toContain('hub://resources/uploads/notes.md');
  });

  it('says an item its system writes on load is written when loaded, not 0 tokens', () => {
    expect(sizeText(contextRecord('fs/system-authoring', { tokens: { full: 0, summary: 26 } }))).toBe('Written when loaded');
    expect(sizeText(contextRecord('fs/guide', { content: 'Use tabs.', tokens: { full: 1_200, summary: 40 } }))).toBe('1,200 tokens');
    expect(sizeText(contextRecord('fs/guide', { content: 'Use tabs.' }))).toBeUndefined();
  });
});

describe('ContextStore', () => {
  it('lists by filter, page by page, and refreshes rather than reloading the same filter', async () => {
    const { context, api } = fakeContext({ records: Array.from({ length: 60 }, (_, i) => contextRecord(`fs/item-${String(i).padStart(2, '0')}`)), links: [] });
    await context.show({});
    expect(context.list.items.value).toHaveLength(50);
    expect(context.list.hasMore.value).toBe(true);
    await context.list.more();
    expect(context.list.items.value).toHaveLength(60);
    await context.show({ query: { text: 'item-05' } });
    expect(context.list.items.value.map((r) => r.name)).toEqual(['fs/item-05']);
    // searched, the page goes inside the query, where the hub reads it, at the size the query asks
    await context.show({ query: { text: 'item', limit: 25 } });
    expect(context.list.items.value).toHaveLength(25);
    await context.list.more();
    expect(context.list.items.value).toHaveLength(50);
    expect(api.list.calls.at(-1)?.[0]).toMatchObject({ query: { text: 'item', limit: 25, cursor: '25' } });
    const calls = api.list.calls.length;
    await context.show({ query: { text: 'item-05' } });
    expect(api.list.calls.length).toBe(calls + 1);
    expect(context.list.loading.value).toBe(false);
  });

  it('opens an item with its links both ways, draws and removes a link', async () => {
    const { context, api, state } = fakeContext();
    await context.item.open(GUIDE);
    const view = context.item.view.value.value;
    expect(view?.links.map((l) => l.relation).sort()).toEqual(['brings', 'imports', 'related', 'suggests']);
    expect(view?.backlinks.map((l) => l.from).sort()).toEqual(['fs/shell', 'memory/likes-tabs-ab12']);
    const bad = await context.item.addLink({ ...emptyLinkDraft(), target: 'oops' });
    expect(bad.ok).toBe(false);
    expect(context.item.linking.problem.value).toContain('system/name');
    expect(api.link.calls).toHaveLength(0);
    const made = await context.item.addLink({ ...emptyLinkDraft(), kind: 'type', target: 'fs/path', relation: 'about', weight: 0.7 });
    expect(made.ok).toBe(true);
    expect(api.link.calls[0]?.[0]).toEqual({ from: 'fs/guide', to: { kind: 'type', name: 'fs/path' }, relation: 'about', weight: 0.7 });
    expect(context.item.view.value.value?.links).toHaveLength(5);
    const drawn = state.links.find((l) => l.toKey === 'type:fs/path');
    if (drawn === undefined) { throw new Error('expected the drawn link'); }
    expect((await context.item.removeLink(drawn)).ok).toBe(true);
    expect(context.item.view.value.value?.links).toHaveLength(4);
    const declared = state.links.find((l) => l.relation === 'imports');
    if (declared === undefined) { throw new Error('expected the declared link'); }
    const refused = await context.item.removeLink(declared);
    expect(refused.ok).toBe(false);
    expect(context.item.unlinking.problem.value).toBe('That imports link comes from declared; only links people drew can be removed.');
  });

  it('writes, edits and forgets memory', async () => {
    const { context, api, state } = fakeContext();
    const options = PLAIN_OPTIONS;
    expect((await context.remember({ title: '', text: ' ', share: ONLY_ME, options })).ok).toBe(false);
    expect(api.remember.calls).toHaveLength(0);
    const made = await context.remember({ title: 'Short answers', text: 'Answer in one line.', share: EVERYONE, options });
    if (!made.ok) { throw new Error(made.problem); }
    expect(state.records[0]?.origin).toMatchObject({ type: 'memory', scope: { to: 'everyone' } });

    await context.item.open(MEMORY);
    const edited = await context.item.edit({ title: 'Likes tabs', text: 'Tabs, always.', share: ONLY_ME, options: { ...options, fns: [QualifiedName.parse('fs/read')] } });
    if (!edited.ok) { throw new Error(edited.problem); }
    // changed in place: the same name, its links kept, nothing forgotten
    expect(edited.value).toBe(MEMORY);
    expect(api.forget.calls).toHaveLength(0);
    expect(context.item.view.value.value?.text).toBe('Tabs, always.');
    expect(context.item.view.value.value?.record.decl.fns).toEqual(['fs/read']);

    expect((await context.item.forget()).ok).toBe(true);
    expect(context.item.view.value.value?.record.status).toBe('hidden');
    await context.item.open(GUIDE);
    expect((await context.item.edit({ title: '', text: 'x', share: ONLY_ME, options })).ok).toBe(false);
    expect((await context.item.forget()).ok).toBe(false);
  });

  it('makes context from a resource, then updates the same items', async () => {
    const { context } = fakeContext();
    const first = await context.fromResource({ uri: ResourceUri.parse('fs://work/notes.md'), copy: 'live' });
    expect(first).toEqual({ ok: true, value: { created: ['resource/notes-md-ef56'], updated: [], links: 1 } });
    const again = await context.fromResource({ uri: ResourceUri.parse('fs://work/notes.md'), copy: 'live' });
    expect(again).toEqual({ ok: true, value: { created: [], updated: ['resource/notes-md-ef56'], links: 1 } });
  });

  it('follows live changes while followed: the list refreshes, the open item reloads when touched', async () => {
    const { context, api, events, state } = fakeContext();
    const stop = context.follow();
    const stopAgain = context.follow();
    expect(events.listeners).toBe(1);
    await context.show({});
    await context.item.open(GUIDE);
    const itemCalls = api.item.calls.length;
    const listCalls = api.list.calls.length;
    state.records.unshift(contextRecord('fs/new-one'));
    events.push(name('fs/elsewhere'));
    await flushPromises();
    expect(api.list.calls.length).toBe(listCalls + 1);
    expect(context.list.items.value[0]?.name).toBe('fs/new-one');
    expect(api.item.calls.length).toBe(itemCalls);
    events.push(name('fs/shell'));
    await flushPromises();
    expect(api.item.calls.length).toBe(itemCalls + 1);
    expect(context.item.view.value.value?.record.name).toBe(GUIDE);
    stop();
    stop();
    expect(events.listeners).toBe(1);
    stopAgain();
    expect(events.listeners).toBe(0);
  });
});

describe('the context components', () => {
  const router = () => createRouter({ history: createMemoryHistory(), routes });

  it('a row shows its title or description (never its key), the origin, the command and when it changed', async () => {
    const record = contextRecord('fs/guide', { description: 'How to use the file fns', command: 'files', tokens: { full: 1200, summary: 20 }, stale: true });
    const r = router();
    const wrapper = mount(ContextRow, { props: { record, to: links.contextItem(GUIDE), now: T_CONTEXT + 5 * 60_000 }, global: { plugins: [r] } });
    await flushPromises();
    expect(wrapper.text()).toContain('How to use the file fns');
    expect(wrapper.text()).not.toContain('fs/guide');
    expect(wrapper.text()).toContain('/files');
    expect(wrapper.text()).toContain('Stale');
    expect(wrapper.text()).toContain('1,200 tokens');
    expect(wrapper.text()).toContain('5m');
    expect(wrapper.attributes('href')).toBe('/context/fs/guide');
    // a titled item from a context folder: its title, its description under it, who sees it, its choices; on an admin
    // page also where it was declared and its version, never its key
    const filed = contextRecord('fs/authoring.kinds', {
      description: 'How kinds work', decl: { title: 'Kinds', visible: 'llm', choices: [{ to: 'fs/authoring.fns', when: 'The person asks about fns' }] },
    });
    const keyed = mount(ContextRow, { props: { record: { ...filed, declaredBy: 'runtime', version: 'abcdef0123456789' }, to: links.contextItem(filed.name), now: T_CONTEXT, detailed: true }, global: { plugins: [r] } });
    expect(keyed.get('.name').text()).toBe('Kinds');
    expect(keyed.get('.description').text()).toBe('How kinds work');
    expect(keyed.get('[data-testid="context-seen-by"]').text()).toBe('Seen by agents');
    expect(keyed.text()).toContain('1 choice');
    expect(keyed.get('[data-testid="context-declared"]').text()).toBe('Added while runningabcdef01');
    expect(keyed.text()).not.toContain('authoring.kinds');
    // every row on a system's page says who sees it, everyone included
    const everyone = mount(ContextRow, { props: { record, to: links.contextItem(GUIDE), now: T_CONTEXT, detailed: true }, global: { plugins: [r] } });
    expect(everyone.get('[data-testid="context-seen-by"]').text()).toBe('Seen by people and agents');
  });

  it('says what every row shares once, above the list, and only what differs on a row', async () => {
    const off = (key: string, extra: Partial<ContextRecord> = {}): ContextRecord => ({ ...contextRecord(key, { description: key }), systemOff: true, declaredBy: 'runtime', ...extra });
    const rows = [off('fs/a'), off('fs/b')];
    const shared = sharedFacts(rows);
    expect(shared).toEqual({ systemOff: true, runtime: true, origin: 'system' });
    expect(sharedText(shared)).toBe('All of these: their system’s context is off · added while running.');
    expect(sharedFacts([rows[0] ?? off('fs/a')])).toEqual({ systemOff: false, runtime: false });
    // one row switched off by itself: the list no longer shares "system context off", so each row says its own
    expect(sharedFacts([...rows, off('fs/c', { status: 'hidden' })]).systemOff).toBe(false);
    const r = router();
    const row = mount(ContextRow, { props: { record: off('fs/a'), to: links.contextItem(GUIDE), now: T_CONTEXT, shared }, global: { plugins: [r] } });
    expect(row.find('[data-testid="context-off"]').exists()).toBe(false);
    expect(row.find('[data-testid="context-runtime"]').exists()).toBe(false);
    expect(row.find('.origin').exists()).toBe(false);
    const alone = mount(ContextRow, { props: { record: off('fs/a'), to: links.contextItem(GUIDE), now: T_CONTEXT }, global: { plugins: [r] } });
    expect(alone.get('[data-testid="context-off"]').text()).toBe('System context off');
    expect(alone.get('.origin').text()).toBe('System');
  });

  it('a searched row says which index found it, its fit or rank and the section that matched; an unsearched row none of it', async () => {
    // pure: the badge and the fit or rank in words
    expect(foundView(undefined)).toEqual({});
    expect(foundView({ rank: 0.5, matched: 'words' })).toEqual({ matched: MATCHED_WORDS.words, measure: 'rank 50%' });
    expect(foundView({ rank: 1, similarity: 0.874, matched: 'both', section: { key: SectionKey.parse('reading/encodings'), path: ['Reading', 'Encodings'], title: 'Encodings' } }))
      .toEqual({ matched: MATCHED_WORDS.both, measure: '87% fit', section: 'Reading › Encodings' });
    expect(foundView({ rank: 0.9, similarity: 0.61, matched: 'meaning' }).matched?.label).toBe('Meaning');
    const record = contextRecord('fs/guide', { description: 'How to use the file fns' });
    const r = router();
    const searched = mount(ContextRow, {
      props: { record, to: links.contextItem(GUIDE), now: T_CONTEXT, found: { rank: 1, similarity: 0.9, matched: 'both', section: { key: SectionKey.parse('reading'), path: ['Reading'], title: 'Reading' } } },
      global: { plugins: [r] },
    });
    expect(searched.get('[data-testid="context-matched"]').text()).toBe('Words + meaning');
    expect(searched.get('[data-testid="context-measure"]').text()).toBe('90% fit');
    expect(searched.get('[data-testid="context-section"]').text()).toBe('Reading');
    const listed = mount(ContextRow, { props: { record, to: links.contextItem(GUIDE), now: T_CONTEXT }, global: { plugins: [r] } });
    expect(listed.find('[data-testid="context-matched"]').exists()).toBe(false);
    expect(listed.find('[data-testid="context-measure"]').exists()).toBe(false);
    expect(listed.find('[data-testid="context-section"]').exists()).toBe(false);
  });

  it('a found row\'s scores show under it, and say what they mean in a popover that fits them', async () => {
    const scores = mount(FoundScores, {
      props: { found: { rank: 1, similarity: 0.9, matched: 'both', scores: { combined: 1, words: { position: 3, score: 2 }, meaning: { position: 1, similarity: 0.9 } } } },
      attachTo: document.body,
    });
    expect(scores.findAll('[data-score]').map((el) => el.attributes('data-score'))).toEqual(['combined', 'words', 'meaning']);
    expect(scores.get('[data-score="meaning"]').text()).toContain('90% similar');
    await scores.get('[data-testid="context-scores-about"]').trigger('click');
    await flushPromises();
    const popover = document.querySelector('[data-testid="context-scores-popover"]');
    expect(popover?.textContent).toContain('only orders the rows');
    expect(popover?.textContent).toContain(SCORE_ABOUT.meaning);
    scores.unmount();
    expect(mount(FoundScores, { props: { found: undefined } }).find('[data-testid="context-scores"]').exists()).toBe(false);
  });

  it('lists what the search decision left out, collapsed, and nothing when it left nothing out', () => {
    const r = router();
    const shown = mount(LeftOut, {
      props: { filtered: [{ item: 'context', by: 'decision', dropped: [{ name: name('fs/style'), note: '20% likely' }, { name: name('fs/other') }] }] },
      global: { plugins: [r] },
    });
    expect(shown.get('summary').text()).toBe('Left out by the search decision (2)');
    expect(shown.get('details').attributes('open')).toBeUndefined();
    expect(shown.findAll('[data-testid="context-left-out-item"]').map((li) => li.text())).toEqual(['fs/style20% likely', 'fs/other']);
    const failed = mount(LeftOut, { props: { filtered: [{ item: 'context', by: 'llm', dropped: [], failed: 'The LLM failed (down), so every hit was kept.' }] }, global: { plugins: [r] } });
    expect(failed.get('[data-testid="context-left-out-failed"]').text()).toContain('every hit was kept');
    expect(mount(LeftOut, { props: { filtered: [{ item: 'context', by: 'llm', dropped: [] }] }, global: { plugins: [r] } }).find('details').exists()).toBe(false);
  });

  it('link groups show both directions, and only drawn links out can be removed', async () => {
    const { links: edges } = fixtureGraph();
    const r = router();
    const out = mount(LinkGroups, { props: { links: edges.filter((l) => l.from === GUIDE), direction: 'out', routeOf: (t: LinkTarget) => targetRoute(t, true) }, global: { plugins: [r] } });
    expect(out.findAll('[data-relation]').map((g) => g.attributes('data-relation'))).toEqual(['imports', 'brings', 'suggests', 'related']);
    expect(out.findAll('[data-testid="remove-link"]')).toHaveLength(1);
    await out.get('[data-testid="remove-link"]').trigger('click');
    expect(out.emitted('remove')?.[0]?.[0]).toMatchObject({ relation: 'related', source: 'authored' });
    const back = mount(LinkGroups, { props: { links: edges.filter((l) => l.to.kind === 'context' && l.to.name === GUIDE), direction: 'in', routeOf: (t: LinkTarget) => targetRoute(t, true) }, global: { plugins: [r] } });
    expect(back.text()).toContain('Has notes');
    expect(back.text()).toContain('memory/likes-tabs-ab12');
    expect(back.find('[data-testid="remove-link"]').exists()).toBe(false);
    const none = mount(LinkGroups, { props: { links: [], direction: 'in', routeOf: () => undefined, empty: 'Nothing links here yet.' }, global: { plugins: [r] } });
    expect(none.text()).toBe('Nothing links here yet.');
  });

  it('the link dialog checks its draft before it emits', async () => {
    const wrapper = mount(LinkDialog, { props: { open: true, from: GUIDE }, attachTo: document.body, global: { provide: { [STORES]: fakeStores().stores } } });
    await flushPromises();
    const save = document.querySelector<HTMLButtonElement>('[data-testid="link-save"]');
    save?.click();
    await flushPromises();
    expect(wrapper.emitted('save')).toBeUndefined();
    expect(document.body.textContent).toContain('Give a name.');
    await pickIn(document.querySelector('[data-testid="link-target"]') ?? document.body, 'shell');
    save?.click();
    await flushPromises();
    expect(wrapper.emitted('save')?.[0]?.[0]).toMatchObject({ kind: 'context', target: 'fs/shell', relation: 'related', weight: 0.5 });
    wrapper.unmount();
  });

  it('the memory dialog starts from the memory it edits', async () => {
    const memory = fixtureGraph().records[2];
    const wrapper = mount(MemoryDialog, { props: { open: true, memory }, attachTo: document.body });
    await flushPromises();
    expect(document.body.textContent).toContain('Edit this memory');
    const area = document.querySelector<HTMLTextAreaElement>('textarea');
    expect(area?.value).toBe('The owner likes tabs, not spaces.');
    document.querySelector<HTMLButtonElement>('[data-testid="memory-save"]')?.click();
    await flushPromises();
    expect(wrapper.emitted('save')?.[0]?.[0]).toMatchObject({ title: 'Likes tabs', text: 'The owner likes tabs, not spaces.', share: ONLY_ME });
    wrapper.unmount();
  });

  it('the memory dialog asks who a new memory is for only on a hub with more than one person', async () => {
    for (const multiUser of [false, true]) {
      const wrapper = mount(MemoryDialog, { props: { open: true, multiUser }, attachTo: document.body });
      await flushPromises();
      expect(document.querySelector('[data-testid="memory-scope"]') !== null).toBe(multiUser);
      wrapper.unmount();
    }
  });

  it('the make-from-a-resource dialog emits the checked arguments', async () => {
    const wrapper = mount(FromResourceDialog, { props: { open: true, uri: 'fs://work/README.md' }, attachTo: document.body });
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-testid="from-resource-save"]')?.click();
    await flushPromises();
    expect(wrapper.emitted('save')?.[0]?.[0]).toEqual({ uri: 'fs://work/README.md', copy: 'live' });
    wrapper.unmount();
  });
});

describe('the context pages', () => {
  function screen(width: number): void {
    const happyDOM: unknown = Reflect.get(window, 'happyDOM');
    const setViewport: unknown = typeof happyDOM === 'object' && happyDOM !== null ? Reflect.get(happyDOM, 'setViewport') : undefined;
    if (typeof setViewport === 'function') { Reflect.apply(setViewport, happyDOM, [{ width, height: 900 }]); }
  }
  const mounted: { unmount: () => void }[] = [];
  async function start(path: string, width = 1440) {
    screen(width);
    const fakes = fakeStores({ signedIn: true });
    const r = createAppRouter(fakes.stores.session, createMemoryHistory());
    await r.push(path);
    await r.isReady();
    const app = mount(App, { attachTo: document.body, global: { plugins: [r], provide: { [STORES]: fakes.stores } } });
    mounted.push(app);
    await flushPromises();
    return { ...fakes, router: r, app };
  }
  beforeEach(() => { document.body.innerHTML = ''; });
  afterEach(() => { for (const app of mounted.splice(0)) { app.unmount(); } screen(1440); });

  it('lists context from the URL and filters by origin', async () => {
    const { app, router: r, context } = await start('/context?q=origin:memory');
    expect(context.api.list.calls[0]?.[0]).toMatchObject({ query: { filters: [{ field: 'origin', op: 'is', value: 'memory' }] } });
    expect(app.findAll('[data-testid="context-row"]').map((row) => row.attributes('data-context'))).toEqual(['memory/likes-tabs-ab12']);
    expect(app.get('[data-testid="search-pill"]').text()).toContain('Origin: Memory');
    await app.get('[data-testid="search-pill"] button[aria-label^="Remove"]').trigger('click');
    await flushPromises();
    expect(r.currentRoute.value.query['q']).toBeUndefined();
    expect(app.findAll('[data-testid="context-row"]')).toHaveLength(4);
  });

  it('promises meaning in the search box only while an embedder is up, live as it comes and goes', async () => {
    expect(contextPlaceholder(true)).toBe('Search words and meaning, or filter');
    expect(contextPlaceholder(false)).toBe('Search words, or filter');
    const { app, chat } = await start('/context');
    // the page read the capabilities itself: no chat had
    expect(chat.api.capabilities.calls).toHaveLength(1);
    const box = () => app.get('[data-testid="context-filters"] input[type="search"]').attributes('placeholder');
    expect(box()).toBe('Search words and meaning, or filter');
    const caps = chat.chat.capabilities.value.value;
    if (caps === undefined) { throw new Error('no capabilities'); }
    chat.chat.capabilities.value.value = { ...caps, meaning: false };
    await flushPromises();
    expect(box()).toBe('Search words, or filter');
  });

  it('with text, the list is best first unless a sort is chosen, and the chosen sort goes to the hub', async () => {
    const { app, router: r, context } = await start('/context?q=latin1');
    const sortButton = () => app.get('[data-testid="context-filters"] [data-testid="sort"]');
    expect(sortButton().text()).toBe('Best match');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { text: 'latin1' } });
    expect(context.api.list.calls.at(-1)?.[0]?.query?.sort).toBeUndefined();
    const pick = async (label: string) => {
      await sortButton().trigger('click');
      await flushPromises();
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent.includes(label))?.click();
      await flushPromises();
    };
    // the list's own default (updated, newest first) is a choice of its own while ranked
    await pick('Updated');
    expect(sortButton().text()).toBe('Updated, newest first');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { text: 'latin1', sort: [{ field: 'updatedAt', dir: 'desc' }] } });
    expect(String(r.currentRoute.value.query['q'])).toContain('latin1');
    await pick('Best match');
    expect(sortButton().text()).toBe('Best match');
    expect(context.api.list.calls.at(-1)?.[0]?.query?.sort).toBeUndefined();
    // without text there is no best match: the list's default shows
    await r.push('/context');
    await flushPromises();
    expect(sortButton().text()).toBe('Updated, newest first');
  });

  it('keeps the advanced search options in the URL, sends them to the hub, and shows each found row\'s scores, at a phone width too', async () => {
    const { app, router: r, context } = await start('/context?q=file&search=match:text%20per:25', 390);
    // set options open the panel; the hub gets them, the page size inside the query
    expect(app.find('[data-testid="context-search-options"]').exists()).toBe(true);
    expect(app.get('[data-testid="context-advanced"]').text()).toBe('Advanced (2)');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { text: 'file', limit: 25 }, search: { match: 'text' } });
    // each searched row has its scores under it
    expect(app.findAll('[data-testid="context-scores"]').length).toBe(app.findAll('[data-testid="context-row"]').length);
    expect(app.get('[data-testid="context-scores"] [data-score="words"]').text()).toContain('#1');
    // a scope picked goes to the URL and the hub
    await app.get('[data-testid="context-option-scopes"] input[data-scope="user"]').trigger('change');
    await flushPromises();
    expect(String(r.currentRoute.value.query['search'])).toBe('match:text scopes:user per:25');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ search: { match: 'text', scopes: ['user'] } });
    // reset puts every option back and leaves the URL without them
    await app.get('[data-testid="context-options-reset"]').trigger('click');
    await flushPromises();
    expect(r.currentRoute.value.query['search']).toBeUndefined();
    expect(context.api.list.calls.at(-1)?.[0]?.search).toBeUndefined();
    // without words the panel says the text-only options wait for them; its button closes it
    await r.push('/context');
    await flushPromises();
    expect(app.find('[data-testid="context-options-note"]').exists()).toBe(true);
    await app.get('[data-testid="context-advanced"]').trigger('click');
    await flushPromises();
    expect(app.find('[data-testid="context-search-options"]').exists()).toBe(false);
  });

  it('judges the search with the admin\'s decision only when turned on in Advanced, and shows what it left out', async () => {
    const { app, router: r, context } = await start('/context?q=file&search=per:25');
    // no context search decision set: no switch, a line saying so
    expect(app.find('[data-testid="context-option-decide"]').exists()).toBe(false);
    expect(app.get('[data-testid="context-option-no-decision"]').text()).toContain('No context search decision is set');
    context.state.judging = 'llm';
    context.state.leftOut = [{ item: 'context', by: 'llm', dropped: [{ name: name('fs/guide'), note: 'not about files' }] }];
    await r.push('/context?q=fns&search=per:25');
    await flushPromises();
    // set: the switch shows, off; the search goes unjudged and nothing is left out
    expect(context.api.list.calls.at(-1)?.[0]?.search).toBeUndefined();
    expect(app.findAll('[data-testid="context-row"]').map((row) => row.attributes('data-context'))).toContain('fs/guide');
    expect(app.find('[data-testid="context-left-out"]').exists()).toBe(false);
    await app.get('[data-testid="context-option-decide"] [role="switch"]').trigger('click');
    await flushPromises();
    expect(String(r.currentRoute.value.query['search'])).toBe('judge:on per:25');
    expect(app.get('[data-testid="context-advanced"]').text()).toBe('Advanced (2)');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ search: { decide: true } });
    expect(app.get('[data-testid="context-left-out"] summary').text()).toBe('Left out by the search decision (1)');
    expect(app.get('[data-testid="context-left-out-item"]').attributes('data-context')).toBe('fs/guide');
    expect(app.findAll('[data-testid="context-row"]').map((row) => row.attributes('data-context'))).not.toContain('fs/guide');
    // the quiet refresh never judges: it asks without the switch and keeps what the judgment left out
    const before = context.api.list.calls.length;
    await context.context.list.refresh();
    await flushPromises();
    expect(context.api.list.calls.length).toBe(before + 1);
    expect(context.api.list.calls.at(-1)?.[0]?.search).toBeUndefined();
    expect(app.findAll('[data-testid="context-row"]').map((row) => row.attributes('data-context'))).not.toContain('fs/guide');
    expect(app.find('[data-testid="context-left-out"]').exists()).toBe(true);
    // reset turns judging off with the rest
    await app.get('[data-testid="context-options-reset"]').trigger('click');
    await flushPromises();
    expect(r.currentRoute.value.query['search']).toBeUndefined();
  });

  it('remembers from the dialog in the URL and opens the new memory', async () => {
    const { app, router: r } = await start('/context?remember=1');
    const area = document.querySelector<HTMLTextAreaElement>('[data-testid="memory-text"] textarea, textarea');
    if (area === null) { throw new Error('no memory text'); }
    area.value = 'Prefer short answers.';
    area.dispatchEvent(new Event('input'));
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-testid="memory-save"]')?.click();
    await flushPromises();
    await flushPromises();
    // the item page loads lazily: on a loaded full run that can take longer than waitFor's 1 s default
    await vi.waitFor(() => { expect(r.currentRoute.value.name).toBe('context-item'); }, { timeout: 10_000 });
    await vi.waitFor(() => { expect(app.find('[data-testid="context-text"]').exists()).toBe(true); }, { timeout: 10_000 });
    expect(String(r.currentRoute.value.params['system'])).toBe('memory');
    expect(app.get('[data-testid="context-text"]').text()).toContain('Prefer short answers.');
  });

  it('shows one item with its links both ways and adds a link, at a phone width too', async () => {
    for (const width of [1440, 390]) {
      const { app, context } = await start('/context/fs/guide', width);
      expect(app.get('[data-testid="context-item"]').attributes('data-context')).toBe('fs/guide');
      expect(app.get('[data-testid="context-facts"]').text()).toContain('/files');
      expect(app.findAll('[data-testid="links-out"] [data-testid="context-link"]')).toHaveLength(4);
      expect(app.findAll('[data-testid="links-in"] [data-testid="context-link"]')).toHaveLength(2);
      await app.get('[data-testid="add-link"]').trigger('click');
      await flushPromises();
      await pickIn(document.querySelector('[data-testid="link-target"]') ?? document.body, 'shell');
      document.querySelector<HTMLButtonElement>('[data-testid="link-save"]')?.click();
      await flushPromises();
      await flushPromises();
      expect(context.api.link.calls.at(-1)?.[0]).toMatchObject({ from: 'fs/guide', to: { kind: 'context', name: 'fs/shell' } });
      expect(app.findAll('[data-testid="links-out"] [data-testid="context-link"]')).toHaveLength(5);
      for (const one of mounted.splice(0)) { one.unmount(); }
      document.body.innerHTML = '';
    }
  });

  it('forgets a memory after asking', async () => {
    const { app, context } = await start('/context/memory/likes-tabs-ab12');
    await app.get('[data-testid="memory-forget"]').trigger('click');
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-testid="confirm"]')?.click();
    await flushPromises();
    await flushPromises();
    expect(context.api.forget.calls[0]?.[0]).toEqual({ name: 'memory/likes-tabs-ab12' });
    expect(app.find('[data-testid="context-forgotten"]').exists()).toBe(true);
    expect(app.find('[data-testid="memory-edit"]').exists()).toBe(false);
  });
});
