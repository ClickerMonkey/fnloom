/**
 * Signing in to a remote service, shared by every instance-scoped system that calls one (an MCP server, an API
 * service). The shapes moved here from core, since only those systems, their pages and the hub's key connections read
 * them:
 *
 * - `RemoteAuth`: how an instance signs in. `none`: nothing to send. `bearer` / `headers`: a token or header values;
 *   shared, an admin types them into the instance's config (sealed as config secrets, `REMOTE_AUTH_SECRETS`); per
 *   person, each person types their own on the connections page (the connect `form` flow, `InstanceConnect`), kept as
 *   a secret the person owns. `oauth`: the browser flow through the hub's `/connect/callback`; per person, each person
 *   connects their own account; shared, one connection (an admin's) shared with everyone (`ShareRule`).
 * - `TypedAuth` (no OAuth), `RecordAuth` (no secret in it, for a record), `RemoteCredentials` (what the hub keeps for a
 *   person's connection) and `ConnectKeyRecord` (what the hub reads of a key-scoped system's key records).
 *
 * And what the hub's Connections page shows for an instance (`instanceConnectOf`, for `ctx.instanceConnect`) or a key
 * (`keyConnectOf`), the form a person fills for a per-person token or headers, the credentials kept for them, and the
 * headers a call sends. Shared tokens and header values are the instance's config secrets; per-person ones and OAuth
 * tokens are the person's connection, kept by the hub.
 */
import { ActorId, ConnectKey, type ConfigPath, type InstanceConnect, type Json } from '@fnloom/core';
import { z } from 'zod';
import { g, parseValue, wireType, type GinType } from './gin.ts';

/** Whose credentials a call uses: one set for everyone (`shared`) or each caller's own (`person`). */
export const RemoteAuthPer = z.enum(['shared', 'person']);
export type RemoteAuthPer = z.infer<typeof RemoteAuthPer>;

/** A header's name (`X-Api-Key`). */
export const HeaderName = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/);
export type HeaderName = z.infer<typeof HeaderName>;

/** Header values by name. Shared values are config secrets; per-person values are left out here. */
export const HeaderValues = z.record(HeaderName, z.string());
export type HeaderValues = z.infer<typeof HeaderValues>;

/** Nothing to send. */
const NoAuth = z.object({ kind: z.literal('none') });

/** A bearer token. */
const BearerAuth = z.object({
  kind: z.literal('bearer'),
  per: RemoteAuthPer,
  /** The shared token (a config secret); absent for `per: 'person'`. */
  token: z.string().min(1).optional(),
});

/** Header values. */
const HeadersAuth = z.object({
  kind: z.literal('headers'),
  per: RemoteAuthPer,
  /** The header names a person fills in (`per: 'person'`), or the shared values by name (config secrets). */
  names: z.array(HeaderName).min(1),
  values: HeaderValues.optional(),
});

/** The browser sign-in. */
const OAuthAuth = z.object({
  kind: z.literal('oauth'),
  per: RemoteAuthPer,
  /** Scopes to ask for; absent asks for what the server's metadata says it supports. */
  scopes: z.array(z.string().min(1)).optional(),
  /** A client registered by hand; absent, the instance registers itself (OAuth dynamic client registration). */
  clientId: z.string().min(1).optional(),
  /** That client's secret (a config secret), for a confidential client. */
  clientSecret: z.string().min(1).optional(),
});

/** How an instance signs in to its remote service. */
export const RemoteAuth = z.discriminatedUnion('kind', [NoAuth, BearerAuth, HeadersAuth, OAuthAuth]);
export type RemoteAuth = z.infer<typeof RemoteAuth>;

/**
 * The sign-ins that need no browser flow: none, a token or header values. A service whose OAuth endpoints are not
 * found from the server itself (an API service, unlike an MCP server) signs in with one of these.
 */
export const TypedAuth = z.discriminatedUnion('kind', [NoAuth, BearerAuth, HeadersAuth]);
export type TypedAuth = z.infer<typeof TypedAuth>;

/**
 * A `TypedAuth` with no secret in it: how a record (which never holds a secret) says its service signs in. A shared
 * token or shared header values are then one admin's connection shared with everyone (`InstanceConnect.share`), and a
 * per-person one each person's own connection, both kept by the hub as secrets.
 */
export const RecordAuth = z.discriminatedUnion('kind', [
  NoAuth,
  BearerAuth.omit({ token: true }),
  HeadersAuth.omit({ values: true }),
]);
export type RecordAuth = z.infer<typeof RecordAuth>;

/** The config paths (under an instance's `auth` field) that hold a `TypedAuth`'s secrets. */
export const TYPED_AUTH_SECRETS = ['auth.token', 'auth.values'] as const satisfies readonly ConfigPath[];

/** The config paths (under an instance's `auth` field) that hold secrets: sealed by the hub, never shown again. */
export const REMOTE_AUTH_SECRETS = ['auth.token', 'auth.values', 'auth.clientSecret'] as const satisfies readonly ConfigPath[];

/**
 * What a person connects with for an auth that is per person (or an OAuth shared through one connection): the connect
 * flow it maps to. `undefined` when calls need no connection at all.
 */
export function connectFlowOf(auth: RemoteAuth): 'oauth' | 'form' | undefined {
  if (auth.kind === 'oauth') return 'oauth';
  if (auth.kind === 'none' || auth.per === 'shared') return undefined;
  return 'form';
}

/** Per-person credentials kept by the hub for a `form` connection: the token or the header values the person typed. */
export const RemoteCredentials = z.union([
  z.object({ token: z.string().min(1) }),
  z.object({ headers: HeaderValues }),
  /** OAuth tokens, refreshed by the instance and handed back with `connectionUpdate`. */
  z.object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    tokenType: z.string().default('Bearer'),
    /** The client the tokens were issued to (one the instance registered itself), needed to refresh them. */
    clientId: z.string().min(1).optional(),
  }),
]);
export type RemoteCredentials = z.infer<typeof RemoteCredentials>;

/**
 * What the hub reads of each record of a key-scoped system's key type (`ConnectDecl.keys.type`): the key, the words on
 * its card, and how it signs in (`RemoteAuth`, from which the hub works out how people connect). Optional: `baseUrl`,
 * where its requests go (the card shows its host, so people see where a token goes before they type it), and
 * `privateTo`, the one person who sees and connects to it (absent: everyone who sees the system). Other fields are the
 * system's own.
 */
export const ConnectKeyRecord = z.looseObject({
  name: ConnectKey, label: z.string().min(1), auth: RemoteAuth, baseUrl: z.url().optional(), privateTo: ActorId.optional(),
});
export type ConnectKeyRecord = z.infer<typeof ConnectKeyRecord>;

/**
 * Whose typed token or header values a connect form takes: `person`, only a per-person auth's (each person their own);
 * `any`, a shared one's too (one admin types it for everyone, for a key whose record holds no secret: `keyConnectOf`).
 */
export type FormFor = 'person' | 'any';

/** The form to connect with a typed token or header values (`FormFor`); `undefined` for any other auth. */
export function connectForm(auth: RemoteAuth, who: FormFor = 'person'): GinType<Record<string, string>> | undefined {
  if (auth.kind !== 'bearer' && auth.kind !== 'headers') return undefined;
  if (auth.per === 'shared' && who === 'person') return undefined;
  const whose = auth.per === 'shared' ? 'The' : 'Your';
  if (auth.kind === 'bearer') {
    return g.obj({ token: g.field(g.text({ minLength: 1 }), { docs: `${whose} token (sent as \`Authorization: Bearer …\`).` }) });
  }
  return g.obj(Object.fromEntries(auth.names.map((name) => [name, g.field(g.text({ minLength: 1 }), { docs: `${whose} value for the \`${name}\` header.` })])));
}

/**
 * How people connect to an instance, for `ctx.instanceConnect`: OAuth (shared through an admin's sign-in when
 * `per: 'shared'`), a form for a per-person token or headers, or nothing to connect (shared credentials, or none).
 */
export function instanceConnectOf(label: string, auth: RemoteAuth): z.input<typeof InstanceConnect> {
  const flow = connectFlowOf(auth);
  const form = connectForm(auth);
  const share = auth.kind === 'oauth' && auth.per === 'shared';
  if (flow === 'oauth') { return { flow: { flow: 'oauth' }, share, title: share ? `Sign in to ${label} for everyone` : `Sign in to ${label}` }; }
  if (flow === 'form' && form !== undefined) { return { flow: { flow: 'form', form: wireType(form) }, title: `Connect to ${label}` }; }
  return { title: label };
}

/**
 * How people connect to a key of a key-scoped system (a record, which never holds a secret: an API service of the one
 * `api` instance), for the hub's Connections page: a per-person token or headers as each person's own form; a shared
 * token or headers as one admin's form, shared with everyone; OAuth as `instanceConnectOf`; nothing for no auth.
 */
export function keyConnectOf(label: string, auth: RemoteAuth): z.input<typeof InstanceConnect> {
  const form = auth.kind === 'bearer' || auth.kind === 'headers' ? connectForm(auth, 'any') : undefined;
  if (form === undefined || auth.kind === 'none' || auth.per === 'person') return instanceConnectOf(label, auth);
  return { flow: { flow: 'form', form: wireType(form) }, share: true, title: `Set ${label}'s sign-in for everyone` };
}

/** Whether calls use a person's connection (their own, or the one an admin shares) rather than the instance's config. */
export function usesConnections(auth: RemoteAuth): boolean {
  return connectFlowOf(auth) !== undefined;
}

/** The credentials a filled connect form makes, or what is wrong with it. */
export function credentialsFromForm(auth: RemoteAuth, form: Json, who: FormFor = 'person'): { readonly credentials: RemoteCredentials } | { readonly problem: string } {
  const type = connectForm(auth, who);
  if (type === undefined) { return { problem: 'This service connects without a form.' }; }
  let values: Record<string, string>;
  try {
    values = parseValue(type, form);
  } catch {
    return { problem: auth.kind === 'bearer' ? 'Give your token.' : 'Give a value for every header.' };
  }
  const token = values['token'];
  if (auth.kind === 'bearer' && token !== undefined) { return { credentials: { token } }; }
  return { credentials: { headers: values } };
}

/** The headers a person's credentials send. */
export function credentialHeaders(credentials: RemoteCredentials): Record<string, string> {
  if ('token' in credentials) { return { authorization: `Bearer ${credentials.token}` }; }
  if ('headers' in credentials) { return { ...credentials.headers }; }
  return { authorization: `${credentials.tokenType} ${credentials.accessToken}` };
}

/** The headers the instance's own config sends: a shared token or shared header values; none otherwise. */
export function sharedHeaders(auth: RemoteAuth): Record<string, string> {
  if (auth.kind === 'bearer' && auth.per === 'shared' && auth.token !== undefined) { return { authorization: `Bearer ${auth.token}` }; }
  if (auth.kind === 'headers' && auth.per === 'shared') { return { ...auth.values }; }
  return {};
}

/** A connection's credentials, read; `undefined` when they aren't `RemoteCredentials`. */
export function readCredentials(value: Json): RemoteCredentials | undefined {
  const read = RemoteCredentials.safeParse(value);
  return read.success ? read.data : undefined;
}

/** A short label for an account connected with a token or headers ("Token ending 4f2a"), never the secret itself. */
export function accountLabel(credentials: RemoteCredentials): string {
  if ('token' in credentials) { return `Token ending ${credentials.token.slice(-4)}`; }
  if ('headers' in credentials) { return `Headers ${Object.keys(credentials.headers).join(', ')}`; }
  return 'Signed in';
}

/**
 * Header names a log or a trace must not show: `authorization`, every name a `headers` auth uses, and the usual
 * key headers. Compare in lower case.
 */
export function secretHeaderNames(auth: RemoteAuth): ReadonlySet<string> {
  const names = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'api-key']);
  if (auth.kind === 'headers') { for (const name of auth.names) { names.add(name.toLowerCase()); } }
  return names;
}

/** Headers with the secret ones masked (`••••` and their last four characters), for a trace or a log. */
export function maskHeaders(headers: Readonly<Record<string, string>>, secret: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, secret.has(name.toLowerCase()) ? `••••${value.length > 12 ? value.slice(-4) : ''}` : value]));
}
