/**
 * What the hub says about its extensions (`GET /api/extensions`): each active extension's name and version, the web
 * bundle the app imports for it (served by the hub from the extension's package), and the capabilities it turns on.
 * The hub may answer with the bare list, or with the list and the hub's whole capability set (which then wins over the
 * union of the list's). A 404 means a hub without extensions: the public build's capabilities, nothing to load.
 * Signed in, the hub's whole capability set and its notices come from `GET /api/hubCapabilities` (`HubCapabilities`).
 * The shapes match the hub's `ExtensionView` and `CapabilitiesView`; the app reads them with plain requests so it
 * doesn't depend on the generated client knowing those endpoints.
 */
import { z } from 'zod';

/** One active extension. */
export const ExtensionListing = z.object({
  /** The extension's name, unique on the hub. */
  name: z.string().min(1),
  version: z.string(),
  /** Where its web bundle is: an ES module on the hub's own address that exports `register(api)`. */
  webBundle: z.string().min(1).optional(),
  /** The capabilities its license turned on. */
  capabilities: z.array(z.string()).default([]),
});
export type ExtensionListing = z.infer<typeof ExtensionListing>;

/** Something an admin should see about an extension (a license that expired or failed its check). */
export const ExtensionNotice = z.object({
  level: z.enum(['info', 'warning', 'error']),
  /** Absent for the hub's own (a one-person hub that has other people). */
  extension: z.string().optional(),
  text: z.string(),
});
export type ExtensionNotice = z.infer<typeof ExtensionNotice>;

/** What this hub may do (`GET /api/hubCapabilities`, signed in): its capabilities, seats, and notices for admins. */
export const HubCapabilities = z.object({
  capabilities: z.array(z.string()),
  seats: z.number().int().min(1),
  notices: z.array(ExtensionNotice).default([]),
});
export type HubCapabilities = z.infer<typeof HubCapabilities>;

/** The hub's answer: the bare list, or the list with the hub's capability set, seats and notices. */
export const ExtensionsResponse = z.union([
  z.array(ExtensionListing),
  z.object({
    extensions: z.array(ExtensionListing),
    capabilities: z.array(z.string()).optional(),
    seats: z.number().int().min(1).optional(),
    notices: z.array(ExtensionNotice).default([]),
  }),
]);
export type ExtensionsResponse = z.infer<typeof ExtensionsResponse>;

/** The answer in one shape. `capabilities` is undefined when the hub listed only the extensions. */
export interface ExtensionsListed {
  readonly extensions: readonly ExtensionListing[];
  readonly capabilities: readonly string[] | undefined;
  readonly seats: number | undefined;
  readonly notices: readonly ExtensionNotice[];
}

/** Read the hub's answer into one shape. */
export function readExtensions(response: ExtensionsResponse): ExtensionsListed {
  return Array.isArray(response)
    ? { extensions: response, capabilities: undefined, seats: undefined, notices: [] }
    : { extensions: response.extensions, capabilities: response.capabilities, seats: response.seats, notices: response.notices };
}
