/**
 * The release tooling for updates: a snapshot of this code, the flags computed against the release before (a column
 * changing kind, a new data step, a link protocol dropped or a removed endpoint each say so), overrides only stricter,
 * the notes read from markdown, the channel index, and signatures that verify only for their bytes and key.
 */
import { describe, expect, it } from 'vitest';
import { ReleaseManifest } from '@fnloom/core';
import { computeFlags, Overrides, snapshot, type Snapshot } from './flags.ts';
import { nextIndex, readNotes } from './manifest.ts';
import { newKeyPair, signBytes, verifyBytes } from './sign.ts';

const current = snapshot('0.9.0');

/** The release before: this snapshot with changes. */
function before(change: (s: Snapshot) => Snapshot = (s) => s): Snapshot {
  return change(structuredClone({ ...current, version: '0.8.2' }));
}

describe('a snapshot', () => {
  it('holds the tables, data steps, epochs, web endpoints, link protocols and settings', () => {
    expect(current.schema.tables['runs']?.columns['host']).toBe('text');
    expect(current.steps.map((step) => step.id)).toContain('link.legacy-instances');
    expect(current.api.endpoints).toContain('invoke');
    expect(current.link.max).toBeGreaterThanOrEqual(current.link.min);
    expect(current.settings).toContain('FNLOOM_PUBSUB_POLL');
  });
});

describe('computed flags', () => {
  it('are rolling with a soft refresh when nothing breaks', () => {
    const { update, problems } = computeFlags(current, before(), Overrides.parse({}), { nodeRange: '>=22.21', fromAtLeast: '0.8.2' });
    expect(problems).toEqual([]);
    expect(update).toMatchObject({ rolling: true, rollingWhy: null, frontendRefresh: 'soft', fromAtLeast: '0.8.2', migrations: [] });
  });

  it('are not rolling when a column changes kind, a new data step rewrites rows, or old systems can\'t connect', () => {
    const changed = before((s) => {
      const runs = s.schema.tables['runs'];
      if (runs !== undefined) runs.columns['status'] = 'json';
      s.steps = s.steps.filter((step) => step.id !== 'link.legacy-instances');
      s.link = { min: 1, max: 0 };
      return s;
    });
    const { update } = computeFlags(current, changed, Overrides.parse({}), { nodeRange: '>=22.21' });
    expect(update.rolling).toBe(false);
    expect(update.rollingWhy).toMatch(/runs table's status changes from json to text/);
    expect(update.rollingWhy).toMatch(/Data step link.legacy-instances rewrites stored rows/);
    expect(update.rollingWhy).toMatch(/link protocol 0/);
    expect(update.migrations).toEqual([expect.objectContaining({ id: 'link.legacy-instances', kind: 'data' })]);
    // a data step the older hub reads both ways stays rolling
    const both = computeFlags(current, before((s) => ({ ...s, steps: s.steps.filter((step) => step.id !== 'link.legacy-instances') })), Overrides.parse({ readsBoth: { 'link.legacy-instances': 'The old hub reads both.' } }), { nodeRange: '>=22.21' });
    expect(both.update.rolling).toBe(true);
  });

  it('need a new API generation to remove a web endpoint, and a reload when the old one is no longer accepted', () => {
    const removed = computeFlags(current, before((s) => ({ ...s, api: { ...s.api, endpoints: [...s.api.endpoints, 'oldEndpoint'] } })), Overrides.parse({}), { nodeRange: '>=22.21' });
    expect(removed.problems).toEqual([expect.stringContaining('web endpoints removed without a new API_EPOCH (or an adapter): oldEndpoint')]);
    const old = computeFlags(current, before((s) => ({ ...s, api: { ...s.api, epoch: -1 } })), Overrides.parse({}), { nodeRange: '>=22.21' });
    expect(old.update.frontendRefresh).toBe('required');
  });

  it('take overrides only when stricter, and list removed settings and contract steps', () => {
    const looser = computeFlags(current, before((s) => ({ ...s, api: { ...s.api, epoch: -1 } })), Overrides.parse({ frontendRefresh: 'soft' }), { nodeRange: '>=22.21' });
    expect(looser.problems).toEqual([expect.stringContaining('looser than the computed required')]);
    const stricter = computeFlags(current, before(), Overrides.parse({ rolling: false, rollingWhy: 'The front door changes.', frontendRefresh: 'required' }), { nodeRange: '>=22.21' });
    expect(stricter.update).toMatchObject({ rolling: false, rollingWhy: 'The front door changes.', frontendRefresh: 'required' });
    expect(computeFlags(current, before(), Overrides.parse({ rolling: false }), { nodeRange: '>=22.21' }).problems).toEqual([expect.stringContaining('without rollingWhy')]);
    expect(computeFlags(current, before(), Overrides.parse({ fromAtLeast: '0.1.0' }), { nodeRange: '>=22.21', fromAtLeast: '0.8.2' }).problems).toEqual([expect.stringContaining('older than the oldest tested')]);
    const settings = computeFlags(current, before((s) => ({ ...s, settings: [...s.settings, 'FNLOOM_GONE', 'FNLOOM_OLD'] })), Overrides.parse({ settings: { renamed: { FNLOOM_OLD: 'FNLOOM_NEW' } } }), { nodeRange: '>=22.21' });
    expect(settings.update.settings).toEqual({ renamed: { FNLOOM_OLD: 'FNLOOM_NEW' }, removed: ['FNLOOM_GONE'] });
    const contract = computeFlags({ ...current, steps: [...current.steps, { id: 'notes.drop', kind: 'contract', since: '0.9.0' }] }, before(), Overrides.parse({}), { nodeRange: '>=22.21' });
    expect(contract.problems).toEqual([expect.stringContaining('notes.drop is a contract step but declares nothing it removes')]);
    expect(contract.update.destructive).toEqual([expect.objectContaining({ id: 'notes.drop', backupRequired: true })]);
    expect(computeFlags({ ...current, schema: { ...current.schema, epoch: 0 } }, before(), Overrides.parse({}), { nodeRange: '>=22.21' }).problems).toEqual([expect.stringContaining('HUB_SCHEMA.epoch went down')]);
    expect(computeFlags(current, before((s) => {
      const runs = s.schema.tables['runs'];
      if (runs !== undefined) runs.columns['retired'] = 'text';
      return s;
    }), Overrides.parse({}), { nodeRange: '>=22.21' }).notes).toEqual([expect.stringContaining('runs.retired left the schema')]);
  });

  it('for a first release with nothing before it, need no refresh', () => {
    expect(computeFlags(current, undefined).update).toMatchObject({ frontendRefresh: 'none', fromAtLeast: '0.9.0', rolling: true });
  });
});

describe('notes, the manifest and the channel index', () => {
  it('read notes from markdown, in customer words', () => {
    const notes = readNotes('0.9.0', '# Faster search\n\nSearch finds things faster.\nAnd more.\n\n## New\n- Share a folder.\n\n## Fixed\n* Voice input keeps going.\n');
    expect(notes).toEqual({ title: 'Faster search', summary: 'Search finds things faster. And more.', items: [{ kind: 'new', text: 'Share a folder.' }, { kind: 'fixed', text: 'Voice input keeps going.' }], url: 'https://fnloom.com/releases/0.9.0/' });
    expect(readNotes('0.9.0', undefined).title).toBe('fnloom 0.9.0');
  });

  it('add a release to the channel index, newest last, replacing one of the same version', () => {
    const { update } = computeFlags(current, before(), Overrides.parse({}), { nodeRange: '>=22.21', fromAtLeast: '0.8.2' });
    const manifest = ReleaseManifest.parse({ format: 1, product: 'fnloom', version: '0.9.0', channel: 'stable', date: '2026-12-20T00:00:00Z', keyId: 'k', notes: { title: 'Nine' }, update });
    const first = nextIndex(undefined, manifest, 'now');
    expect(first).toMatchObject({ latest: '0.9.0', versions: [{ version: '0.9.0', rolling: true, destructive: false, actions: 0, title: 'Nine' }] });
    const older = ReleaseManifest.parse({ ...manifest, version: '0.8.9', notes: { title: 'Eight' } });
    const second = nextIndex(first, older, 'later');
    expect(second.versions.map((v) => v.version)).toEqual(['0.8.9', '0.9.0']);
    expect(second.latest).toBe('0.9.0');
    expect(nextIndex(second, manifest, 'again').versions).toHaveLength(2);
  });
});

describe('signatures', () => {
  it('verify only for their bytes and key', () => {
    const pair = newKeyPair();
    const other = newKeyPair();
    const bytes = new TextEncoder().encode('{"version":"0.9.0"}');
    const signature = signBytes(bytes, pair.privateKey);
    expect(verifyBytes(bytes, signature, pair.publicKey)).toBe(true);
    expect(verifyBytes(new TextEncoder().encode('{"version":"0.9.1"}'), signature, pair.publicKey)).toBe(false);
    expect(verifyBytes(bytes, signature, other.publicKey)).toBe(false);
    expect(verifyBytes(bytes, 'not a signature', pair.publicKey)).toBe(false);
  });
});
