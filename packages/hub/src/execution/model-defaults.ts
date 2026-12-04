/**
 * Default models per person: what an extension says a person's chat uses when nothing chose a model (no model on the
 * chat, none on its agent fn). The hub asks them in the order they were added; the first that answers wins, and
 * without an answer the `chat` role decides as before (`ModelResolver`). An extension adds one with
 * `HubExtension.modelDefaults` (a group's default model, say); a default that throws is logged and skipped, so a
 * broken default never stops a chat.
 */
import type { Logger } from '@ayepi/log';
import type { ActorId, ModelChoice } from '@fnloom/core';

/** Who a call with no model chosen is for. */
export interface ModelDefaultAsk {
  /** The person the chat or run is for. */
  readonly actor: ActorId;
}

/** A model on one provider (a provider's id, such as a connected system's `models/vllm`, may hold a `/` too). */
export interface ModelPin {
  readonly model: string;
  readonly provider: string;
}

/** What a default answers: a choice (a model, a category, automatic selection), or a model pinned to its provider. */
export type DefaultChoice = ModelChoice | ModelPin;

/** A default: the model choice for this person, or undefined to leave it to the next default and the `chat` role. */
export interface ModelDefault {
  /** Its name, for logs. */
  readonly name: string;
  choose(ask: ModelDefaultAsk): DefaultChoice | undefined | Promise<DefaultChoice | undefined>;
}

/** The defaults extensions added, asked in order. */
export class ModelDefaults {
  readonly #added: ModelDefault[] = [];
  readonly #log: Pick<Logger, 'warn'> | undefined;

  constructor(log?: Pick<Logger, 'warn'>) {
    this.#log = log;
  }

  /** Add a default; refused for a name already added. */
  add(one: ModelDefault): void {
    if (this.#added.some((added) => added.name === one.name)) throw new Error(`model default ${one.name}: the name is taken`);
    this.#added.push(one);
  }

  /** The names, in the order they are asked. */
  names(): readonly string[] {
    return this.#added.map((one) => one.name);
  }

  /** The first default's choice for this person, or undefined when none answers. */
  async choose(ask: ModelDefaultAsk): Promise<DefaultChoice | undefined> {
    for (const one of this.#added) {
      try {
        const chosen = await one.choose(ask);
        if (chosen !== undefined) return chosen;
      } catch (error) {
        this.#log?.warn('model.default.failed', { name: one.name, actor: ask.actor }, error);
      }
    }
    return undefined;
  }
}
