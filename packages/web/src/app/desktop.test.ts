import { describe, expect, it, vi } from 'vitest';
import type { Notification, Tokens } from '@fnloom/core';
import { notification, tokens as makeTokens } from '../test/fakes.ts';
import { desktopBridge, notifyOnDesktop, signInFromDesktop, type DesktopBridge } from './desktop.ts';

const tokens = makeTokens({ access: 'a.b.c' });

function bridge(over: Partial<DesktopBridge> = {}): DesktopBridge {
  return { version: '0.7.0', localSignIn: () => Promise.resolve(undefined), notify: () => undefined, ...over };
}

function session(signedIn = false) {
  const kept: { tokens: Tokens; remember: boolean | undefined }[] = [];
  return { kept, store: { signedIn: { value: signedIn }, keep: (t: Tokens, remember?: boolean) => { kept.push({ tokens: t, remember }); } } };
}

describe('the desktop app bridge', () => {
  it('is there only when the desktop app put a whole bridge on the window', () => {
    expect(desktopBridge({})).toBeUndefined();
    expect(desktopBridge({ fnloomDesktop: { version: '1' } })).toBeUndefined();
    const whole = bridge();
    expect(desktopBridge({ fnloomDesktop: whole })).toBe(whole);
  });
});

describe('signInFromDesktop', () => {
  it('keeps the tokens the desktop app signs in with, remembered', async () => {
    const { kept, store } = session();
    expect(await signInFromDesktop(bridge({ localSignIn: () => Promise.resolve(tokens) }), store)).toBe(true);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.tokens.access).toBe('a.b.c');
    expect(kept[0]?.remember).toBe(true);
  });

  it('does nothing when already signed in, on another hub, or when the answer is not tokens', async () => {
    const localSignIn = vi.fn(() => Promise.resolve(tokens));
    const signedIn = session(true);
    expect(await signInFromDesktop(bridge({ localSignIn }), signedIn.store)).toBe(false);
    expect(localSignIn).not.toHaveBeenCalled();

    const other = session();
    expect(await signInFromDesktop(bridge(), other.store)).toBe(false);
    expect(await signInFromDesktop(bridge({ localSignIn: () => Promise.resolve({ access: 1 }) }), other.store)).toBe(false);
    expect(await signInFromDesktop(bridge({ localSignIn: () => Promise.reject(new Error('gone')) }), other.store)).toBe(false);
    expect(other.kept).toEqual([]);
  });

  it('gives up on a sign-in that never answers, so the sign-in page shows', async () => {
    const { kept, store } = session();
    expect(await signInFromDesktop(bridge({ localSignIn: () => new Promise(() => undefined) }), store, 20)).toBe(false);
    expect(kept).toEqual([]);
  });
});

describe('notifyOnDesktop', () => {
  it('shows each arriving notification, and clicking it opens what it leads to', async () => {
    let arrive: ((n: Notification) => void) | undefined;
    const stop = vi.fn();
    const shown: { notice: { title: string; body: string; tag?: string }; open: () => void }[] = [];
    const push = vi.fn((_to: unknown) => Promise.resolve());
    const off = notifyOnDesktop(
      bridge({ notify: (notice, open) => { shown.push({ notice, open }); } }),
      { inbox: { onArrival: (listener) => { arrive = listener; return stop; } }, sessionOfRun: () => Promise.resolve(undefined) },
      { push },
    );
    const approval = notification({ title: 'Approve a write', body: 'fs wants to write notes.md', link: { approval: 'apr_1' }, key: 'k1' });
    arrive?.(approval);
    // heard twice, shown once
    arrive?.(approval);
    expect(shown.map((s) => s.notice)).toEqual([{ title: 'Approve a write', body: 'fs wants to write notes.md', tag: 'k1' }]);
    shown[0]?.open();
    await vi.waitFor(() => { expect(push).toHaveBeenCalledTimes(1); });
    off();
    expect(stop).toHaveBeenCalled();
  });
});
