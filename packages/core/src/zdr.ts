/**
 * Zero data retention (ZDR): an admin setting for the whole hub (the `hubOptions` row keyed `zdr`). While it is on,
 * every model call the hub makes (chat, decisions, embeddings, images, transcription, speech, reranking) requires
 * that the provider keeps nothing of it: aeye picks only models that can be called that way, refuses a named one
 * that can't before anything is sent (`ZDRError`), and sends what holds it on each provider's API (OpenRouter
 * `provider.zdr`, OpenAI `store: false`). OpenAI, Anthropic and Amazon Bedrock keep no data only for an account with
 * a ZDR arrangement, which the admin says per provider (`zdrAccount` on its record); Google's Gemini API offers none.
 *
 * The hub lists every model it is set to use that can't keep it (`ZdrUse`): the roles, the decision, search and auto
 * mode settings, the search embedders and the model categories, each with where it is used and where to change it,
 * and tells the admins while any remain.
 */
import { z } from 'zod';
import { ActorId, Timestamp } from './primitives.ts';

/** The hub option keyed `zdr`. */
export const ZDR_OPTION = 'zdr';

/** The setting: whether every model call must keep no data at its provider. */
export const ZdrSetting = z.object({ required: z.boolean() });
export type ZdrSetting = z.infer<typeof ZdrSetting>;

/** The setting before any admin chose: off. */
export const ZDR_DEFAULT: ZdrSetting = { required: false };

/**
 * A model the hub is set to use that can't be called with zero data retention: where it is used (in words, and the
 * models page query that opens that setting), and why it can't.
 */
export const ZdrUse = z.object({
  /** Where it is used, in words: `the Decisions role`, `the search embedder (documents)`, `the Fast category`. */
  where: z.string(),
  model: z.string(),
  provider: z.string().optional(),
  reason: z.string(),
  /** The admin models page's query that opens where it is set (`{ tab: 'roles', role: 'decide' }`). */
  fix: z.record(z.string(), z.string()),
});
export type ZdrUse = z.infer<typeof ZdrUse>;

/** The setting as the admin page shows it: who set it and when, and the models in use that can't keep it. */
export const ZdrView = z.object({
  value: ZdrSetting,
  setBy: ActorId.optional(),
  updatedAt: Timestamp.optional(),
  /** Models the hub is set to use that can't be called with zero data retention (only listed while it is required). */
  problems: z.array(ZdrUse),
});
export type ZdrView = z.infer<typeof ZdrView>;

/** The words every refusal and picker row starts with while zero data retention is required. */
export function zdrBlocked(reason: string): string {
  return `Zero data retention is required, and ${reason.replace(/\.$/, '')}.`;
}
