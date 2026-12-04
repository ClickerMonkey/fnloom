/**
 * `artifacts/edit`'s text edits: exact find and replace, applied in order, never silently. A `find` that matches
 * nowhere, or more than once without `all`, is the caller's mistake, named with the edit's number and what it
 * matched, so the model fixes that one edit (a near miss is pointed out when whitespace is the only difference).
 */

/** One edit. */
export interface TextEdit {
  readonly find: string;
  readonly replace: string;
  readonly all?: boolean | undefined;
}

/** The edits' outcome: the new text and how many places each changed, or the problems by edit. */
export type EditsResult =
  | { readonly ok: true; readonly text: string; readonly replaced: number[] }
  | { readonly ok: false; readonly problems: Array<{ readonly path: string; readonly message: string }> };

/** How many times `find` occurs in `text`, without overlaps. */
export function occurrences(text: string, find: string): number {
  if (find === '') { return 0; }
  let count = 0;
  let at = text.indexOf(find);
  while (at >= 0) {
    count += 1;
    at = text.indexOf(find, at + find.length);
  }
  return count;
}

/** Whitespace squeezed, to tell a near miss. */
function squeezed(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Apply the edits in order; each sees the text the edits before it left. */
export function applyEdits(text: string, edits: readonly TextEdit[]): EditsResult {
  let current = text;
  const replaced: number[] = [];
  const problems: Array<{ path: string; message: string }> = [];
  edits.forEach((edit, index) => {
    const path = `edits.${String(index)}.find`;
    if (edit.find === '') { problems.push({ path, message: 'find is empty: give the exact text to replace.' }); return; }
    const count = occurrences(current, edit.find);
    if (count === 0) {
      const near = squeezed(current).includes(squeezed(edit.find));
      problems.push({
        path,
        message: near
          ? `Edit ${String(index + 1)}: find matches nothing exactly, but matches when spaces and line breaks are ignored: copy the text exactly as artifacts/read shows it.`
          : `Edit ${String(index + 1)}: find matches nothing in the source. Read the source (artifacts/read) and copy the text exactly.`,
      });
      return;
    }
    if (count > 1 && edit.all !== true) {
      problems.push({ path, message: `Edit ${String(index + 1)}: find matches ${String(count)} places. Add more of the text around it so it matches one, or set all: true to change every one.` });
      return;
    }
    current = edit.all === true ? current.split(edit.find).join(edit.replace) : current.replace(edit.find, () => edit.replace);
    replaced.push(edit.all === true ? count : 1);
  });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, text: current, replaced };
}
