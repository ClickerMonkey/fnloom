/**
 * The app inside the fnloom desktop app (`packages/desktop`), which puts a small bridge on the window
 * (`window.fnloomDesktop`, from its preload script). In a browser there is none and nothing here does anything.
 *
 * - **Signing in:** on the hub the desktop app runs on this computer, it signs in with the account that hub made, so
 *   the person never sees the sign-in page there. On any other hub the bridge has no sign-in to give.
 * - **Notifications:** each new unread notification shows as a notification of the operating system, and clicking it
 *   opens what it leads to, as the inbox does.
 */
import { Tokens, type Notification } from '@fnloom/core';
import type { RouteLocationRaw } from 'vue-router';
import { noticeTarget, type SessionOfRun } from './routes.ts';

/** What the desktop app's preload script puts on the window. */
export interface DesktopBridge {
  /** The desktop app's version. */
  readonly version: string;
  /** Tokens for the hub the desktop app runs, signed in as its account; undefined on any other hub. */
  localSignIn(): Promise<unknown>;
  /** Show a notification; `open` runs when the person clicks it. */
  notify(notice: { title: string; body: string; tag?: string }, open: () => void): void;
}

declare global {
  interface Window {
    /** Put there by the desktop app's preload script; absent in a browser. */
    fnloomDesktop?: Partial<DesktopBridge>;
  }
}

/** Whether what is on the window is the whole bridge (an older or newer desktop app may differ). */
function wholeBridge(bridge: Partial<DesktopBridge>): bridge is DesktopBridge {
  return typeof bridge.version === 'string' && typeof bridge.localSignIn === 'function' && typeof bridge.notify === 'function';
}

/** The desktop app's bridge, when the app runs inside it. */
export function desktopBridge(win: Pick<Window, 'fnloomDesktop'>): DesktopBridge | undefined {
  const bridge = win.fnloomDesktop;
  return bridge !== undefined && wholeBridge(bridge) ? bridge : undefined;
}

/** What signing in from the desktop needs of the session store. */
export interface DesktopSession {
  readonly signedIn: { readonly value: boolean };
  keep(tokens: Tokens, remember?: boolean): void;
}

/** How long the app waits for the desktop app's sign-in before showing the sign-in page instead. */
export const DESKTOP_SIGN_IN_WAIT = 8_000;

/**
 * Sign in with the desktop app's local account when signed out; resolves whether it did. Never throws, and gives up
 * after `wait` ms (the sign-in page shows instead).
 */
export async function signInFromDesktop(bridge: DesktopBridge, session: DesktopSession, wait = DESKTOP_SIGN_IN_WAIT): Promise<boolean> {
  if (session.signedIn.value) { return false; }
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => { resolve(undefined); }, wait); });
    const answer = await Promise.race([bridge.localSignIn(), late]).finally(() => { clearTimeout(timer); });
    const tokens = Tokens.safeParse(answer);
    if (!tokens.success) { return false; }
    session.keep(tokens.data, true);
    return true;
  } catch {
    return false;
  }
}

/** What showing notifications needs of the stores. */
export interface DesktopNotices {
  readonly inbox: { onArrival(listener: (notification: Notification) => void): () => void };
  readonly sessionOfRun: SessionOfRun;
}

/**
 * Show each new notification on the desktop, once (the inbox can hear of one more than once); clicking one opens it.
 * Returns the function that stops.
 */
export function notifyOnDesktop(bridge: DesktopBridge, stores: DesktopNotices, router: { push(to: RouteLocationRaw): Promise<unknown> }): () => void {
  const shown = new Set<string>();
  return stores.inbox.onArrival((notification) => {
    if (shown.has(notification.id)) { return; }
    shown.add(notification.id);
    bridge.notify({ title: notification.title, body: notification.body, ...(notification.key === undefined ? {} : { tag: notification.key }) }, () => {
      void noticeTarget(notification, stores.sessionOfRun).then((target) => router.push(target)).catch(() => undefined);
    });
  });
}
