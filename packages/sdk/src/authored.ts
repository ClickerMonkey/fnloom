/**
 * What an authoring fn answers (`authoredFn`): a pure gin type, apart from the authoring agent (`authoring.ts`, which
 * runs on the server), so a contract that declares an authoring fn stays importable in the browser, where its
 * system's client build draws its pages from it.
 */
import { g, json, type Infer } from './gin.ts';

/**
 * What an authoring fn answers the chat model with: the saved fn, what it does, how to call it again, and a short
 * preview of what it gives. Never the working context.
 */
export const authoredFn = g.obj({
  /** The fn's qualified name. */
  fn: g.text({ minLength: 1 }),
  version: g.num({ whole: true, min: 1 }),
  /** One line: `database/main.overdue(customer: text, limit?: num)`. */
  signature: g.text(),
  about: g.text(),
  /** An existing fn was the answer; nothing new was saved. */
  reused: g.bool(),
  /** A short look at what it gives (the first rows, the type), when there is one. */
  preview: g.optional(json()),
  /** How to call it again, as the chat model would write the call. */
  call: g.text(),
});
export type AuthoredFn = Infer<typeof authoredFn>;
