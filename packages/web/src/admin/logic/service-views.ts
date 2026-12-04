/**
 * A fact about one thing an admin page shows (an instance's URL, sign-in, limits), as `FactList` draws it, and as
 * system pages draw it through the shared `Facts` component (`FactProps`).
 */

/** One fact as a label and value; a value that is code is drawn as code. */
export interface Fact {
  readonly label: string;
  readonly value: string;
  /** More, on hover (a full time). */
  readonly title?: string | undefined;
  readonly code?: boolean | undefined;
}
