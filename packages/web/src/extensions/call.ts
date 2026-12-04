/**
 * Calling the hub's web API from an extension's web bundle (`WebExtensionApi.call`): an endpoint by name (an extension's
 * own slice, which the app's typed client doesn't know), over HTTP, as the signed-in person. It answers the hub's JSON as
 * `unknown`: the bundle reads it with its own schemas or types. A refusal for an expired
 * sign-in (401) signs in again once and sends the call again; any other refusal throws an `ExtensionCallError` with the
 * hub's words, so a page shows them as they are.
 */
import { UI_VERSION_HEADER } from '@fnloom/core';
import { UI_HEADER_VALUE } from '../api/ui-version.ts';

/** A refused call: the HTTP status, the hub's code and its words. */
export class ExtensionCallError extends Error {
  readonly status: number;
  readonly code: string;
  /** What the hub sent with a refusal it declared (`fail(status, data)`), when it sent any. */
  readonly data: unknown;

  constructor(status: number, code: string, message: string, data?: unknown) {
    super(message);
    this.name = 'ExtensionCallError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** What a call needs from the app. */
export interface CallDeps {
  readonly origin: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The access token, or '' when signed out. */
  readonly token: () => string;
  /** Sign in again after a 401; resolves whether it worked. */
  readonly recover: () => Promise<boolean>;
}

/** How to call an endpoint: `GET` for one declared with `method: 'GET'`, else `POST` (the default). */
export interface CallOptions {
  readonly method?: 'GET' | 'POST';
}

/** A field of an object, when the value is one. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/** The words of a refusal, from the hub's `{ error: { code, message } }` or a declared refusal's `{ reason }`. */
function refusalOf(status: number, body: unknown): ExtensionCallError {
  const error = field(body, 'error');
  const code = field(error, 'code');
  const message = field(error, 'message');
  const reason = field(body, 'reason');
  const words = typeof message === 'string' ? message : typeof reason === 'string' ? reason : `The hub answered ${status}.`;
  return new ExtensionCallError(status, typeof code === 'string' ? code : `HTTP_${status}`, words, error === undefined ? body : field(error, 'data'));
}

/** JSON text as a value of no known shape yet. */
function parseJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

/** Make the bundle's `call`. */
export function extensionCaller(deps: CallDeps): (endpoint: string, body?: unknown, options?: CallOptions) => Promise<unknown> {
  const once = async (endpoint: string, body: unknown, options: CallOptions): Promise<Response> => {
    const token = deps.token();
    const method = options.method ?? 'POST';
    return deps.fetch(`${deps.origin}/api/${encodeURIComponent(endpoint)}`, {
      method,
      // the version handshake, as the app's own calls send it
      headers: { [UI_VERSION_HEADER]: UI_HEADER_VALUE, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}), ...(token === '' ? {} : { authorization: `Bearer ${token}` }) },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  };
  return async (endpoint: string, body?: unknown, options: CallOptions = {}): Promise<unknown> => {
    let response = await once(endpoint, body, options);
    if (response.status === 401 && deps.token() !== '' && await deps.recover()) response = await once(endpoint, body, options);
    const text = await response.text();
    let parsed: unknown;
    try { parsed = text === '' ? undefined : parseJson(text); } catch { parsed = text; }
    if (!response.ok) throw refusalOf(response.status, parsed);
    return parsed;
  };
}
