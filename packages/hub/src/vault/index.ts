/**
 * The vault module: named, typed values any fn can need, that admins protect.
 * Every surface (the web's Vault pages, the hub fns `hub/vault_*`, the system link's `vaultRead`, a run's start) asks
 * one `VaultService`, as someone (`VaultAsker`). The implementation is `StoreVaultService` (`vault/service.ts`); the
 * in-memory guard that masks every secret value back into its placeholder is `VaultGuard` (`vault/guard.ts`).
 */
import type {
  ActorId, FnRecord, Json, QualifiedName, RunId, SystemName, VaultClear, VaultDeclare, VaultEntry, VaultEntryView, VaultList, VaultListQuery, VaultName, VaultNeed, VaultNeedState,
  VaultHostDecide, VaultReadAnswer, VaultSet, VaultShare, VaultTarget, VaultUsesPage, VaultUsesQuery,
} from '@fnloom/core';
import type { VaultGuard } from './guard.ts';

export { VaultGuard, StreamMask } from './guard.ts';

/** A fn as the vault reads it: its name and its declared needs. */
export interface VaultFn {
  readonly name: FnRecord['name'];
  readonly decl: { readonly needs?: FnRecord['decl']['needs'] };
}

/** Who asks: a person, whether they are an admin, the groups they are in, and whether an admin is acting as them. */
export interface VaultAsker {
  readonly actor: ActorId;
  readonly admin: boolean;
  readonly groups: ReadonlySet<ActorId>;
  /** An admin acting as another person: they may not reveal anything. */
  readonly actingAs?: boolean | undefined;
}

/** What declared an entry: a fn being saved, a system going live, or a person. */
export type VaultDeclarer =
  | { readonly fn: QualifiedName; readonly owner: ActorId }
  | { readonly system: SystemName; readonly owner: ActorId }
  | { readonly person: ActorId };

/** A system reading entries over the link (`vaultRead`). */
export interface VaultRead {
  readonly system: SystemName;
  /** The names its grant lists (`grants.vault`); `*` reads what its runs' fns need or what it is about to send to a host. */
  readonly grant: readonly string[];
  readonly names: readonly VaultName[];
  readonly run?: RunId | undefined;
  readonly host?: string | undefined;
}

/** Why a vault read or a call was refused: one line for whoever asked, and the entry it is about. */
export class VaultRefused extends Error {
  readonly entry: string;
  readonly code: 'not-found' | 'not-allowed' | 'host' | 'not-granted' | 'no-value' | 'invalid' | 'conflict';

  constructor(entry: string, code: VaultRefused['code'], message: string) {
    super(message);
    this.name = 'VaultRefused';
    this.entry = entry;
    this.code = code;
  }
}

/** The vault. */
export interface VaultService {
  /** The in-memory registry every log line, run, event and model call is masked with. */
  readonly guard: VaultGuard;
  /** Open every sealed value and hold it in the guard (at start, before anything can leak one); re-seal on a key change. */
  load(): Promise<void>;
  /** Who a person is, as the vault asks. */
  asker(actor: ActorId, options?: { readonly actingAs?: boolean }): Promise<VaultAsker>;

  list(query: VaultListQuery, asker: VaultAsker): Promise<VaultList>;
  get(name: VaultName, asker: VaultAsker): Promise<VaultEntryView>;
  /** Make an entry (pending until a value is set), or link an existing one of the same type; a different type is refused. */
  declare(input: VaultDeclare, asker: VaultAsker, by?: VaultDeclarer): Promise<VaultEntryView>;
  /** Set a value: checked against the entry's type, sealed when secret, kept as a new version, held in the guard. */
  set(input: VaultSet, asker: VaultAsker): Promise<VaultEntryView>;
  clear(input: VaultClear, asker: VaultAsker): Promise<VaultEntryView>;
  share(input: VaultShare, asker: VaultAsker): Promise<VaultEntryView>;
  /** An admin allows a host a person's fn asked to send a secret to (added to its hosts), or refuses it; both audited. */
  decideHost(input: VaultHostDecide, asker: VaultAsker): Promise<VaultEntryView>;
  /** Remove an entry and its values; refused while a fn needs it unless `force`. */
  remove(name: VaultName, force: boolean, asker: VaultAsker): Promise<boolean>;
  uses(query: VaultUsesQuery, asker: VaultAsker): Promise<VaultUsesPage>;
  /** The audited reveal: an admin (not acting as anyone) for any value, a person for their own. */
  reveal(name: VaultName, target: VaultTarget, asker: VaultAsker): Promise<Json>;

  /** The problems a set of needs would cause (a name already declared with another type), for a save to refuse. */
  needProblems(needs: readonly VaultNeed[]): Promise<string[]>;
  /** Make the pending entries a fn's or a system's needs name, and add it to their "Needed by". */
  ensureNeeds(needs: readonly VaultNeed[], by: VaultDeclarer): Promise<void>;
  /** How each of a fn's needs stands for a person. */
  needsOf(fn: VaultFn, asker: VaultAsker): Promise<VaultNeedState[]>;
  /** Why a fn can't run for a person now (a required need with no value they may use), or undefined. Tells them once. */
  unavailable(fn: VaultFn, person: ActorId): Promise<string | undefined>;
  /** Why a call's args can't go ahead: a placeholder naming no entry, or one the person may not use; undefined when fine. */
  callProblem(args: Json, person: ActorId, fn: QualifiedName): Promise<string | undefined>;
  /** A system's read over the link, checked against its grant, the run's person, the hosts; every read and refusal audited. */
  read(input: VaultRead): Promise<VaultReadAnswer>;
  /** An entry's row. */
  entry(name: VaultName): Promise<VaultEntry | undefined>;
  /** Drop audit rows past `FNLOOM_VAULT_AUDIT_DAYS`, and remind about values past `rotateEvery`. */
  sweep(): Promise<void>;
}
