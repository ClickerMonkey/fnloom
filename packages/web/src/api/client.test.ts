import { describe, expect, it } from 'vitest';
import { API_EPOCH, parseUiVersion, UI_VERSION_HEADER } from '@fnloom/core';
import { createHub, recoverAndReconnect } from './client.ts';
import { UI_HEADER_VALUE, UI_VERSION } from './ui-version.ts';

/** The refusal retry itself is ayepi's (`client({ unauthorized })`, tested there); this is harness's part of it. */
describe('recoverAndReconnect', () => {
  it('reopens the socket only when the tab signed in again, and passes the answer on', async () => {
    let reconnects = 0;
    const socket = { reconnect: () => { reconnects += 1; } };
    expect(await recoverAndReconnect(() => Promise.resolve(true), socket)).toBe(true);
    expect(reconnects).toBe(1);
    expect(await recoverAndReconnect(() => Promise.resolve(false), socket)).toBe(false);
    expect(reconnects).toBe(1);
  });
});

describe('the version handshake', () => {
  it('sends this build on every call, beside the sign-in', async () => {
    const seen: Headers[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(input instanceof Request ? input.headers : init?.headers));
      return Promise.resolve(Response.json({ error: { code: 'NOPE', message: 'no' } }, { status: 500 }));
    };
    try {
      const { hub, socket } = createHub({ origin: 'http://hub.test', token: () => 'tok' });
      await hub.call('me', { transport: 'http' }).catch(() => undefined);
      socket.close();
    } finally {
      globalThis.fetch = real;
    }
    expect(seen[0]?.get(UI_VERSION_HEADER)).toBe(UI_HEADER_VALUE);
    expect(seen[0]?.get('authorization')).toBe('Bearer tok');
    expect(parseUiVersion(UI_HEADER_VALUE)).toEqual({ version: UI_VERSION.version, apiEpoch: API_EPOCH, build: UI_VERSION.build });
  });
});
