/**
 * The Vault: named, typed values any fn can need, that admins protect. An
 * **entry** (`VaultEntry`) has a unique snake_case name, a gin type, whether it is secret, who may see, change and use
 * it, and the hosts a secret may be sent to. Its **values** (`VaultValue`) are kept per scope: one for the hub, one
 * per group, one per person; a secret's value is sealed in the hub's `secrets` table. Every use, refusal, reveal and
 * change is a `VaultUse` row.
 *
 * Code reads an entry as `vault.<name>` (the plain value, of any gin shape). Everywhere else (models, run args, results,
 * transcripts, logs, the browser) a secret is only ever its **placeholder**, `⟦vault:<name>⟧`: plain text, safe to store
 * and show. It turns into the value only when the api system sends it to one of the entry's hosts, or when a system
 * whose grant names it reads it. The hub's guard (`hub/src/vault/guard.ts`) masks any secret value that shows up
 * anywhere back into its placeholder.
 */
import { z } from 'zod';
import { ShareRule } from './access.ts';
import { GinTypeDef } from './gin.ts';
import { ActorId, IDS, Json, QualifiedName, RunId, SecretId, SystemName, Timestamp } from './primitives.ts';

/** An entry's name: snake_case, 2 to 64 characters, starting with a letter (`maps_api_key`). */
export const VAULT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
export const VaultName = z.string().regex(VAULT_NAME_PATTERN, 'a vault name is snake_case: lower-case letters, digits and _, starting with a letter (maps_api_key)');
export type VaultName = z.infer<typeof VaultName>;

/** The brackets around a placeholder (U+27E6, U+27E7): text nobody types by accident. */
export const VAULT_OPEN = '⟦';
export const VAULT_CLOSE = '⟧';
/** A placeholder anywhere in text; its group is the entry's name. */
export const VAULT_PLACEHOLDER = /⟦vault:([a-z][a-z0-9_]{1,63})⟧/g;

/** An entry's placeholder: `⟦vault:<name>⟧`. */
export function vaultPlaceholder(name: string): string {
  return `${VAULT_OPEN}vault:${name}${VAULT_CLOSE}`;
}

/** Every entry name a value's placeholders name, in order of first appearance, each once (keys and nested values too). */
export function placeholdersIn(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      if (!node.includes(VAULT_OPEN)) return;
      for (const match of node.matchAll(VAULT_PLACEHOLDER)) found.add(match[1] ?? '');
      return;
    }
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (node !== null && typeof node === 'object') {
      for (const [key, item] of Object.entries(node)) { visit(key); visit(item); }
    }
  };
  visit(value);
  found.delete('');
  return [...found];
}

/** A value as the text a placeholder becomes: a string as itself, anything else as its JSON. */
export function vaultText(value: Json): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * The value with every placeholder in its strings (and keys) replaced by the text `resolve` gives for its name; a
 * placeholder `resolve` has nothing for is left as it is. A string that is only one placeholder becomes the value's text.
 */
export function withPlaceholders(value: Json, resolve: (name: string) => string | undefined): Json {
  const replace = (text: string): string => (text.includes(VAULT_OPEN) ? text.replace(VAULT_PLACEHOLDER, (whole, name: string) => resolve(name) ?? whole) : text);
  const visit = (node: Json): Json => {
    if (typeof node === 'string') return replace(node);
    if (Array.isArray(node)) return node.map(visit);
    if (node !== null && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, item]) => [replace(key), visit(item)]));
    return node;
  };
  return visit(value);
}

/** The host part of a URL, lower-cased, or undefined when it isn't one. */
export function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** A host an entry may be sent to: a hostname (`api.maps.example.com`) or a wildcard for its subdomains (`*.openai.com`). */
export const VaultHost = z.string().regex(/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i, 'a host is a name like api.example.com, or *.example.com for its subdomains');
export type VaultHost = z.infer<typeof VaultHost>;

/** Whether a host is on a hosts list (`*.example.com` covers `api.example.com`, not `example.com`). */
export function hostAllowed(hosts: readonly string[], host: string): boolean {
  const wanted = host.toLowerCase();
  return hosts.some((allowed) => (allowed.startsWith('*.') ? wanted.endsWith(allowed.slice(1)) && wanted.length > allowed.length - 1 : allowed === wanted));
}

/**
 * Whose value an entry takes: `shared` (one for everyone), `person` (each person their own, no fallback) or `either`
 * (a shared value a person may override with their own). A group's value sits between a person's and the shared one.
 */
export const VAULT_PERS = ['shared', 'person', 'either'] as const;
export const VaultPer = z.enum(VAULT_PERS);
export type VaultPer = z.infer<typeof VaultPer>;

/** Where a value is kept: the hub's (shared), a group's, or one person's. */
export const VaultScope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hub') }),
  z.object({ kind: z.literal('group'), group: ActorId }),
  z.object({ kind: z.literal('person'), person: ActorId }),
]);
export type VaultScope = z.infer<typeof VaultScope>;

/** A scope's stored key: `hub`, `group:<id>` or `person:<id>`. */
export function vaultScopeKey(scope: VaultScope): string {
  switch (scope.kind) {
    case 'hub': return 'hub';
    case 'group': return `group:${scope.group}`;
    case 'person': return `person:${scope.person}`;
  }
}

/** A scope from its stored key. */
export function vaultScopeOf(key: string): VaultScope {
  if (key === 'hub') return { kind: 'hub' };
  if (key.startsWith('group:')) return { kind: 'group', group: ActorId.parse(key.slice('group:'.length)) };
  return { kind: 'person', person: ActorId.parse(key.slice('person:'.length)) };
}

/**
 * Something that runs saying "I need entry X of type T" (`FnDecl.needs`, `Manifest.vault`). A need whose entry doesn't
 * exist makes it, pending, owned by whoever saved the fn; one whose entry has another type is refused at the save.
 */
export const VaultNeed = z.object({
  name: VaultName,
  /** Its gin type; text when absent. */
  type: GinTypeDef.optional(),
  /** Sealed at rest and shown only as its placeholder; true when absent. */
  secret: z.boolean().optional(),
  /** Whose value it takes; `shared` when absent. */
  per: VaultPer.optional(),
  label: z.string().min(1).max(120).optional(),
  /** What it holds and where it comes from, for whoever sets it ("API key from OpenWeather, Settings › API keys"). */
  description: z.string().max(2000).optional(),
  /** A secret's hosts: where its value may be sent (the declaring service's host). */
  hosts: z.array(VaultHost).optional(),
  /** A fn runs without it; the program sees `vault.<name>` missing. */
  optional: z.boolean().optional(),
});
export type VaultNeed = z.infer<typeof VaultNeed>;
export type VaultNeedInput = z.input<typeof VaultNeed>;

/** What declared an entry: fns, systems and people; shown as "Needed by". */
export const VaultOrigin = z.object({
  fns: z.array(QualifiedName).default([]),
  systems: z.array(SystemName).default([]),
  people: z.array(ActorId).default([]),
});
export type VaultOrigin = z.infer<typeof VaultOrigin>;

/**
 * A host a fn asked to send a secret to that isn't on its hosts list, waiting for an admin (`pending`) or refused
 * (`refused`, kept so the fn says why and nobody is asked again). An admin allowing it adds it to `hosts` and drops it here.
 */
export const VaultHostRequest = z.object({
  host: z.string(),
  status: z.enum(['pending', 'refused']),
  /** The fn whose save asked for it. */
  fn: QualifiedName.optional(),
  /** The person whose save asked for it. */
  by: ActorId,
  at: Timestamp,
  /** The admin who refused it. */
  decidedBy: ActorId.optional(),
});
export type VaultHostRequest = z.infer<typeof VaultHostRequest>;

/** The hub's row for an entry (`vaultEntries`, keyed by name). */
export const VaultEntry = z.object({
  name: VaultName,
  label: z.string().min(1).max(120),
  description: z.string().max(2000),
  type: GinTypeDef,
  secret: z.boolean(),
  per: VaultPer,
  /** A secret's hosts; a value is never sent anywhere else. Widening it is an admin's change. */
  hosts: z.array(z.string()),
  /** Hosts a person's fn asked for that wait for an admin, or that an admin refused. */
  hostRequests: z.array(VaultHostRequest).optional(),
  /** Who declared it (a system's entry is owned by the hub, which its admins manage). */
  owner: ActorId,
  /** Who may read its value: nobody for a secret (admins reveal it, audited); a non-secret's users otherwise. */
  see: ShareRule,
  /** Who may set its shared and group values (admins always may; a person always sets their own). */
  change: ShareRule,
  /** Whose runs may use it, without seeing it. */
  use: ShareRule,
  origin: VaultOrigin,
  /** Days a value may be kept before the people who may change it are reminded to replace it. */
  rotateEvery: z.number().int().min(1).max(3650).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type VaultEntry = z.infer<typeof VaultEntry>;

/** One value of an entry at one scope (`vaultValues`, keyed by entry and scope). A new value is a new version. */
export const VaultValue = z.object({
  entry: VaultName,
  /** `vaultScopeKey`: `hub`, `group:<id>`, `person:<id>`. */
  scope: z.string().min(1),
  /** A secret's value, sealed in the `secrets` table. */
  sealed: SecretId.optional(),
  /** A non-secret's value, as it is. */
  value: Json.optional(),
  /** A secret's last four characters (of its text), when it is long enough to show them. */
  last4: z.string().max(4).optional(),
  setBy: ActorId,
  setAt: Timestamp,
  version: z.number().int().min(1),
});
export type VaultValue = z.infer<typeof VaultValue>;

/** A vault use row's id. */
export const VaultUseId = IDS.vaultUse;
export type VaultUseId = z.infer<typeof VaultUseId>;

/** What a `VaultUse` row records. */
export const VAULT_USE_ACTIONS = ['use', 'reveal', 'set', 'rotate', 'clear', 'refused', 'declare', 'share', 'remove', 'host-allowed', 'host-refused'] as const;
export const VaultUseAction = z.enum(VAULT_USE_ACTIONS);
export type VaultUseAction = z.infer<typeof VaultUseAction>;

/** One audit row (`vaultUses`): never a value, at most a secret's last four characters. */
export const VaultUse = z.object({
  id: VaultUseId,
  entry: VaultName,
  action: VaultUseAction,
  /** The scope used, set or cleared (`vaultScopeKey`). */
  scope: z.string().optional(),
  /** The run's person, or the person who acted. */
  actor: ActorId,
  run: RunId.optional(),
  fn: QualifiedName.optional(),
  system: SystemName.optional(),
  host: z.string().optional(),
  reason: z.string().optional(),
  last4: z.string().max(4).optional(),
  at: Timestamp,
});
export type VaultUse = z.infer<typeof VaultUse>;

/** A value's last four characters to show (its text's), or none when it is too short to show any safely (under 12). */
export function vaultLast4(value: Json): string | undefined {
  const text = vaultText(value);
  return text.length >= 12 ? text.slice(-4) : undefined;
}

// ─── On the web ────────────────────────────────────────────────────────────────

/** How one scope's value stands for the person asking: set or not, when, by whom, and its last four when allowed. */
export const VaultValueState = z.object({
  set: z.boolean(),
  last4: z.string().optional(),
  setAt: Timestamp.optional(),
  setBy: ActorId.optional(),
  version: z.number().int().optional(),
  /** A non-secret's value, when the asker may see it. */
  value: Json.optional(),
});
export type VaultValueState = z.infer<typeof VaultValueState>;

/** An entry as a person sees it (`vaultList`, `vaultGet`): never a secret's value. */
export const VaultEntryView = VaultEntry.omit({ createdAt: true }).extend({
  ownerName: z.string().optional(),
  /** The shared value. */
  shared: VaultValueState,
  /** The asker's own value (for `person` and `either`). */
  mine: VaultValueState.optional(),
  /** Groups and people with a value of their own (counts; admins and the owner only). */
  groups: z.number().int().min(0),
  people: z.number().int().min(0),
  /** The value a run of the asker's would use: `person`, `group`, `hub`, or none. */
  resolves: z.enum(['person', 'group', 'hub', 'none']),
  /** No value at the scope its fns need: waiting for someone to set it. */
  pending: z.boolean(),
  mayUse: z.boolean(),
  /** May set the shared value. */
  mayChange: z.boolean(),
  /** May change its rules, hosts and description (its owner or an admin). */
  mayManage: z.boolean(),
  /** May reveal the shared value (an admin, on the web). */
  mayReveal: z.boolean(),
  lastUsed: Timestamp.optional(),
  /** A value is older than `rotateEvery`. */
  rotationDue: z.boolean(),
  placeholder: z.string(),
});
export type VaultEntryView = z.infer<typeof VaultEntryView>;

/** What `vaultList` keeps to: everything the asker may see, only those waiting for a value, theirs, or one fn's needs. */
export const VaultListQuery = z.object({
  filter: z.enum(['all', 'pending', 'mine']).optional(),
  /** Only the entries this fn needs. */
  fn: QualifiedName.optional(),
  text: z.string().max(200).optional(),
});
export type VaultListQuery = z.infer<typeof VaultListQuery>;

/** `vaultList`'s answer: the entries and how many wait for a value. */
export const VaultList = z.object({ entries: z.array(VaultEntryView), waiting: z.number().int().min(0) });
export type VaultList = z.infer<typeof VaultList>;

/** Declaring an entry (`hub/vault_declare`, the web's New entry): a need, with a non-secret's value if known. */
export const VaultDeclare = VaultNeed.extend({
  /** A non-secret's shared value; a secret's value only ever comes in through the set form. */
  value: Json.optional(),
});
export type VaultDeclare = z.infer<typeof VaultDeclare>;

/** Which value a set, clear or reveal is about: the shared one, the asker's own, or a group's. */
export const VaultTarget = z.union([z.literal('shared'), z.literal('mine'), z.object({ group: ActorId })]);
export type VaultTarget = z.infer<typeof VaultTarget>;

/** Setting a value (the web's set form: the only place a secret's value comes in). */
export const VaultSet = z.object({ name: VaultName, target: VaultTarget.default('shared'), value: Json });
export type VaultSet = z.infer<typeof VaultSet>;

/**
 * `hub/vault_set`'s args: a non-secret's value is set from a chat; a secret's never is (it would sit in the transcript),
 * so for a secret the fn answers with the set form's link instead.
 */
export const VaultSetArgs = z.object({
  name: VaultName,
  /** The person's own value instead of the shared one (an entry each person sets, or may override). */
  mine: z.boolean().optional(),
  /** A non-secret's value; leave it out for a secret. */
  value: Json.optional(),
});
export type VaultSetArgs = z.infer<typeof VaultSetArgs>;

/** What `hub/vault_set` answers: the entry as set, or the set form's link (for a secret) and what to tell the person. */
export const VaultSetAnswer = z.object({
  /** The entry, after setting a non-secret's value. */
  set: z.boolean(),
  /** The set form's path on the hub, for a secret: the person types the value there, and it is sealed on submit. */
  form: z.string().optional(),
  message: z.string(),
});
export type VaultSetAnswer = z.infer<typeof VaultSetAnswer>;

/** `hub/vault_clear`'s args. */
export const VaultClearArgs = z.object({ name: VaultName, mine: z.boolean().optional() });
export type VaultClearArgs = z.infer<typeof VaultClearArgs>;

/** Clearing a value. */
export const VaultClear = z.object({ name: VaultName, target: VaultTarget.default('shared') });
export type VaultClear = z.infer<typeof VaultClear>;

/** Changing an entry's rules, hosts or words (its owner or an admin; widening hosts or `use` to everyone is an admin's). */
export const VaultShare = z.object({
  name: VaultName,
  label: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  per: VaultPer.optional(),
  see: ShareRule.optional(),
  change: ShareRule.optional(),
  use: ShareRule.optional(),
  hosts: z.array(VaultHost).optional(),
  rotateEvery: z.number().int().min(1).max(3650).nullable().optional(),
});
export type VaultShare = z.infer<typeof VaultShare>;

/** An admin's answer to a host a fn asked for (`VaultHostRequest`): allowed (added to the entry's hosts) or refused. */
export const VaultHostDecide = z.object({ name: VaultName, host: z.string().min(1), allow: z.boolean() });
export type VaultHostDecide = z.infer<typeof VaultHostDecide>;

/** A page of an entry's audit, newest first. */
export const VaultUsesQuery = z.object({ name: VaultName, cursor: z.string().optional(), limit: z.number().int().min(1).max(200).optional() });
export type VaultUsesQuery = z.infer<typeof VaultUsesQuery>;
export const VaultUseView = VaultUse.extend({ actorName: z.string().optional() });
export type VaultUseView = z.infer<typeof VaultUseView>;
export const VaultUsesPage = z.object({ items: z.array(VaultUseView), cursor: z.string().optional() });
export type VaultUsesPage = z.infer<typeof VaultUsesPage>;

/** How one need of a fn stands for the person asking: whether it can run, and if not, why and who can fix it. */
export const VaultNeedState = z.object({
  name: VaultName,
  label: z.string(),
  secret: z.boolean(),
  optional: z.boolean(),
  /** It has a value this person's runs would use, and they may use it. */
  ready: z.boolean(),
  /** Why not, in words ("needs `maps_api_key`; an admin has been asked"). */
  reason: z.string().optional(),
});
export type VaultNeedState = z.infer<typeof VaultNeedState>;

/** Link (`vaultRead`): a system reads entries for a run (or outside one: shared values only, its granted names only). */
export const VaultReadRequest = z.object({
  run: RunId.optional(),
  names: z.array(VaultName).min(1).max(50),
  /** Where the values are about to be sent (the api system): each secret's hosts must cover it. */
  host: z.string().min(1).max(255).optional(),
});
export type VaultReadRequest = z.infer<typeof VaultReadRequest>;
/** The values read, by name; a name left out had no value (an optional need), with why. */
export const VaultReadAnswer = z.object({ values: z.record(z.string(), Json), missing: z.record(z.string(), z.string()).default({}) });
export type VaultReadAnswer = z.infer<typeof VaultReadAnswer>;
