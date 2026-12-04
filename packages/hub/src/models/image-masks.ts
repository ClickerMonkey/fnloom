/**
 * How an edit's mask reaches the model, by who serves it (`ImageMaskUse`). aeye's model info doesn't say which edit
 * models take a real mask (library gap: plan § 9.4), so the hub keeps this small table of what each aeye provider does
 * with `ImageEditRequest.mask`:
 *
 * - OpenAI: the mask itself (transparent where the picture may change);
 * - Google: described to the model in words, with the mask as a picture after it;
 * - OpenRouter: dropped (only the picture and references are sent);
 * - Replicate: the mask itself for its fill and inpainting models, dropped by the rest;
 * - anything else (Bedrock, a system's provider): dropped.
 */
import type { ImageMaskUse } from '@fnloom/core';

/** Replicate's models that paint inside a mask (Flux Fill, the inpainting models). */
const REPLICATE_MASKED = /(^|[-/])(fill|inpaint|inpainting)([-/:]|$)/i;

/** How a mask sent with an edit reaches `model` on `provider` (aeye's provider name); `none` when no mask was sent. */
export function maskUseOf(provider: string, model: string, masked: boolean): ImageMaskUse {
  if (!masked) return 'none';
  switch (provider) {
    case 'openai': return 'real';
    case 'google': return 'described';
    case 'replicate': return REPLICATE_MASKED.test(model) ? 'real' : 'dropped';
    default: return 'dropped';
  }
}
