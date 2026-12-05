/**
 * Settings › License: entering a license (pasted, or from its file), what it says and how it checks out, a license the
 * issuer took back, finding and installing what it comes with, and following the hub as it starts again.
 */
import type { EnteredLicenseView, HubLicenseView, LicenseReleasesView } from '@fnloom/core';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { STORES } from '../state/stores.ts';
import { fakeStores, LICENSE_VIEW } from '../test/fakes.ts';
import LicenseSection from './LicenseSection.vue';

const TOKEN = 'fl1.eyJjdXN0b21lciI6IlNtYWxsIFRlYW0ifQ.c2ln';
const ENTERED_LICENSE: EnteredLicenseView = {
  customer: 'Small Team', seats: 10, issued: '2026-12-04T00:00:00Z', expires: '9999-12-31T23:59:59Z', forever: true, edition: 'pro', people: 10,
  updatesUntil: '2027-12-04T00:00:00Z', licenseId: 'lic_1', state: 'good', updates: 'on', text: TOKEN,
};
const ENTERED: HubLicenseView = { ...LICENSE_VIEW, license: ENTERED_LICENSE };

type Caller<T> = { calls: unknown[][]; call: (...args: unknown[]) => Promise<T> };

async function open(view: HubLicenseView, releases?: LicenseReleasesView) {
  const fakes = fakeStores();
  const seen = new Map<string, unknown[][]>();
  const answer = <T>(name: keyof typeof fakes.api.license, value: T): void => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- one answer for callers of different bodies
    const caller = fakes.api.license[name] as unknown as Caller<T>;
    caller.call = (...args) => { caller.calls.push(args); return Promise.resolve(value); };
    seen.set(name, caller.calls);
  };
  for (const name of ['hubLicense', 'enterHubLicense', 'removeHubLicense', 'checkHubLicense', 'installHubExtension', 'restartHub'] as const) answer(name, view);
  if (releases !== undefined) answer('hubLicenseReleases', releases);
  const wrapper = mount(LicenseSection, { attachTo: document.body, global: { provide: { [STORES]: fakes.stores } } });
  await flushPromises();
  const calls = (name: keyof typeof fakes.api.license): unknown[][] => seen.get(name) ?? [];
  return { ...fakes, wrapper, calls };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('Settings › License', () => {
  it('asks for a license when there is none, and enters one pasted', async () => {
    const { wrapper, calls } = await open(LICENSE_VIEW);
    expect(wrapper.get('[data-testid="license-card"]').text()).toContain('No license is entered on this hub');
    expect(wrapper.find('[data-testid="license-install"]').exists()).toBe(false);
    await wrapper.get('[data-testid="license-input"] textarea').setValue(`  ${TOKEN}  `);
    await wrapper.get('[data-testid="license-enter"]').trigger('click');
    await flushPromises();
    expect(calls('enterHubLicense')).toEqual([[{ license: `  ${TOKEN}  ` }]]);
  });

  it('shows who it is for, its edition, people and end of updates, and that a setting wins', async () => {
    const { wrapper } = await open({ ...ENTERED, fromSettings: true });
    const facts = wrapper.get('[data-testid="license-facts"]').text().replace(/\s+/g, ' ');
    expect(wrapper.get('[data-testid="license-state"]').text()).toBe('Good');
    expect(facts).toMatch(/Edition\s*Pro/);
    expect(facts).toMatch(/People\s*Up to 10/);
    expect(facts).toMatch(/Updates until\s*December 4, 2027/);
    expect(facts).toMatch(/Ends\s*Never/);
    expect(wrapper.text()).toContain('A license is set in this hub\'s settings');
  });

  it('says plainly when the issuer took the license back', async () => {
    const { wrapper } = await open({ ...ENTERED, license: { ...ENTERED_LICENSE, state: 'revoked', problem: 'This license’s issuer took it back (refunded or revoked), so what it turned on is off.' }, revocations: { at: Date.now(), ok: true } });
    expect(wrapper.get('[data-testid="license-state"]').text()).toBe('Taken back');
    expect(wrapper.get('[data-testid="license-problem"]').text()).toContain('took it back');
    expect(wrapper.get('[data-testid="license-revocations"]').text()).toContain('Checked with its issuer');
  });

  it('finds what the license comes with and installs it, then follows the hub starting again', async () => {
    const releases: LicenseReleasesView = {
      pick: '0.1.0', releases: [{ version: '0.1.0', released: '2026-12-04', file: 'p-0.1.0.tgz', covered: true, compatible: true, trusted: true }],
    };
    const { wrapper, calls } = await open({ ...ENTERED, restartNeeded: false }, releases);
    await wrapper.get('[data-testid="license-find"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="license-install"]').text()).toContain('Version 0.1.0 is the newest this license covers');
    await wrapper.get('[data-testid="license-install-button"]').trigger('click');
    await flushPromises();
    expect(calls('installHubExtension')).toEqual([[{ version: '0.1.0' }]]);
    expect(wrapper.text()).toContain('The hub is starting again');
  });

  it('says why there is nothing to install', async () => {
    const { wrapper } = await open(ENTERED, { releases: [], problem: 'None of the releases this license covers runs on fnloom 1.0.0.' });
    await wrapper.get('[data-testid="license-find"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="license-releases-problem"]').text()).toContain('runs on fnloom 1.0.0');
  });
});
