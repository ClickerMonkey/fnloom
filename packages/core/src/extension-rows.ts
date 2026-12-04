/**
 * Rows an extension keeps in the hub's own database (`extensionRows`): one shared table, so an extension's records
 * (an audit log, a usage report) live in the hub's store, transactions and backups (SQLite, or a store driver such as
 * Postgres that several hubs share) without a table of their own. Each row belongs to one extension (`extension`, its
 * `HubExtension.name`) and one of its collections (`collection`), is keyed by its `id` within them, has a time (`at`)
 * the table is indexed by, and holds its fields as a JSON object (`data`), which list reads can filter and sort on.
 */
import { z } from 'zod';
import { JsonObject, Timestamp } from './primitives.ts';

/** An extension's name or one of its collections: lower case words joined by `-` or `.`. */
export const ExtensionRowPart = z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, 'lower case words joined by - or .');

/** One row an extension keeps. */
export const ExtensionRow = z.object({
  /** The extension's name. */
  extension: ExtensionRowPart,
  /** Which of its collections. */
  collection: ExtensionRowPart,
  /** Its key within the collection; rows of one collection with the same time are ordered by it. */
  id: z.string().min(1).max(512),
  /** When it was made (or the time it is ordered and kept by). */
  at: Timestamp,
  /** Its fields. */
  data: JsonObject,
});
export type ExtensionRow = z.infer<typeof ExtensionRow>;
