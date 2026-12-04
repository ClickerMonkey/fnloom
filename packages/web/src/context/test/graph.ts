/**
 * An in-memory context graph that answers the context endpoints the way the hub does: every item filtered and paged,
 * one item with its links both ways, memory named from its words (`memory/<slug>-<n>`), forgetting turning a memory
 * off, links drawn by people and only those removable, and context made from a resource (made again, the same item is
 * updated), refusing as the hub does (`reject` with its status). Records and links are written as their schemas' inputs (`z.input`), so a schema change breaks them at
 * compile time, then parsed. The web tests' fake callers and the mock hub both answer from it.
 */
import {
  ContextFromResourceArgs, ContextItemView, ContextLink, ContextQuery, ContextRecord, LinkTarget, linkTargetKey, QualifiedName, RememberArgs, UpdateMemoryArgs,
  type ActorId, type ContextFromResourceResult, type ContextListItem, type DeclarableRelation, type FieldValueOption, type Filter, type Page, type SearchFiltered,
} from '@fnloom/core';
import { reject } from '@ayepi/core';
import type { z } from 'zod';
import { ReviewDouble, staleOf } from './review.ts';

/** When the fixtures were written. */
export const T_CONTEXT = 1_700_000_000_000;

/** What a context record may say besides its name, as its schema takes it, with its decl's common fields at the top. */
export type RecordInput = Partial<Omit<z.input<typeof ContextRecord>, 'name' | 'decl'>> & {
  readonly description?: string;
  readonly content?: string;
  readonly command?: string;
  readonly decl?: Partial<z.input<typeof ContextRecord>['decl']>;
};

/** A context record (a system's own, unless `origin` says otherwise). */
export function contextRecord(name: string, input: RecordInput = {}, at = T_CONTEXT): ContextRecord {
  const { description, content, command, decl, ...rest } = input;
  const local = name.split('/').slice(1).join('/');
  const record: z.input<typeof ContextRecord> = {
    name: QualifiedName.parse(name), system: name.split('/')[0] ?? 'hub',
    decl: {
      name: local, description: description ?? `About ${name}`, imports: [], fns: [], suggestFns: [], suggest: 'both', visible: 'both', tags: [],
      ...(content === undefined ? {} : { content }), ...(command === undefined ? {} : { command: { name: command, args: [] } }), ...decl,
    },
    mentions: { context: [], fns: [] }, stale: false, updatedAt: at, ...rest,
  };
  return ContextRecord.parse(record);
}

/** A link from an item to a target. */
export function contextLink(from: string, to: z.input<typeof LinkTarget>, input: Partial<Omit<z.input<typeof ContextLink>, 'from' | 'to' | 'toKey'>> = {}, at = T_CONTEXT): ContextLink {
  const target = LinkTarget.parse(to);
  const link: z.input<typeof ContextLink> = { from: QualifiedName.parse(from), to: target, toKey: linkTargetKey(target), relation: 'related', weight: 0.5, source: 'declared', updatedAt: at, ...input };
  return ContextLink.parse(link);
}

/** The fixture graph: a skill that brings a fn and imports another, a memory about the skill, and a resource item. */
export function fixtureGraph(author = 'act_ada', at = T_CONTEXT): { records: ContextRecord[]; links: ContextLink[] } {
  return {
    records: [
      contextRecord('fs/guide', { description: 'How to use the file fns', content: '# Files\n\nRead a file with `fs/read`, search with `fs/grep`.\n\n- Paths are relative to the root.\n- Large files are read in pages.', command: 'files', tokens: { full: 120, summary: 14 }, decl: { tags: ['skill'] } }, at),
      contextRecord('fs/shell', { description: 'Running shell commands', content: 'Run commands with `fs/bash`; each asks for approval.' }, at),
      contextRecord('memory/likes-tabs-ab12', {
        system: 'hub', description: 'Likes tabs', content: 'The owner likes tabs, not spaces.', origin: { type: 'memory', scope: { to: 'user', user: author }, author },
      }, at),
      contextRecord('resource/readme-cd34', {
        system: 'hub', description: 'README.md', content: '# Harness\n\nA hub and systems.', origin: { type: 'resource', uri: 'fs://work/README.md', version: '1', copy: 'live' }, stale: true,
      }, at),
    ],
    links: [
      contextLink('fs/guide', { kind: 'context', name: 'fs/shell' }, { relation: 'imports', weight: 1 }, at),
      contextLink('fs/guide', { kind: 'fn', name: 'fs/read' }, { relation: 'brings', weight: 1 }, at),
      contextLink('fs/guide', { kind: 'fn', name: 'fs/grep' }, { relation: 'suggests', weight: 0.4 }, at),
      contextLink('memory/likes-tabs-ab12', { kind: 'context', name: 'fs/guide' }, { relation: 'about', weight: 0.8 }, at),
      contextLink('fs/guide', { kind: 'resource', uri: 'fs://work/README.md' }, { relation: 'related', weight: 0.6, source: 'authored', by: author }, at),
      contextLink('fs/shell', { kind: 'context', name: 'fs/guide' }, { relation: 'learned', weight: 0.3, source: 'learned', uses: 2 }, at),
      contextLink('resource/readme-cd34', { kind: 'resource', uri: 'fs://work/README.md' }, { relation: 'about', weight: 0.9, source: 'resource' }, at),
    ],
  };
}

/** A slug of some words, as memory and resource names use. */
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'item';


/** Whether a value passes the query's `is` and `in` filters on a field (none: every value passes). */
function holds(filters: readonly Filter[] | undefined, field: string, value: string | undefined): boolean {
  return (filters ?? []).filter((filter) => filter.field === field).every((filter) => {
    if (filter.op === 'is') { return value === filter.value; }
    if (filter.op === 'in') { return value !== undefined && filter.values.includes(value); }
    return true;
  });
}

/** The in-memory graph. */
export class ContextGraphDouble {
  records: ContextRecord[];
  links: ContextLink[];
  readonly #author: ActorId;
  readonly #clock: () => number;
  /** Statuses, Review, merging and metadata over the same records. */
  readonly review: ReviewDouble;
  #written = 0;
  /** What a search decision left out of a searched page, answered with every page searched by words (`ContextListPage.filtered`). */
  leftOut: SearchFiltered[] | undefined;
  /** Who the admin's context search decision is, when one is set (`ContextListPage.decision`). */
  judging: 'decision' | 'llm' | undefined;
  /** Every list query asked, as the hub got it. */
  readonly asked: Array<z.output<typeof ContextQuery>> = [];

  constructor(author: ActorId, clock: () => number = () => T_CONTEXT, graph = fixtureGraph(author, clock())) {
    this.#author = author;
    this.#clock = clock;
    this.records = [...graph.records];
    this.links = [...graph.links];
    this.review = new ReviewDouble(this);
  }

  /** The graph's clock. */
  readonly clock = (): number => this.#clock();

  #find(name: QualifiedName): ContextRecord {
    const found = this.records.find((record) => record.name === name);
    if (found === undefined) { throw reject(404, 'NO_CONTEXT', `no context item ${name}`); }
    return found;
  }

  list(input: z.input<typeof ContextQuery>): Page<ContextListItem> & { filtered?: SearchFiltered[]; decision?: 'decision' | 'llm' } {
    const query = ContextQuery.parse(input);
    this.asked.push(query);
    // this fake knows the list query's words, its `is` filters on origin and system, `is` and `in` on status and asker, an `in` filter on names, and a sort
    const is = (field: string): string | undefined => {
      const found = query.query?.filters?.find((f) => f.field === field && f.op === 'is');
      return found !== undefined && 'value' in found ? String(found.value) : undefined;
    };
    const origin = is('origin');
    const system = is('system');
    const words = query.query?.text?.toLowerCase();
    const named = query.query?.filters?.find((f) => f.field === 'name' && f.op === 'in');
    const searchNames = query.search?.names;
    const names = named !== undefined && 'values' in named ? new Set(named.values.map(String)) : searchNames === undefined ? undefined : new Set<string>(searchNames);
    const shown = this.records
      .filter((record) => names === undefined || names.has(record.name))
      .filter((record) => origin === undefined || (record.origin?.type ?? 'system') === origin)
      .filter((record) => system === undefined || record.system === system)
      .filter((record) => holds(query.query?.filters, 'status', record.status) && holds(query.query?.filters, 'askedBy', record.askedBy))
      .filter((record) => words === undefined || `${record.name}\n${record.decl.description}\n${record.decl.question ?? ''}`.toLowerCase().includes(words))
      // judged (asked for): what the decision left out isn't listed
      .filter((record) => words === undefined || query.search?.decide !== true || !(this.leftOut ?? []).some((f) => f.dropped.some((d) => d.name === record.name)));
    const sort = query.query?.sort?.[0];
    const key = (record: ContextRecord): number | string => (sort?.field === 'lastModified' ? record.lastModified ?? record.updatedAt : sort?.field === 'name' ? record.name : record.updatedAt);
    const sorted = sort === undefined ? shown : [...shown].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort.dir === 'asc' ? 1 : -1));
    // the page is read where the hub reads it: inside the list's query when there is one
    const start = Number((query.query === undefined ? query.cursor : query.query.cursor) ?? '0');
    const limit = (query.query === undefined ? query.limit : query.query.limit) ?? 50;
    const items = sorted.slice(start, start + limit).map((record, at): ContextListItem => {
      const stale = staleOf(record);
      const row = stale === undefined ? record : { ...record, metadataStale: stale };
      // searched by words: found by them, at its place in the order, with the words' place and score
      const place = start + at + 1;
      return words === undefined ? row : { ...row, found: { rank: 1 / place, matched: 'words', scores: { combined: 1 / place, words: { position: place, score: 10 - place } } } };
    });
    return { items, ...(start + limit < sorted.length ? { cursor: String(start + limit) } : {}), ...(words === undefined || this.leftOut === undefined || query.search?.decide !== true ? {} : { filtered: this.leftOut }), ...(this.judging === undefined ? {} : { decision: this.judging }) };
  }

  /** How many items have each value of a field (status, asker, origin, system), most first, as the hub's `listValues` answers. */
  values(field: string): FieldValueOption[] {
    const counts = new Map<string, number>();
    for (const record of this.records) {
      const value = field === 'status' ? record.status : field === 'askedBy' ? record.askedBy : field === 'origin' ? record.origin?.type ?? 'system' : field === 'system' ? record.system : undefined;
      if (value !== undefined) { counts.set(value, (counts.get(value) ?? 0) + 1); }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count }));
  }

  item(name: QualifiedName): ContextItemView {
    const record = this.#find(name);
    return ContextItemView.parse({
      record, links: this.links.filter((link) => link.from === record.name),
      backlinks: this.links.filter((link) => link.to.kind === 'context' && link.to.name === record.name),
      ...(record.decl.content === undefined ? {} : { text: record.decl.content }),
    });
  }

  remember(input: z.input<typeof RememberArgs>): { name: QualifiedName } {
    const args = RememberArgs.parse(input);
    const title = args.title ?? args.text.split(/\s+/).slice(0, 8).join(' ');
    const name = QualifiedName.parse(`memory/${slug(title)}-${String(++this.#written).padStart(4, '0')}`);
    const scope = args.scope === 'everyone' ? { to: 'everyone' as const } : { to: 'user' as const, user: this.#author };
    this.records = [contextRecord(name, { system: 'hub', description: title, content: args.text, origin: { type: 'memory', scope, author: this.#author } }, this.#clock()), ...this.records];
    for (const to of args.about ?? []) { this.links.push(contextLink(name, to, { relation: 'about', weight: 0.8 }, this.#clock())); }
    return { name };
  }

  update(input: z.input<typeof UpdateMemoryArgs>): { name: QualifiedName } {
    const { name, text, title, about, command, ...o } = UpdateMemoryArgs.parse(input);
    const record = this.#find(name);
    if (record.origin?.type !== 'memory') { throw reject(403, 'NOT_A_MEMORY', `${name} is not a memory; only memories can be edited`); }
    const description = title === undefined || title === '' ? record.decl.description : title;
    const decl = {
      ...record.decl, description,
      ...(o.weight === undefined ? {} : { weight: o.weight }), ...(o.summary === undefined ? {} : { summary: o.summary }), ...(o.tags === undefined ? {} : { tags: o.tags }),
      ...(o.fns === undefined ? {} : { fns: o.fns }), ...(o.suggestFns === undefined ? {} : { suggestFns: o.suggestFns }), ...(o.inject === undefined ? {} : { inject: o.inject }),
      ...(o.visible === undefined ? {} : { visible: o.visible }), ...(o.suggest === undefined ? {} : { suggest: o.suggest }), ...(o.parent === undefined ? {} : { parent: o.parent }),
      ...(text === undefined ? {} : { content: text }), ...(command === undefined ? {} : { command: { name: command, args: [] } }),
    };
    this.records = this.records.map((r) => (r.name === name ? { ...r, decl, updatedAt: this.#clock() } : r));
    if (about !== undefined) {
      this.links = [...this.links.filter((l) => !(l.from === name && l.relation === 'about')), ...about.map((to) => contextLink(name, to, { relation: 'about', weight: 0.8 }, this.#clock()))];
    }
    return { name };
  }

  forget(name: QualifiedName): { ok: boolean } {
    const record = this.#find(name);
    if (record.origin?.type !== 'memory') { throw reject(403, 'NOT_A_MEMORY', `${name} is not a memory; only memories can be forgotten`); }
    if (record.status === 'hidden') { return { ok: false }; }
    this.records = this.records.map((r) => (r.name === name ? { ...r, status: 'hidden', updatedAt: this.#clock() } : r));
    return { ok: true };
  }

  /** An admin's switch on one item: off leaves it out of selection, search and loading, the way `status: 'hidden'` does. */
  switchItem(name: QualifiedName, on: boolean): { on: boolean } {
    this.#find(name);
    this.records = this.records.map((r) => (r.name === name ? { ...r, status: on ? 'active' : 'hidden', updatedAt: this.#clock() } : r));
    return { on };
  }

  /** A system's context switch: every item of it is marked, each keeping its own switch. */
  switchSystem(system: ContextRecord['system'], on: boolean): void {
    this.records = this.records.map((r) => (r.system === system ? { ...r, systemOff: !on } : r));
  }

  link(input: { readonly from: QualifiedName; readonly to: z.input<typeof LinkTarget>; readonly relation: DeclarableRelation; readonly weight: number }): ContextLink {
    this.#find(input.from);
    const made = contextLink(input.from, input.to, { relation: input.relation, weight: input.weight, source: 'authored', by: this.#author }, this.#clock());
    this.links = [...this.links.filter((l) => !(l.from === made.from && l.toKey === made.toKey && l.relation === made.relation)), made];
    return made;
  }

  unlink(key: Pick<ContextLink, 'from' | 'toKey' | 'relation'>): { ok: boolean } {
    const edge = this.links.find((l) => l.from === key.from && l.toKey === key.toKey && l.relation === key.relation);
    if (edge === undefined) { return { ok: false }; }
    if (edge.source !== 'authored') { throw reject(403, 'NOT_AUTHORED', `that ${edge.relation} link comes from ${edge.source}; only links people drew can be removed`); }
    this.links = this.links.filter((l) => l !== edge);
    return { ok: true };
  }

  fromResource(input: z.input<typeof ContextFromResourceArgs>): ContextFromResourceResult {
    const args = ContextFromResourceArgs.parse(input);
    const file = args.uri.split('/').at(-1) ?? 'resource';
    const name = QualifiedName.parse(`resource/${slug(file)}-ef56`);
    const known = this.records.some((r) => r.name === name);
    const record = contextRecord(name, {
      system: 'hub', description: file, content: `Made from ${args.uri}.`, origin: { type: 'resource', uri: args.uri, version: '1', copy: args.copy },
      ...(args.command === undefined ? {} : { command: args.command }),
    }, this.#clock());
    this.records = [record, ...this.records.filter((r) => r.name !== name)];
    if (!known) { this.links.push(contextLink(name, { kind: 'resource', uri: args.uri }, { relation: 'about', weight: 0.9, source: 'resource' }, this.#clock())); }
    return known ? { created: [], updated: [name], links: 1 } : { created: [name], updated: [], links: 1 };
  }
}
