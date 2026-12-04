/**
 * An extension bundle's `call`: an endpoint of the hub's web API by name, as the signed-in person, with one renewal of
 * an expired sign-in and the hub's words on a refusal.
 */
import { describe, expect, it } from 'vitest';
import { UI_VERSION_HEADER } from '@fnloom/core';
import { UI_HEADER_VALUE } from '../api/ui-version.ts';
import { ExtensionCallError, extensionCaller } from './call.ts';

/** A fetch that answers from a list, recording each request. */
function fetcher(answers: Array<() => Response>) {
  const seen: Array<{ url: string; init: RequestInit; authorization: string | null }> = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    seen.push({ url, init, authorization: new Headers(init.headers).get('authorization') });
    const next = answers.shift();
    if (next === undefined) throw new Error('no answer left');
    return Promise.resolve(next());
  };
  return { fetch, seen };
}

describe('an extension\'s call', () => {
  it('posts the body as JSON with the sign-in, and reads the answer', async () => {
    const { fetch, seen } = fetcher([() => Response.json({ items: [1, 2] })]);
    const call = extensionCaller({ origin: 'https://hub.test', fetch, token: () => 'tok', recover: () => Promise.resolve(false) });
    await expect(call('people', { text: 'ann' })).resolves.toEqual({ items: [1, 2] });
    expect(seen[0]?.url).toBe('https://hub.test/api/people');
    expect(seen[0]?.init).toMatchObject({ method: 'POST', body: '{"text":"ann"}', headers: { authorization: 'Bearer tok', 'content-type': 'application/json', [UI_VERSION_HEADER]: UI_HEADER_VALUE } });
  });

  it('gets with no body, and answers nothing for an empty reply', async () => {
    const { fetch, seen } = fetcher([() => new Response('', { status: 200 })]);
    const call = extensionCaller({ origin: 'https://hub.test', fetch, token: () => '', recover: () => Promise.resolve(false) });
    await expect(call('ping', undefined, { method: 'GET' })).resolves.toBeUndefined();
    expect(seen[0]?.init).toEqual({ method: 'GET', headers: { [UI_VERSION_HEADER]: UI_HEADER_VALUE } });
  });

  it('renews an expired sign-in once and sends the call again', async () => {
    let token = 'old';
    const { fetch, seen } = fetcher([() => new Response('', { status: 401 }), () => Response.json({ ok: true })]);
    const call = extensionCaller({ origin: 'https://hub.test', fetch, token: () => token, recover: () => { token = 'new'; return Promise.resolve(true); } });
    await expect(call('people')).resolves.toEqual({ ok: true });
    expect(seen.map((one) => one.authorization)).toEqual(['Bearer old', 'Bearer new']);
  });

  it('throws the hub\'s words on a refusal', async () => {
    const { fetch } = fetcher([() => Response.json({ error: { code: 'PEOPLE_OFF', message: 'This hub is for one person.' } }, { status: 403 }), () => Response.json({ reason: 'That email and password don’t match.' }, { status: 401 })]);
    const call = extensionCaller({ origin: 'https://hub.test', fetch, token: () => '', recover: () => Promise.resolve(false) });
    const refused = await call('addUser', {}).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ExtensionCallError);
    expect(refused).toMatchObject({ status: 403, code: 'PEOPLE_OFF', message: 'This hub is for one person.' });
    await expect(call('signIn', {})).rejects.toMatchObject({ status: 401, code: 'HTTP_401', message: 'That email and password don’t match.' });
  });
});
