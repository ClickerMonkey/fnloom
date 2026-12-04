/**
 * Signing in to the local hub with the account `fnloom start` made (`admin.json` in its data folder), so the app opens
 * signed in. The hub's own `signIn` call over HTTP (`POST /api/signIn`), as the web app makes it before it has a
 * token; the tokens go to the web app, which keeps them as it keeps any sign-in (`packages/web/src/app/desktop.ts`).
 */
import type { AdminFile } from './local-hub.ts';

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** The hub's tokens for the account, or undefined when the hub refused it or couldn't be reached. */
export async function localSignIn(hubUrl: string, account: Pick<AdminFile, 'email' | 'password'>, fetcher: Fetch): Promise<unknown> {
  try {
    const response = await fetcher(`${hubUrl}/api/signIn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: account.email, password: account.password }),
    });
    if (!response.ok) { return undefined; }
    const tokens = await response.json();
    return typeof tokens === 'object' && tokens !== null && 'access' in tokens && 'refresh' in tokens ? tokens : undefined;
  } catch {
    return undefined;
  }
}
