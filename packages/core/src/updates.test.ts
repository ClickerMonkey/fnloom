/**
 * The update shapes and their pure functions: version order and ranges, combining a path of manifests (the strictest
 * flag wins, renames chain, stepping stones), the link protocol both sides speak, and the web app's version handshake.
 */
import { describe, expect, it } from 'vitest';
import { agreedProtocol, LINK_PROTOCOLS } from './link.ts';
import {
  API_EPOCH, artifactFileName, combinePath, compareVersions, DataStepHeader, DRAIN_HARD, HandoverPlan, parseUiVersion, ReleaseManifest, satisfiesRange, SystemsFlags, uiVerdict, uiVersionHeader,
  type ReleaseManifest as Manifest,
} from './updates.ts';

/** A manifest for a version, with flags over a rolling, soft default. */
function manifest(version: string, update: Partial<Manifest['update']> = {}, notes = `What's new in ${version}`): Manifest {
  return ReleaseManifest.parse({
    format: 1, product: 'fnloom', version, channel: 'stable', date: '2026-12-20T17:00:00Z', keyId: 'fnloom-release-2026',
    notes: { title: notes },
    update: {
      fromAtLeast: '0.7.0', rolling: true, frontendRefresh: 'soft', apiEpoch: 7, apiAccepts: [6, 7],
      schema: { epoch: 15, readsFrom: 12, minReader: 14 },
      systems: { protocol: { min: 1, max: 2 } },
      runtime: { nodeRange: '>=22.21' },
      ...update,
    },
  });
}

describe('versions', () => {
  it('orders versions as semver does, a prerelease before its release', () => {
    const sorted = ['0.10.0', '0.9.0', '0.9.0-beta.2', '0.9.0-beta.10', '1.0.0', '0.9.1'].sort(compareVersions);
    expect(sorted).toEqual(['0.9.0-beta.2', '0.9.0-beta.10', '0.9.0', '0.9.1', '0.10.0', '1.0.0']);
    expect(compareVersions('v0.8.2', '0.8.2')).toBe(0);
    expect(() => compareVersions('one', '0.1.0')).toThrow(/not a version/);
  });

  it('reads ranges: comparators, carets, tildes, wildcards and alternatives', () => {
    expect(satisfiesRange('0.8.2', '>=0.8 <1')).toBe(true);
    expect(satisfiesRange('1.0.0', '>=0.8 <1')).toBe(false);
    expect(satisfiesRange('0.8.5', '^0.8.1')).toBe(true);
    expect(satisfiesRange('0.9.0', '^0.8.1')).toBe(false);
    expect(satisfiesRange('1.9.0', '^1.2.3')).toBe(true);
    expect(satisfiesRange('0.0.4', '^0.0.3')).toBe(false);
    expect(satisfiesRange('0.8.9', '~0.8.1')).toBe(true);
    expect(satisfiesRange('0.8.9', '0.8.x')).toBe(true);
    expect(satisfiesRange('0.9.0', '0.8.x')).toBe(false);
    expect(satisfiesRange('2.1.0', '1 || 2')).toBe(true);
    expect(satisfiesRange('0.7.0', '>= 0.8.0')).toBe(false);
    expect(satisfiesRange('0.7.0', '*')).toBe(true);
    expect(satisfiesRange('0.7.0', '0.7.0')).toBe(true);
    expect(satisfiesRange('0.7.0', '<=0.7.0')).toBe(true);
    expect(satisfiesRange('0.7.1', '>0.7.0')).toBe(true);
    expect(() => satisfiesRange('0.7.0', 'soon')).toThrow(/not a version range/);
  });
});

describe('combinePath', () => {
  it('combines the flags of every version on the path, the strictest winning', () => {
    const combined = combinePath({
      from: '0.8.2', to: '0.11.0',
      manifests: [
        manifest('0.11.0', { frontendRefresh: 'none', apiEpoch: 9, apiAccepts: [8, 9], schema: { epoch: 17, readsFrom: 14, minReader: 15 } }),
        manifest('0.9.0', { systems: { protocol: { min: 1, max: 2 }, sdk: '*', removedHubFns: ['hub/automation_list'], renamedHubFns: { 'hub/load_fns': 'hub/fns_load' }, removedCapabilities: [], restarts: ['fs'] } }),
        manifest('0.10.0', {
          rolling: false, rollingWhy: 'The front door changed.', schema: { epoch: 16, readsFrom: 13, minReader: 16 },
          destructive: [{ id: 'notes-table', what: 'The old Notes table is removed.', backupRequired: true }],
          systems: { protocol: { min: 2, max: 3 }, sdk: '*', removedHubFns: [], renamedHubFns: { 'hub/fns_load': 'hub/load' }, removedCapabilities: [], restarts: ['fs', 'code'] },
          frontDoor: { protocol: 2 }, desktopShell: { min: '0.10.0' },
        }),
        // outside the path: older than the running version
        manifest('0.8.0', { rolling: false }),
      ],
    });
    expect(combined.versions).toEqual(['0.9.0', '0.10.0', '0.11.0']);
    expect(combined.steppingStones).toEqual([]);
    expect(combined.rolling).toBe(false);
    expect(combined.rollingWhy).toEqual([{ version: '0.10.0', why: 'The front door changed.' }]);
    expect(combined.frontendRefresh).toBe('soft');
    expect(combined.apiAccepts).toEqual([8, 9]);
    expect(combined.schema).toEqual({ epoch: 17, readsFrom: 14, minReader: 16 });
    expect(combined.destructive.map((d) => d.id)).toEqual(['notes-table']);
    expect(combined.renamedHubFns).toEqual({ 'hub/load_fns': 'hub/load', 'hub/fns_load': 'hub/load' });
    expect(combined.removedHubFns).toEqual(['hub/automation_list']);
    expect(combined.restarts).toEqual(['fs', 'code']);
    expect(combined.frontDoorProtocol).toBe(2);
    expect(combined.desktopShellMin).toBe('0.10.0');
    expect(combined.notes.map((n) => n.version)).toEqual(['0.11.0', '0.10.0', '0.9.0']);
  });

  it('steps through a stepping stone when the running version is too old for the target', () => {
    const combined = combinePath({
      from: '0.6.0', to: '0.10.0',
      manifests: [manifest('0.8.0', { fromAtLeast: '0.6.0' }), manifest('0.9.0', { fromAtLeast: '0.7.0' }), manifest('0.10.0', { fromAtLeast: '0.8.0', systems: SystemsFlags.parse({ protocol: { min: 2, max: 2 } }) })],
    });
    expect(combined.steppingStones).toEqual(['0.8.0']);
    // 0.9.0 is skipped though the hop to 0.10.0 starts at 0.8.0, below nothing it needs; nothing to warn
    expect(combined.warnings).toEqual([]);
    const skipped = combinePath({ from: '0.8.2', to: '0.11.0', manifests: [manifest('0.10.0', { fromAtLeast: '0.9.0' }), manifest('0.11.0', { fromAtLeast: '0.8.0' })] });
    expect(skipped.warnings).toEqual(['0.10.0 needs 0.9.0 or later and is skipped: 0.11.0 migrates from 0.8.2 itself.']);
    expect(DataStepHeader.parse({ id: 'a.step', kind: 'expand', since: '0.9.0' }).rev).toBe(1);
    expect(combined.protocols).toEqual([{ min: 2, max: 2 }, { min: 1, max: 2 }]);
    expect(() => combinePath({ from: '0.5.0', to: '0.10.0', manifests: [manifest('0.10.0', { fromAtLeast: '0.8.0' })] })).toThrow(/no stepping stone/);
    expect(() => combinePath({ from: '0.8.0', to: '0.12.0', manifests: [manifest('0.10.0')] })).toThrow(/no manifest for 0.12.0/);
  });

  it('keeps the latest text of an action, drops superseded ones, and makes the hop custom when any updater is', () => {
    const combined = combinePath({
      from: '0.8.0', to: '0.10.0',
      manifests: [
        manifest('0.9.0', {
          actions: [
            { id: 'reconnect', when: 'after', who: 'admin', blocking: false, text: 'Old words.' },
            { id: 'old-step', when: 'before', who: 'admin', blocking: false, text: 'Do this.', supersededBy: 'new-step' },
          ],
          updater: { kind: 'custom', artifact: 'updater', controlProtocol: { min: 2 }, capabilities: ['read', 'db.read'], steps: [], why: 'A table moves.' },
        }),
        manifest('0.10.0', {
          actions: [{ id: 'reconnect', when: 'after', who: 'admin', blocking: false, text: 'New words.' }, { id: 'new-step', when: 'before', who: 'admin', blocking: true, text: 'Do that.' }],
          updater: { kind: 'default', artifact: 'updater', controlProtocol: { min: 1 }, capabilities: ['read'], steps: [{ id: 'export', at: 'beforeMigrate', module: 'release/hooks/0.10.0/export', capabilities: [] }], why: null },
          frontendRefresh: 'required',
        }),
      ],
    });
    expect(combined.actions.map((a) => [a.id, a.text])).toEqual([['reconnect', 'New words.'], ['new-step', 'Do that.']]);
    expect(combined.updater).toMatchObject({ kind: 'custom', controlProtocol: { min: 2 }, capabilities: ['read', 'db.read'], steps: [{ id: 'export' }] });
    expect(combined.frontendRefresh).toBe('required');
  });
});

describe('data step headers', () => {
  it('take a stable id and a kind', () => {
    expect(DataStepHeader.parse({ id: 'store.fn-names.abc', kind: 'data', since: '0.0.0' })).toMatchObject({ kind: 'data' });
    expect(DataStepHeader.safeParse({ id: 'Bad Id', kind: 'data', since: '0.0.0' }).success).toBe(false);
    expect(DataStepHeader.safeParse({ id: 'x', kind: 'remove', since: '0.0.0' }).success).toBe(false);
  });
});

describe('the link protocol both sides speak', () => {
  it('is the newest in both ranges, or none', () => {
    expect(agreedProtocol({ protocol: 1 })).toBe(1);
    expect(agreedProtocol({ protocol: 3, protocols: { min: 1, max: 3 } })).toBe(LINK_PROTOCOLS.max);
    expect(agreedProtocol({ protocol: 3, protocols: { min: 2, max: 3 } }, { min: 1, max: 2 })).toBe(2);
    expect(agreedProtocol({ protocol: 3 }, { min: 1, max: 2 })).toBeUndefined();
    expect(agreedProtocol({ protocol: 1, protocols: { min: 1, max: 1 } }, { min: 2, max: 3 })).toBeUndefined();
  });
});

describe('the version handshake', () => {
  const hub = { version: '0.9.0', build: 'b2', apiEpoch: 7, apiAccepts: [6, 7] };

  it('reads the header a window sends', () => {
    expect(parseUiVersion(uiVersionHeader({ version: '0.9.0', apiEpoch: API_EPOCH, build: 'b1' }))).toEqual({ version: '0.9.0', apiEpoch: API_EPOCH, build: 'b1' });
    expect(parseUiVersion(undefined)).toBeUndefined();
    expect(parseUiVersion('')).toBeUndefined();
    expect(parseUiVersion('0.9.0;x;b')).toBeUndefined();
  });

  it('says ok for the same version and generation, offers a reload for another accepted one, and needs one past the accepted range', () => {
    expect(uiVerdict({ version: '0.9.0', apiEpoch: 7, build: 'b2' }, hub)).toBe('ok');
    // a rebuild of the same version isn't an update
    expect(uiVerdict({ version: '0.9.0', apiEpoch: 7, build: 'b9' }, hub)).toBe('ok');
    expect(uiVerdict({ version: '0.8.2', apiEpoch: 6, build: 'b1' }, hub)).toBe('reload-offered');
    expect(uiVerdict({ version: '0.7.0', apiEpoch: 5, build: 'b0' }, hub)).toBe('reload-needed');
    // a development app is quiet; one past the accepted range still isn't let through
    expect(uiVerdict({ version: 'dev', apiEpoch: 7, build: 'dev' }, hub)).toBe('ok');
    expect(uiVerdict({ version: 'dev', apiEpoch: 5, build: 'dev' }, hub)).toBe('reload-needed');
    // an app from before the handshake (or a script) says nothing: unknown, let through as before
    expect(uiVerdict(undefined, hub)).toBe('unknown');
  });
});

describe('a handover plan', () => {
  it('drains for an hour by default, two at most', () => {
    const plan = HandoverPlan.parse({
      format: 1, update: 'upd_1', from: { version: '0.8.2', boot: 'hub_old', port: 43517 }, to: { version: '0.9.0', runtime: '/runtimes/0.9.0', manifestSha256: 'abc' },
      rolling: true, frontendRefresh: 'soft',
    });
    expect(plan.timeouts).toEqual({ start: 600_000, ready: 120_000, drainSoft: 3_600_000, drainHard: 7_200_000, probation: 300_000 });
  });
});

describe('a release installer', () => {
  it('may set its own drain time, within the two-hour limit, which the hop takes from its target', () => {
    const own = manifest('0.10.0', { updater: { kind: 'default', artifact: 'updater', controlProtocol: { min: 1 }, capabilities: [], steps: [], why: null, drainSoft: 900_000 } });
    expect(combinePath({ from: '0.9.0', to: '0.10.0', manifests: [manifest('0.9.5'), own] }).updater.drainSoft).toBe(900_000);
    expect(combinePath({ from: '0.9.0', to: '0.9.5', manifests: [manifest('0.9.5')] }).updater.drainSoft).toBeUndefined();
    expect(() => manifest('0.10.0', { updater: { kind: 'default', artifact: 'updater', controlProtocol: { min: 1 }, capabilities: [], steps: [], why: null, drainSoft: DRAIN_HARD + 1 } })).toThrow();
  });
});

describe('an artifact as a file', () => {
  it('is a plain file name, never a path', () => {
    expect(artifactFileName({ name: 'fnloom-runtime-0.9.0-win32-x64.tar.gz' })).toBe('fnloom-runtime-0.9.0-win32-x64.tar.gz');
    for (const name of ['../x', 'a/b', 'a\b', 'ghcr.io/fnloom/fnloom:0.9.0', '', '.hidden', 'a..b']) expect(() => artifactFileName({ name })).toThrow('plain file name');
  });
});
