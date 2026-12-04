/**
 * The page host for the parts under a system page (`inject(PAGE_HOST)`): the same host the page gets as `host`, so a
 * part links to the system's pages and draws with the app's components without being handed them; and the app's parts
 * beside it (`inject(APP_PARTS)`: its admin components, links to its own places, sizes in words).
 */
import { inject } from 'vue';
import { APP_PARTS, type AppPartComponents, type AppParts } from '../app-parts.ts';
import { PAGE_HOST, type PageHost, type SharedComponents } from '../client.ts';

/** The page's host; throws outside a system page. */
export function usePageHost(): PageHost {
  const host = inject(PAGE_HOST);
  if (host === undefined) { throw new Error('a system page part needs the page host (PAGE_HOST): draw it under a page of client({ pages })'); }
  return host;
}

/** The app's parts beside the page host; throws outside a system page. */
export function useAppParts(): AppParts {
  const parts = inject(APP_PARTS);
  if (parts === undefined) { throw new Error('a system page part needs the app\'s parts (APP_PARTS): draw it under a page of client({ pages })'); }
  return parts;
}

/** Every component the app shares with a page: the host's and the admin parts. */
export function useParts(): SharedComponents & AppPartComponents {
  return { ...usePageHost().components, ...useAppParts().components };
}

/**
 * Whether a click on a link is a plain one, which the page handles by moving itself (`host.go`); a click that opens a
 * new tab or window keeps the link's own way. A plain click's default is prevented.
 */
export function plainClick(event: MouseEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) { return false; }
  event.preventDefault();
  return true;
}
