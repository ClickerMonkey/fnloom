/**
 * What a context item keeps when its source writes it again (a system's new contract, a live resource section
 * rewritten, a memory edited): the hub's own findings about it. Its metadata (and the question and `when` the metadata
 * model wrote, while the source gives none), its flags, the pairs a person said aren't duplicates, its split, who
 * asked, when it should be looked at again, when the duplicate check last ran, and its owner and group. A changed content hash makes the
 * background job fill the metadata again and check it again, so nothing kept here goes stale for long.
 */
import type { ContextDecl, ContextRecord } from '@fnloom/core';

/** The record fields carried over. */
export type CarriedFields = Pick<ContextRecord, 'metadata' | 'duplicate' | 'contradiction' | 'notDuplicates' | 'split' | 'askedBy' | 'validUntil' | 'checked' | 'owner' | 'group' | 'createdBy'>;

/** The hub's findings on `existing` to keep on its new record (absent fields left out). */
export function carriedFields(existing: ContextRecord | undefined): Partial<CarriedFields> {
  if (existing === undefined) return {};
  const { metadata, duplicate, contradiction, notDuplicates, split, askedBy, validUntil, checked, owner, group, createdBy } = existing;
  return {
    ...(metadata === undefined ? {} : { metadata }), ...(duplicate === undefined ? {} : { duplicate }), ...(contradiction === undefined ? {} : { contradiction }),
    ...(notDuplicates === undefined ? {} : { notDuplicates }), ...(split === undefined ? {} : { split }), ...(askedBy === undefined ? {} : { askedBy }),
    ...(validUntil === undefined ? {} : { validUntil }), ...(checked === undefined ? {} : { checked }),
    // where it lives and who owns it stay as people set them
    ...(owner === undefined ? {} : { owner }), ...(group === undefined ? {} : { group }), ...(createdBy === undefined ? {} : { createdBy }),
  };
}

/** A new declaration with the question and `when` the metadata model wrote on the old one, where the new one has none. */
export function carriedDecl(existing: ContextRecord | undefined, decl: ContextDecl): ContextDecl {
  const filled = existing?.metadata?.fields ?? [];
  const question = decl.question ?? (filled.includes('question') ? existing?.decl.question : undefined);
  const when = decl.when ?? (filled.includes('when') ? existing?.decl.when : undefined);
  return { ...decl, ...(question === undefined ? {} : { question }), ...(when === undefined ? {} : { when }) };
}
