/**
 * Pairing: an instance the hub has never seen (or a known instance name with a different key) waits for an admin.
 * With a code, the system shows a short code, a link and a QR code of the link (`/pair/:pairing?code=`), and the
 * admin confirms the code matches; with a one-time token made by an admin, the pairing is approved at once. While it
 * waits, the system says what it is (`pairingInfo`: description, instance, config type), so the pairing page can ask
 * for config and the admin can rename the instance as they approve. Either way the hub then tells the waiting socket
 * `paired`, and the system says hello again to get a challenge. Installed instances are paired at install with a key
 * the hub made.
 *
 * An instance is known by its key: a hello whose key matches an instance of the system proves it as that instance,
 * whatever name it asked for (the admin may have renamed it), and its welcome says the name it was paired as.
 *
 * Pairing with a code never replaces a paired instance's key: that needs a token made for the system's name (or the
 * instance's auto-pair secret). Requests are rate limited per address and in all (`PairingLimits`), and a request for
 * a name an address is already asking about takes that request over, so the admins hear about it once.
 *
 * Either way of pairing may grant auto pair (`link/auto-pair.ts`); an instance that later brings its secret with a new
 * key is re-keyed by `autoPaired` once it signs the challenge with that key.
 */
import { reject as refuse, type Peer } from '@ayepi/core';
import type { Logger } from '@ayepi/log';
import { limiter, type Limiter, type RateLimitStore } from '@ayepi/rate';
import {
  MAIN_INSTANCE, instanceLabel, isReservedSystemName, mintId, type ActorId, type GinTypeDef, type Hello, type HelloReply, type InstanceRecord,
  type InstanceRef, type Json, type PairingId, type PairingInfo, type PairingRequest, type PairingToken, type SystemLinkSpec, type SystemName,
  type SystemRecord, type Timestamp, type AutoPairChoice, type ConfigPath, type FnRecord, type InstallSubject, type HostedBy, type RunId, type PairingGrant, type PairingGrantRequest, type QualifiedName, type InstallChecks, type SystemStage,
} from '@fnloom/core';
import type { EventBus } from '../bus.ts';
import { allRows } from '../store/rows.ts';
import { limitKey } from '../api/client-address.ts';
import { messageOf } from '../catalog/scope.ts';
import type { HubStore } from '../store/index.ts';
import type { AutoPairService } from './auto-pair.ts';
import type { PairingChoice, PairingService } from './index.ts';
import { fingerprint, pairingCode, randomToken, sha256Hex } from './keys.ts';
import { secretRefsRefusal, type ConfigSecretKeeper } from './config-secrets.ts';
import { pairedInstance } from './install.ts';
import type { InstanceKeeper } from './status.ts';

/** What pairing needs. */
export interface PairingOptions {
  readonly store: HubStore;
  readonly bus: EventBus;
  readonly log: Logger;
  readonly clock: () => number;
  readonly instances: InstanceKeeper;
  /** Auto-pair secrets, granted when an admin chose auto pair. */
  readonly autoPairs: AutoPairService;
  /** Checks a config value against a config type (the catalog's `check`); the problems, none when it fits. */
  readonly check: (system: SystemName, type: GinTypeDef, value: Json) => Promise<string[]>;
  /** The config type of a system whose contract the hub has (it wins over what a waiting system said). */
  readonly configType: (system: SystemName) => Promise<GinTypeDef | undefined>;
  /** The secret fields of a system's config, from its contract when the hub has it. */
  readonly configSecrets: (system: SystemName) => Promise<readonly ConfigPath[] | undefined>;
  /** Seals the secret fields of a config chosen at approval. */
  readonly secrets: ConfigSecretKeeper;
  /** The hub as phones reach it (`FNLOOM_PUBLIC_URL`); unset, links use the address the system dialed. */
  readonly publicUrl?: string | undefined;
  /** How long a pairing request waits for an admin. */
  readonly timeout: number;
  /** Build 6: how long a token granted to an approved install run stays good (`grantPairing`). */
  readonly grantTtl: number;
  /** Build 6: a fn's record, to check the install run's fn is approved by admins. */
  readonly fn: (name: QualifiedName) => Promise<FnRecord | undefined>;
  /** Build 7: the stage a newly paired system starts at (`installed` while new systems are reviewed before going live). */
  readonly firstStage: () => SystemStage;
  /** Build 7: keep an install run's checks (scan and tests from its approval card) on the system's review. */
  readonly keepChecks: (system: SystemName, checks: InstallChecks) => Promise<void>;
}

/** Where a socket asking to pair came from. */
export interface PairingAsker {
  readonly address: string;
  /** The origin the system reached the hub at (`http://192.168.1.21:4300`), for the pairing link. */
  readonly origin: string;
  /** The socket's peer, told `paired` once the request is approved. */
  readonly peer: Peer<SystemLinkSpec>;
}

/** How many pairing requests the hub takes: per address, and from every address together, in one window. */
export interface PairingLimitOptions {
  readonly perAddress: number;
  readonly total: number;
  readonly window: number;
  readonly clock: () => number;
  readonly log: Logger;
  /** Where the counts live (the hub database); in memory when absent. */
  readonly rate?: RateLimitStore | undefined;
}

/** Counts pairing requests (with a code, or with an auto-pair secret) with `@ayepi/rate`, refusing past the limits. */
export class PairingLimits {
  readonly #options: PairingLimitOptions;
  readonly #address: Limiter;
  readonly #total: Limiter;

  constructor(options: PairingLimitOptions) {
    this.#options = options;
    const store = options.rate === undefined ? {} : { store: options.rate };
    this.#address = limiter({ limit: options.perAddress, window: options.window, algorithm: 'sliding-window', prefix: 'pairing-address', ...store });
    this.#total = limiter({ limit: options.total, window: options.window, algorithm: 'sliding-window', prefix: 'pairing-total', ...store });
  }

  /**
   * Count one request from `address`; refused (429) when it, or every address together, asked too often. With
   * `cost` 0 nothing is counted, and it is refused when no request is left (before trying a pairing token, which
   * counts only when refused).
   */
  async check(address: string, system: SystemName, cost: 0 | 1 = 1): Promise<void> {
    const now = this.#options.clock();
    for (const [counter, key] of [[this.#address, address], [this.#total, 'all']] as const) {
      const result = await counter.check(limitKey(key), { now, cost });
      if (!result.allowed || (cost === 0 && result.remaining < 1)) {
        this.#options.log.warn('pairing.limited', { system, address, scope: counter === this.#total ? 'total' : 'address' });
        throw refuse(429, 'PAIRING_LIMITED', `too many pairing requests; try again in ${Math.ceil(result.retryAfter / 1000)}s`);
      }
    }
  }
}

/** The refusal of a code pairing that would replace a paired instance's key. */
function rekeyNeedsToken(name: SystemName): Error {
  return refuse(403, 'REKEY_NEEDS_TOKEN', `${name} is paired already: to pair it again, an admin makes a pairing token for ${name}`);
}

/** A known instance a hello's key matches, so it gets a challenge rather than a pairing. */
export interface KnownKey {
  readonly instance: InstanceRecord;
}

/** Pairing requests and tokens, kept in the hub store. */
export class StorePairingService implements PairingService {
  readonly #options: PairingOptions;
  /** Sockets waiting on a request, with the origin they dialed (for links made later). */
  readonly #waiting = new Map<PairingId, { peer: Peer<SystemLinkSpec>; origin: string }>();

  constructor(options: PairingOptions) {
    this.#options = options;
  }

  /** Where an admin approves a pairing: the pairing page, with the code when there is one (so a scan carries it). */
  approvalUrl(request: Pick<PairingRequest, 'id' | 'code'>, origin: string): string {
    const base = (this.#options.publicUrl ?? origin).replace(/\/$/, '');
    return `${base}/pair/${encodeURIComponent(request.id)}${request.code === undefined ? '' : `?code=${encodeURIComponent(request.code)}`}`;
  }

  /** The instance of a system whose paired key a hello carries, if any (an instance is known by its key). */
  async known(hello: Hello): Promise<KnownKey | undefined> {
    const keyFingerprint = fingerprint(hello.publicKey);
    const matching = (await this.#options.instances.of(hello.name)).filter((i) => i.status !== 'removed' && i.keyFingerprint === keyFingerprint);
    const instance = matching.find((i) => i.instance === hello.instance) ?? matching[0];
    return instance === undefined ? undefined : { instance };
  }

  /**
   * Start pairing for a hello the hub can't accept with a challenge. With a valid pairing token it is approved at
   * once; otherwise it waits for an admin with a code. An unexpired request for the same instance and key is reused;
   * one from the same address for the same name and instance (another key) is taken over by this hello, with a new
   * code, so the admins are told once. A token replaces the key of an instance already paired only when it was made
   * for that system's name, so a token meant for a new system can't take over an existing one; a code never does.
   * Names the hub keeps for itself are refused.
   */
  async start(hello: Hello, asker: PairingAsker): Promise<HelloReply> {
    if (isReservedSystemName(hello.name)) { throw refuse(403, 'RESERVED_NAME', `${hello.name} is a name the hub keeps for itself`); }
    const { store, clock, timeout } = this.#options;
    const now = clock();
    const keyFingerprint = fingerprint(hello.publicKey);
    const rekeys = await this.#rekeys({ system: hello.name, instance: hello.instance }, keyFingerprint);
    const base = {
      name: hello.name, instance: hello.instance, keyFingerprint, publicKey: hello.publicKey, version: hello.version, address: asker.address,
      createdAt: now, expiresAt: now + timeout, ...(rekeys ? { replaces: hello.name } : {}),
    };

    if (hello.pairingToken !== undefined) {
      const token = await this.#redeem(hello.pairingToken, hello, rekeys);
      // a token granted to an install run names its instance and may replace that instance's key
      const request = await store.table('pairings').insert({ ...base, id: mintId('pairing'), method: 'token', status: 'approved', ...(token.boundTo === undefined ? {} : { replaces: hello.name }) });
      const record = await this.#pair(request, token.createdBy, {});
      if (token.boundTo !== undefined) { await this.#hosted(record, token.boundTo); }
      if (token.autoPair !== undefined) { await this.#options.autoPairs.grant(record, token.autoPair, token.createdBy); }
      this.#options.bus.publish('pairing', { pairing: request });
      await this.#supersede(request);
      this.#tellPaired(request.id, asker.peer);
      return { kind: 'pairing', pairing: request.id, url: this.approvalUrl(request, asker.origin), expiresAt: request.expiresAt };
    }

    if (rekeys) { throw rekeyNeedsToken(hello.name); }
    const pending = (await allRows(store.table('pairings'), { where: { name: hello.name, status: 'pending', method: 'code' } })).filter((r) => r.expiresAt > now);
    const same = pending.find((r) => r.keyFingerprint === keyFingerprint && (r.instance ?? MAIN_INSTANCE) === hello.instance);
    // (the same instance only: two instances of a fleet on one machine may ask at once)
    const fromThere = same === undefined ? pending.find((r) => r.address === asker.address && (r.instance ?? MAIN_INSTANCE) === hello.instance) : undefined;
    let request: PairingRequest;
    if (same !== undefined) {
      request = same;
    } else if (fromThere === undefined) {
      request = await store.table('pairings').insert({ ...base, id: mintId('pairing'), method: 'code', code: pairingCode(), status: 'pending' });
      this.#options.bus.publish('pairing', { pairing: request });
      this.#options.log.info('pairing.requested', { pairing: request.id, system: request.name, instance: hello.instance, method: 'code' });
    } else {
      // the same address asking again for the same name: this hello takes the request over, so it is announced once
      // (what the earlier socket said about itself was its own, so it goes)
      const { description: _description, configType: _type, configSecrets: _secrets, store: _store, replaces: _replaces, ...earlier } = fromThere;
      request = await store.table('pairings').put({ ...earlier, ...base, createdAt: earlier.createdAt, expiresAt: earlier.expiresAt, code: pairingCode() });
      this.#waiting.delete(request.id);
      this.#options.bus.publish('pairing', { pairing: request });
      this.#options.log.info('pairing.requested.again', { pairing: request.id, system: request.name, instance: hello.instance });
    }
    this.#waiting.set(request.id, { peer: asker.peer, origin: asker.origin });
    return {
      kind: 'pairing', pairing: request.id, ...(request.code === undefined ? {} : { code: request.code }),
      url: this.approvalUrl(request, asker.origin), expiresAt: request.expiresAt,
    };
  }

  /**
   * What a waiting system says about itself, kept on its request for the pairing page. Only the socket that started
   * the pairing may say it, and only while the request waits. The instance it names may differ from its hello's, so
   * whether approving replaces a paired instance's key (`replaces`) is worked out again for that name.
   */
  async info(info: PairingInfo, peer: Peer<SystemLinkSpec>): Promise<PairingRequest> {
    const waiting = this.#waiting.get(info.pairing);
    if (waiting?.peer !== peer) { throw refuse(403, 'NOT_YOUR_PAIRING', 'only the socket that started a pairing may describe it'); }
    const { replaces: _before, ...request } = await this.#open(info.pairing);
    const rekeys = await this.#rekeys({ system: request.name, instance: info.instance }, request.keyFingerprint);
    if (rekeys && request.method === 'code') { throw rekeyNeedsToken(request.name); }
    const updated = await this.#options.store.table('pairings').put({
      ...request, description: info.description, instance: info.instance, ...(info.configType === undefined ? {} : { configType: info.configType }),
      ...(info.configSecrets === undefined ? {} : { configSecrets: info.configSecrets }), ...(info.store === undefined ? {} : { store: info.store }),
      ...(rekeys ? { replaces: request.name } : {}),
    });
    this.#options.bus.publish('pairing', { pairing: updated });
    return updated;
  }

  async pending(): Promise<PairingRequest[]> {
    const now = this.#options.clock();
    const out: PairingRequest[] = [];
    for (const request of await allRows(this.#options.store.table('pairings'), { where: { status: 'pending' } })) {
      if (request.expiresAt > now) { out.push(request); continue; }
      this.#waiting.delete(request.id);
      this.#options.bus.publish('pairing', { pairing: await this.#options.store.table('pairings').update(request.id, { status: 'expired' }) });
    }
    return out;
  }

  async get(pairing: PairingId): Promise<PairingRequest> {
    const request = await this.#options.store.table('pairings').get(pairing);
    if (request === undefined) { throw refuse(404, 'NO_PAIRING', `no pairing ${pairing}`); }
    if (request.status === 'pending' && request.expiresAt <= this.#options.clock()) {
      this.#waiting.delete(pairing);
      return this.#options.store.table('pairings').update(pairing, { status: 'expired' });
    }
    return request;
  }

  async approve(pairing: PairingId, by: ActorId, choice: PairingChoice = {}): Promise<InstanceRecord> {
    const request = await this.#open(pairing);
    // a code never replaces a paired key, even on a request saved as replacing one
    if (request.method === 'code' && request.replaces !== undefined) { throw rekeyNeedsToken(request.name); }
    const record = await this.#pair(request, by, choice);
    if (choice.autoPair !== undefined) { await this.#options.autoPairs.grant(record, choice.autoPair, by); }
    const approved = await this.#options.store.table('pairings').update(pairing, { status: 'approved', instance: record.instance });
    this.#options.bus.publish('pairing', { pairing: approved });
    await this.#supersede(approved);
    const waiting = this.#waiting.get(pairing);
    this.#waiting.delete(pairing);
    if (waiting !== undefined) { this.#tellPaired(pairing, waiting.peer); }
    return record;
  }

  async reject(pairing: PairingId, by: ActorId): Promise<void> {
    await this.#open(pairing);
    const rejected = await this.#options.store.table('pairings').update(pairing, { status: 'rejected' });
    this.#waiting.delete(pairing);
    this.#options.bus.publish('pairing', { pairing: rejected });
    this.#options.log.info('pairing.rejected', { pairing, system: rejected.name, by });
  }

  async createToken(input: { name?: SystemName; expiresIn: number; autoPair?: AutoPairChoice; by: ActorId }): Promise<{ token: string; expiresAt: Timestamp }> {
    const token = randomToken();
    const expiresAt = this.#options.clock() + input.expiresIn;
    const row: PairingToken = {
      id: mintId('pairingToken'), tokenHash: sha256Hex(token), createdBy: input.by, expiresAt, ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.autoPair === undefined ? {} : { autoPair: input.autoPair }),
    };
    await this.#options.store.table('pairingTokens').insert(row);
    this.#options.log.info('pairing.token.created', { token: row.id, name: input.name, by: input.by, expiresAt, autoPair: input.autoPair !== undefined });
    return { token, expiresAt };
  }

  /**
   * Build 6: a one-time token for an approved install run (`grantPairing`). Refused unless `run` is a running run of
   * the asking instance, of a fn whose approval is the admins', approved with a preview whose subject equals the one
   * asked for, and hosted by the asking instance. An instance the hub has paired now is granted only when the approved
   * subject says it replaces it (`checkedInstall` wrote that on the card). The token pairs only the subject's name,
   * instance and manifest hash, and grants auto pair.
   */
  async grant(request: PairingGrantRequest, link: InstanceRef): Promise<PairingGrant> {
    const { store, clock, log } = this.#options;
    const refused = (why: string) => refuse(403, 'GRANT_REFUSED', why);
    const run = await store.table('runs').get(request.run);
    if (run?.status !== 'running' || run.system !== link.system || run.instance !== link.instance) { throw refused(`${request.run} is not a running run of ${instanceLabel(link)}`); }
    if ((await this.#options.fn(run.fn))?.decl.approval?.approver !== 'admins') { throw refused(`${run.fn} is not a fn the admins approve`); }
    const approval = (await store.table('approvals').find({ where: { run: run.id, status: 'approved' }, order: [['createdAt', 'desc']], limit: 1 })).items[0];
    const by = approval?.decisions.findLast((d) => d.approve)?.by;
    const subject = approval?.preview?.subject;
    if (approval === undefined || by === undefined || subject === undefined || !sameSubject(subject, request.subject)) { throw refused('what is asked for is not what was approved'); }
    if (subject.host.system !== link.system || subject.host.instance !== link.instance) { throw refused(`the approved install is hosted by ${instanceLabel(subject.host)}, not ${instanceLabel(link)}`); }
    const existing = await pairedInstance(subject, (ref) => this.#options.instances.get(ref));
    if (existing !== undefined && subject.replaces === undefined) { throw refused(`${instanceLabel(existing)} is paired already, and the approved card doesn't say it replaces it`); }
    const token = randomToken();
    const expiresAt = clock() + this.#options.grantTtl;
    const row: PairingToken = {
      id: mintId('pairingToken'), tokenHash: sha256Hex(token), createdBy: by, expiresAt, name: request.subject.system, autoPair: {},
      boundTo: { instance: request.subject.instance, manifestHash: request.subject.manifestHash, host: { system: link.system, instance: link.instance }, run: run.id },
    };
    await store.table('pairingTokens').insert(row);
    log.info('pairing.granted', { token: row.id, system: request.subject.system, instance: request.subject.instance, run: run.id, approval: approval.id, by });
    return { token, expiresAt };
  }

  /** An instance paired with a granted token: who hosts it, from which folder and bundle, and the approval it ran on. */
  async #hosted(record: InstanceRecord, bound: NonNullable<PairingToken['boundTo']>): Promise<void> {
    const installed = await this.#approvedInstall(bound.run);
    if (installed === undefined) { return; }
    const { checks, ...hosted } = installed;
    await this.#options.instances.sync(record, (current) => ({ ...current, host: { host: bound.host, ...hosted } }), record);
    if (checks !== undefined) { await this.#options.keepChecks(record.system, checks); }
  }

  async rehosted(ref: InstanceRef, manifestHash: string): Promise<void> {
    const { store, instances, log } = this.#options;
    const host = (await instances.get(ref))?.host;
    if (host === undefined) { return; }
    for (const run of await allRows(store.table('runs'), { where: { system: host.host.system, instance: host.host.instance, status: 'running' } })) {
      if ((await this.#options.fn(run.fn))?.decl.approval?.approver !== 'admins') { continue; }
      const installed = await this.#approvedInstall(run.id, (subject) => subject.system === ref.system && subject.instance === ref.instance
        && subject.manifestHash === manifestHash && subject.host.system === host.host.system && subject.host.instance === host.host.instance);
      if (installed === undefined) { continue; }
      const { checks, ...hosted } = installed;
      await instances.sync(ref, (current) => ({ ...current, host: { host: host.host, ...hosted } }));
      if (checks !== undefined) { await this.#options.keepChecks(ref.system, checks); }
      log.info('system.rehosted', { system: ref.system, instance: ref.instance, run: run.id, approval: installed.approval, bundleHash: installed.bundleHash });
      return;
    }
  }

  /** The folder, bundle and approval of an approved install run (its subject passing `matches`), if it is one. */
  async #approvedInstall(runId: RunId, matches: (subject: InstallSubject) => boolean = () => true): Promise<(Omit<HostedBy, 'host'> & { checks?: InstallChecks }) | undefined> {
    const { store } = this.#options;
    const approval = (await store.table('approvals').find({ where: { run: runId, status: 'approved' }, order: [['createdAt', 'desc']], limit: 1 })).items[0];
    const subject = approval?.preview?.subject;
    // the folder is the approved subject's own (`InstallSubject.source`), never read from the host fn's args
    const path = subject?.source;
    if (approval === undefined || subject === undefined || path === undefined || !matches(subject)) { return undefined; }
    const checks = approval.preview?.checks;
    return { path, bundleHash: subject.bundleHash, approval: approval.id, ...(checks === undefined ? {} : { checks }) };
  }

  async pairInstalled(ref: InstanceRef, publicKey: string, version: string, by: ActorId): Promise<InstanceRecord> {
    // an admin installing an instance chose its name, so a key it had before is replaced
    return this.#pair({ name: ref.system, instance: ref.instance, publicKey, keyFingerprint: fingerprint(publicKey), version, address: 'installed', replaces: ref.system }, by, {});
  }

  /**
   * An instance brought a good auto-pair secret and signed the challenge with the key from its hello: that key becomes
   * its key (the instance is made again if the hub forgot it), as the admin who granted the secret.
   */
  async autoPaired(ref: InstanceRef, hello: Hello, address: string, by: ActorId): Promise<InstanceRecord> {
    const keyFingerprint = fingerprint(hello.publicKey);
    return this.#pair({ name: ref.system, instance: ref.instance, publicKey: hello.publicKey, keyFingerprint, version: hello.version, address, replaces: ref.system }, by, {});
  }

  /** Whether pairing `keyFingerprint` as `ref` would replace the key of an instance paired there now. */
  async #rekeys(ref: InstanceRef, keyFingerprint: string): Promise<boolean> {
    const existing = await this.#options.instances.get(ref);
    return existing !== undefined && existing.status !== 'removed' && existing.keyFingerprint !== keyFingerprint;
  }

  /** A pending, unexpired request, or a refusal. */
  async #open(pairing: PairingId): Promise<PairingRequest> {
    const request = await this.#options.store.table('pairings').get(pairing);
    if (request?.status !== 'pending') { throw refuse(404, 'NO_PAIRING', `no pending pairing ${pairing}`); }
    if (request.expiresAt <= this.#options.clock()) {
      await this.#options.store.table('pairings').update(pairing, { status: 'expired' });
      throw refuse(410, 'PAIRING_EXPIRED', `pairing ${pairing} expired`);
    }
    return request;
  }

  /**
   * An instance is paired: its other requests still waiting (an earlier code it never used, say) can't be approved any
   * more, so they end as expired and are announced, and nobody is left asked to approve them.
   */
  async #supersede(paired: PairingRequest): Promise<void> {
    const { store, bus } = this.#options;
    const instance = paired.instance ?? MAIN_INSTANCE;
    for (const request of await allRows(store.table('pairings'), { where: { name: paired.name, status: 'pending' } })) {
      if (request.id === paired.id || (request.instance ?? MAIN_INSTANCE) !== instance) { continue; }
      this.#waiting.delete(request.id);
      bus.publish('pairing', { pairing: await store.table('pairings').update(request.id, { status: 'expired' }) });
    }
  }

  /**
   * Check and use up a one-time token. Re-keying a paired instance needs a token made for its system's name. A token
   * granted to an install run (`boundTo`) pairs only the instance and manifest hash that were approved.
   */
  async #redeem(token: string, hello: Hello, rekeys: boolean): Promise<PairingToken> {
    const name = hello.name;
    const tokens = this.#options.store.table('pairingTokens');
    const page = await tokens.find({ where: { tokenHash: sha256Hex(token) }, limit: 1 });
    const found = page.items[0];
    const now = this.#options.clock();
    if (found === undefined || found.usedAt !== undefined || found.expiresAt <= now || (found.name !== undefined && found.name !== name)) {
      throw refuse(401, 'BAD_PAIRING_TOKEN', 'the pairing token is unknown, used, expired or for another name');
    }
    if (found.boundTo !== undefined && (found.boundTo.instance !== hello.instance || found.boundTo.manifestHash !== hello.contractHash)) {
      throw refuse(403, 'NOT_WHAT_WAS_APPROVED', `this token pairs only ${name}/${found.boundTo.instance} with the contract that was approved`);
    }
    if (rekeys && found.name === undefined) {
      throw refuse(403, 'TOKEN_NOT_FOR_SYSTEM', `${name} is already paired: replacing its key needs a token made for ${name}`);
    }
    return tokens.update(found.id, { usedAt: now });
  }

  /**
   * Make or re-key an instance (and its system's row the first time). A re-keyed instance keeps its config and folders;
   * a system keeps its switches and actor. A config chosen at approval is checked against the system's config type
   * (the contract's when the hub has it, else what the waiting system said) and set as version 1, so the welcome
   * carries it.
   */
  async #pair(
    request: Pick<PairingRequest, 'name' | 'publicKey' | 'keyFingerprint' | 'version' | 'address'> & Partial<Pick<PairingRequest, 'id' | 'instance' | 'configType' | 'configSecrets' | 'replaces'>>,
    by: ActorId,
    choice: PairingChoice,
  ): Promise<InstanceRecord> {
    const { clock, log, instances } = this.#options;
    const ref: InstanceRef = { system: request.name, instance: choice.instance ?? request.instance ?? MAIN_INSTANCE };
    const now = clock();
    const existing = await instances.get(ref);
    // handing a paired instance this key needs the admin to have been shown it (`replaces`) for that very name
    const renamedOnto = choice.instance !== undefined && choice.instance !== (request.instance ?? MAIN_INSTANCE);
    const shown = request.replaces !== undefined && !renamedOnto;
    if (!shown && existing !== undefined && existing.status !== 'removed' && existing.keyFingerprint !== request.keyFingerprint) {
      throw refuse(409, 'INSTANCE_TAKEN', `${instanceLabel(ref)} is another machine's instance: pick a name of its own`);
    }
    const refused = choice.config === undefined ? undefined : secretRefsRefusal(choice.config);
    if (refused !== undefined) { throw refuse(422, 'BAD_CONFIG', `the config for ${instanceLabel(ref)} doesn't fit: ${refused}`); }
    const paths = await this.#options.configSecrets(ref.system) ?? request.configSecrets ?? [];
    const sealing = choice.config === undefined ? undefined : await this.#options.secrets.seal(ref, choice.config, existing?.config?.value, paths, by);
    if (sealing !== undefined) { await this.#checked(ref, sealing.plain, request.configType); }
    const config = sealing?.sealed;
    await this.#system(request.name, request.version, now);
    const keyed = { keyFingerprint: request.keyFingerprint, publicKey: request.publicKey, pairedAt: now, pairedBy: by, address: request.address };
    const fresh: InstanceRecord = { ...ref, description: '', status: 'disconnected', version: request.version, manifestHash: '', ...keyed };
    const configured = config === undefined ? {} : { config: { value: config, version: (existing?.config?.version ?? 0) + 1, setBy: by, setAt: now } };
    const saved = await instances.sync(ref, (current) => ({
      ...current, ...keyed, ...configured, status: current.status === 'removed' ? 'disconnected' : current.status,
    }), fresh);
    await sealing?.release();
    log.info('pairing.paired', { system: ref.system, instance: ref.instance, by, replaced: existing !== undefined, configured: config !== undefined });
    return saved;
  }

  /** A config value checked against the system's config type, or a refusal listing the problems. */
  async #checked(ref: InstanceRef, value: Json, waitingType: GinTypeDef | undefined): Promise<Json> {
    const type = await this.#options.configType(ref.system) ?? waitingType;
    const problems = type === undefined
      ? [`${ref.system} hasn't said what its config is yet, so none can be set as it pairs`]
      : await this.#options.check(ref.system, type, value);
    if (problems.length > 0) { throw refuse(422, 'BAD_CONFIG', `the config for ${instanceLabel(ref)} doesn't fit: ${problems.join('; ')}`); }
    return value;
  }

  /** The system's row, made (with its actor) the first time an instance of it is paired. */
  async #system(name: SystemName, version: string, now: number): Promise<SystemRecord> {
    const { store } = this.#options;
    const existing = await store.table('systems').get(name);
    if (existing !== undefined) { return existing; }
    const actor = (await store.table('actors').insert({
      id: mintId('actor'), kind: 'system', system: name, name, about: `The ${name} system.`, createdAt: now, disabled: false,
    })).id;
    return store.table('systems').put({ name, description: '', status: 'disconnected', enabled: { functions: true, renderers: true }, version, manifestHash: '', actor, stage: this.#options.firstStage() });
  }

  /** Tell a waiting socket its pairing went through, once the hello reply has gone out. */
  #tellPaired(pairing: PairingId, peer: Peer<SystemLinkSpec>): void {
    setTimeout(() => {
      if (!peer.open) { return; }
      peer.call('paired', { pairing }).catch((error: unknown) => {
        this.#options.log.warn('pairing.notify.failed', { pairing, error: messageOf(error) });
      });
    }, 0);
  }
}

/** Whether two install subjects bind the same thing: every field equal. */
export function sameSubject(a: InstallSubject, b: InstallSubject): boolean {
  return a.system === b.system && a.instance === b.instance && a.version === b.version && a.manifestHash === b.manifestHash
    && a.bundleHash === b.bundleHash && a.sourceHash === b.sourceHash && a.host.system === b.host.system && a.host.instance === b.host.instance
    && a.replaces?.version === b.replaces?.version && a.replaces?.manifestHash === b.replaces?.manifestHash;
}
