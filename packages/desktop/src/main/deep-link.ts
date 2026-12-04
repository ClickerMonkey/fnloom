/**
 * `fnloom://` links, which open the desktop app from a browser, an email or another app:
 *
 * - `fnloom://open/<path>`: open a page of the hub the app shows (`fnloom://open/chat` opens the chat).
 * - `fnloom://connect?url=<hub address>`: connect to a hub elsewhere (the app asks first, and remembers it).
 *
 * Anything else is ignored.
 */
import { hubOrigin } from './hub-url.ts';

export const PROTOCOL = 'fnloom';

export type DeepLink =
  | { readonly kind: 'open'; readonly path: string }
  | { readonly kind: 'connect'; readonly url: string };

/** What a `fnloom://` link asks for, or undefined when it isn't one the app understands. */
export function parseDeepLink(link: string): DeepLink | undefined {
  let url: URL;
  try { url = new URL(link); } catch { return undefined; }
  if (url.protocol !== `${PROTOCOL}:`) { return undefined; }
  // `fnloom://open/chat`: the host is the action; `fnloom:open/chat` (no slashes) puts it in the path
  const [action = '', ...rest] = (url.host !== '' ? [url.host, ...url.pathname.split('/')] : url.pathname.split('/')).filter((part) => part !== '');
  if (action === 'open') {
    let path: string;
    try { path = `/${rest.map((part) => encodeURIComponent(decodeURIComponent(part))).join('/')}`; } catch { return undefined; }
    return { kind: 'open', path: `${path}${url.search}` };
  }
  if (action === 'connect') {
    const target = hubOrigin(url.searchParams.get('url') ?? '');
    return target === undefined ? undefined : { kind: 'connect', url: target };
  }
  return undefined;
}

/** The first `fnloom://` link among command-line arguments (Windows and Linux pass the link as an argument). */
export function deepLinkInArgs(args: readonly string[]): string | undefined {
  return args.find((arg) => arg.toLowerCase().startsWith(`${PROTOCOL}:`));
}
