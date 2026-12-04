/** What the list of remote services (`ServiceRows`) shows of each: its row, and its state as a badge. */
import type { PageLocation } from '../client.ts';
import type { PartTone } from '../page-parts.ts';

/** A status as a badge: its word, its tone, and a dot that breathes while it is in motion. */
export interface StatusLook {
  readonly tone: PartTone;
  readonly word: string;
  readonly live: boolean;
}

/** One service as its row shows it. */
export interface ServiceRow {
  readonly key: string;
  /** The system page it opens. */
  readonly to: PageLocation;
  readonly label: string;
  readonly look: StatusLook;
  readonly where: string;
  readonly detail: string;
  /** A warning badge (tools mapped loosely). */
  readonly warning?: string | undefined;
  /** Its figures (what it mirrors). */
  readonly figures?: string | undefined;
}
