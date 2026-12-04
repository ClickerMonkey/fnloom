/** Kinds describe their fns on their own system: the hub asks it over the link (`check`). */
import { splitName, SystemName, type InstanceName, type InstanceRef, type Json, type KindDescription, type QualifiedName } from '@fnloom/core';
import type { KindDescriber } from '../catalog/index.ts';
import type { LinkService } from './index.ts';

/** Thrown when the system a kind belongs to isn't connected, so nothing can describe its fns now. */
export class KindUnreachable extends Error {
  override readonly name = 'KindUnreachable';
}

/** Whether calls to an instance are held now, its store not ready (`SystemStores.holding`). */
export type StoreHolding = (ref: InstanceRef) => Promise<boolean>;

/**
 * Asks the connected system that defines a kind to check and describe a payload: the fn's own instance when it belongs
 * to one (a database's saved query is described where its tables are), else the system's default connection.
 *
 * The call would be held while the system's store isn't ready. The catalog's own re-describing must not wait for that:
 * it runs inside the instance's status changes, and the store's readiness reports (and the handshake) wait on those,
 * so a held `check` could only end when the hold ran out. Unless the caller asks to `wait` (someone authoring a fn),
 * a system whose store isn't ready is unreachable at once; its fns are described again when it reports ready.
 */
export class LinkKindDescriber implements KindDescriber {
  readonly #links: LinkService;
  #holding: StoreHolding | undefined;
  #hub: KindDescriber | undefined;

  constructor(links: LinkService) {
    this.#links = links;
  }

  /** Describe the hub's own kinds (`hub/*`, a saved llm fn) with this, in-process: the hub is not a link system. */
  hubKinds(describer: KindDescriber): void {
    this.#hub = describer;
  }

  /** Treat an instance whose calls `holding` says are held as unreachable, unless a describe asks to wait. */
  unreachableWhile(holding: StoreHolding): void {
    this.#holding = holding;
  }

  async describe(kind: QualifiedName, payload: Json, instance?: InstanceName, options: { readonly wait?: boolean } = {}): Promise<{ problems: string[]; description?: KindDescription | undefined }> {
    const { system, local } = splitName(kind);
    const name = SystemName.parse(system);
    if (system === 'hub' && this.#hub !== undefined) return this.#hub.describe(kind, payload, instance, options);
    const connection = this.#links.connection(name, instance);
    if (connection === undefined) { throw new KindUnreachable(`${instance === undefined ? system : `${system} ${instance}`} is not connected, so ${kind} can't describe a payload`); }
    if (options.wait !== true && await this.#holding?.({ system: connection.system, instance: connection.instance }) === true) {
      throw new KindUnreachable(`${system} is getting its storage ready, so ${kind} can't describe a payload now`);
    }
    return connection.peer.call('check', { kind: local, payload });
  }
}
