/**
 * Builds `docs/reference/hub-surface.md`, the hub's surface: what a system calls on the hub and the hub on a system
 * (the system link), the hub's own fns, and the web API. The prose is hand-written in `prose/hub-surface/<topic>.md`
 * and composed the way the authoring guide is (`composeGuide`, with `<!-- generate: name -->` directives); every table
 * is generated here from the code (`surface.ts`): the ayepi specs, their sources' doc comments, and the manifest the
 * hub's catalog imports for itself. `hub-surface.ts` writes it, or checks it.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '@fnloom/core';
import { hubLinkSpec, hubWebSpec, linkTel, STATIC_TOOLS, systemLinkSpec, tel, type FnDecl } from '@fnloom/core';
import { capabilityOf, hubManifest, STATIC_TOOL_FNS } from '@fnloom/hub';
import * as sdk from '@fnloom/sdk';
import { hub, type AnyFnDef } from '@fnloom/sdk';
import { composeGuide, table, type Topic } from './compose.ts';
import { filesUnder, readText } from './guide.ts';
import { declarationDocs, endpointDocs, field, endpointsOf, endpointTable, eventTable, hubFnTables, injectedTable, schemaNames, type EndpointDoc, type EndpointView, type GuardWords } from './surface.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** Where the reference is written. */
export const HUB_SURFACE_FILE = join(ROOT, 'docs/reference/hub-surface.md');
/** The prose of each part (`<topic id>.md`). */
const PROSE_DIR = fileURLToPath(new URL('prose/hub-surface', import.meta.url));

const CORE_SOURCES = 'packages/core/src';
const LINK_SOURCE = 'packages/core/src/link.ts';
const WEB_SOURCE = 'packages/core/src/web.ts';

/** The hub's fns as the SDK declares them, for their args' gin types. */
const fnDefs: Readonly<Record<string, AnyFnDef>> = hub.defs.fns;

/** The parts, in order. */
const OUTLINE: readonly Topic[] = [
  { id: 'link', title: 'What a system can call on the hub', exports: [] },
  { id: 'fns', title: 'The hub\'s own fns', exports: [] },
  { id: 'web', title: 'The web API (browser)', exports: [] },
];

/** What each guard means, in the "Who" columns. */
const GUARD_WORDS: GuardWords = {
  linkSession: 'linked system',
  bearerAuth: 'signed in',
  adminOnly: 'admin',
  ownEvents: 'their own events',
  sessionWatch: 'a session they may see',
};

/** The telemetry middleware, left out of the guards. */
const QUIET = new Set([linkTel.name, tel.name]);

/** Doc comments by ws id, from the declarations a filter keeps. */
function docsBy(docs: readonly EndpointDoc[], keep: (doc: EndpointDoc) => boolean): Map<string, string> {
  return new Map(docs.filter(keep).map((doc) => [doc.ws, doc.doc]));
}

/**
 * The hub fn that stands for each web endpoint, by endpoint name: the SDK's `*_ENDPOINTS` maps (fn name → endpoint),
 * matched to the web spec's endpoints by their config.
 */
function fnsByEndpoint(fns: ReadonlySet<string>): Map<string, string> {
  const byConfig = new Map<unknown, string>();
  for (const [name, endpoint] of Object.entries(hubWebSpec.endpoints)) { byConfig.set(endpoint.cfg, name); }
  const out = new Map<string, string>();
  for (const [exported, map] of Object.entries(sdk)) {
    if (!exported.endsWith('_ENDPOINTS') || typeof map !== 'object') { continue; }
    for (const [fn, endpoint] of Object.entries(map)) {
      const name = byConfig.get(field(endpoint, 'cfg'));
      if (name !== undefined && fns.has(fn) && !out.has(name)) { out.set(name, `hub/${fn}`); }
    }
  }
  return out;
}

/** The web slice each endpoint (and event) comes from: core's `*Slice` exports, in the web spec's order. */
function slices(): Array<{ slice: string; endpoints: string[]; events: string[] }> {
  const owner = new Map<string, string>();
  for (const [exported, value] of Object.entries(core)) {
    if (!exported.endsWith('Slice')) { continue; }
    for (const key of ['endpoints', 'events'] as const) {
      const entries = field(value, key);
      if (typeof entries === 'object' && entries !== null) { for (const name of Object.keys(entries)) { owner.set(`${key}:${name}`, exported.slice(0, -'Slice'.length)); } }
    }
  }
  const out: Array<{ slice: string; endpoints: string[]; events: string[] }> = [];
  const add = (key: 'endpoints' | 'events', name: string) => {
    const slice = owner.get(`${key}:${name}`) ?? 'other';
    const found = out.find((item) => item.slice === slice);
    const entry = found ?? { slice, endpoints: [], events: [] };
    if (found === undefined) { out.push(entry); }
    entry[key].push(name);
  };
  for (const name of Object.keys(hubWebSpec.endpoints)) { add('endpoints', name); }
  for (const name of Object.keys(hubWebSpec.events)) { add('events', name); }
  return out;
}

/** The chat agents (the hub's fns of its `llm` kind): the mode each runs in and the fns it starts with. */
function agentsTable(fns: readonly FnDecl[]): string {
  const agents = fns.filter((fn) => fn.kind === 'hub/llm');
  return table(['Agent', 'Mode', 'Starts with', 'What it is'], agents.map((agent) => {
    const type = field(field(agent.payload, 'mode'), 'type');
    const mode = typeof type === 'string' ? type : 'tools';
    const list = field(agent.payload, 'tools');
    const tools = Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [];
    return [`\`hub/${agent.name}\``, `\`${mode}\``, tools.map((name) => `\`${name}\``).join(', '), agent.description];
  }));
}

/** The static mode's fixed calls and the hub fn behind each (`run` runs the fn it names). */
function staticTable(): string {
  return table(['Call', 'Hub fn', 'Also does the job of'], STATIC_TOOLS.map((call) => {
    if (call === 'run') { return ['`run`', '', 'runs the fn it names, its args checked against that fn\'s type first']; }
    const entry = STATIC_TOOL_FNS[call];
    return [`\`${call}\``, entry === undefined ? '' : `\`${entry.fn}\``, (entry?.also ?? []).map((name) => `\`${name}\``).join(', ')];
  }));
}

/** Build the reference's text. Throws `GuideProblems` when the outline, prose or directives are wrong. */
export async function buildHubSurface(): Promise<string> {
  const manifest = await hubManifest();
  const names = schemaNames([core]);
  const linkDocs = endpointDocs(LINK_SOURCE, readText(join(ROOT, LINK_SOURCE)) ?? '');
  const webDocs = docsBy(endpointDocs(WEB_SOURCE, readText(join(ROOT, WEB_SOURCE)) ?? ''), () => true);
  const hubDocs = docsBy(linkDocs, (doc) => doc.variable !== 'systemLinkSpec');
  const systemDocs = docsBy(linkDocs, (doc) => doc.variable === 'systemLinkSpec');

  // what an undocumented endpoint does: the hub fn that stands for it, else its body's doc comment
  const schemaDocs = new Map(filesUnder(join(ROOT, CORE_SOURCES)).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .flatMap((file) => [...declarationDocs(file, readText(join(ROOT, CORE_SOURCES, file)) ?? '')]));
  const bodyDoc = (endpoint: EndpointView): string | undefined => {
    const body = endpoint.body ?? endpoint.data;
    const name = body === undefined ? undefined : names.get(body);
    const doc = name === undefined ? undefined : schemaDocs.get(name);
    // an event's data says what it is; an endpoint's body only what it takes
    return doc === undefined || endpoint.method === undefined ? doc : `Body: ${doc}`;
  };

  const hubEndpoints = endpointsOf(hubLinkSpec.endpoints, QUIET);
  const capability = (name: string) => { const needs = capabilityOf(name); return needs === undefined ? undefined : `capability \`${needs}\``; };
  const linkOptions = { names, words: GUARD_WORDS, also: capability, fallback: bodyDoc };
  const fnNames = new Set(manifest.fns.map((fn) => fn.name));
  const byEndpoint = fnsByEndpoint(fnNames);
  const webEndpoints = endpointsOf(hubWebSpec.endpoints, QUIET);
  const webEvents = endpointsOf(hubWebSpec.events, QUIET);
  const fnDescriptions = new Map(manifest.fns.map((fn) => [`hub/${fn.name}`, fn.description]));
  const webOptions = {
    names, words: GUARD_WORDS, docs: webDocs, fns: byEndpoint,
    fallback: (endpoint: EndpointView) => fnDescriptions.get(byEndpoint.get(endpoint.name) ?? '') ?? bodyDoc(endpoint),
  };

  const generators: Record<string, () => string> = {
    'link-handshake': () => endpointTable(hubEndpoints.filter((e) => !e.guards.includes('linkSession')), { ...linkOptions, docs: hubDocs }),
    'link-linked': () => endpointTable(hubEndpoints.filter((e) => e.guards.includes('linkSession')), { ...linkOptions, docs: hubDocs }),
    'link-system': () => endpointTable(endpointsOf(systemLinkSpec.endpoints, QUIET), { names, words: GUARD_WORDS, docs: systemDocs, fallback: bodyDoc, open: 'the hub' }),
    'link-counts': () => `${String(hubEndpoints.length)} endpoints a system calls on the hub, ${String(Object.keys(systemLinkSpec.endpoints).length)} the hub calls on a system.`,
    'hub-agents': () => agentsTable(manifest.fns),
    'hub-static': () => staticTable(),
    'hub-injected': () => injectedTable(manifest.context),
    'hub-fns': () => hubFnTables(manifest.fns, manifest.groups ?? [], (name) => fnDefs[name]?.args),
    'hub-counts': () => {
      const count = (keep: (fn: FnDecl) => boolean) => String(manifest.fns.filter(keep).length);
      return `${String(manifest.fns.length)} fns: ${count((fn) => fn.tags.includes('admin'))} for admins only, ${count((fn) => fn.tags.includes('read'))} tagged \`read\`, ${count((fn) => fn.visibility === 'none' || fn.visibility === 'user')} never shown to the model.`;
    },
    'web-api': () => slices().map(({ slice, endpoints, events }) => {
      const pick = (list: typeof webEndpoints, wanted: readonly string[]) => list.filter((e) => wanted.includes(e.name));
      return [
        `### \`${slice}\``,
        ...(endpoints.length === 0 ? [] : [endpointTable(pick(webEndpoints, endpoints), { ...webOptions, http: true })]),
        ...(events.length === 0 ? [] : [eventTable(pick(webEvents, events), webOptions)]),
      ].join('\n\n');
    }).join('\n\n'),
    'web-counts': () => `${String(webEndpoints.length)} endpoints and ${String(webEvents.length)} event channels; ${String(webEndpoints.filter((e) => e.guards.includes('adminOnly')).length)} endpoints are for admins only, and ${String(byEndpoint.size)} are also hub fns.`,
  };

  return composeGuide({
    title: 'The hub\'s surface',
    intro: [
      'What can be called on the hub, by whom, with what: the system link (both directions), the hub\'s own fns the chat',
      'model can see, and the web API the browser uses.',
      '',
      '_Generated by `scripts/docs/hub-surface.ts` from the code (`npm run docs:hub-surface`); do not edit it by hand. The',
      'prose is in `scripts/docs/prose/hub-surface/`; the tables come from the ayepi specs (`packages/core/src/link.ts`,',
      '`packages/core/src/web.ts`) and their doc comments, and from the manifest the hub\'s catalog imports for itself._',
    ].join('\n'),
    outline: OUTLINE,
    api: { exports: [], external: [], reached: [] },
    prose: (id) => readText(join(PROSE_DIR, `${id}.md`)),
    file: (path) => readText(join(ROOT, path)),
    generators,
  });
}
