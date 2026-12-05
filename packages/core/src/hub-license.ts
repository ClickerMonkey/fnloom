/**
 * Settings › License: the license an admin enters on this hub (pasted, or read from its file), what it says, whether
 * its issuer took it back, and the extension packages installed for it. The hub keeps the license and the packages in
 * its data folder (`<FNLOOM_DATA>/extensions`); an extension's own setting, when set, wins over the license entered
 * here. Nothing here names an extension: a license is a string, a package a `.tgz` its issuer lists for that license.
 */
import { z } from 'zod';
import { ExtensionRelease } from './license.ts';

/** How the license entered here checks out. */
export const LicenseCheckState = z.enum([
  /** Signed by an issuer this hub trusts, issued, not expired. */
  'good',
  /** Signed, but past its `expires`. */
  'expired',
  /** Not signed by any issuer this hub trusts (or forged). */
  'refused',
  /** Its issuer took it back (refunded or revoked). */
  'revoked',
]);
export type LicenseCheckState = z.infer<typeof LicenseCheckState>;

/** The license entered here, as the hub reads it. */
export const EnteredLicenseView = z.object({
  customer: z.string(),
  seats: z.number().int(),
  issued: z.string(),
  expires: z.string(),
  /** True when it never ends (the issuer's "bought once"). */
  forever: z.boolean(),
  edition: z.string().optional(),
  people: z.number().int().optional(),
  updatesUntil: z.string().optional(),
  licenseId: z.string().optional(),
  state: LicenseCheckState,
  /** Why it isn't good, in words. */
  problem: z.string().optional(),
  /** Its updates: still on, ending within 30 days, or ended. */
  updates: z.enum(['on', 'ending', 'ended']).optional(),
  /** The license text itself, for an admin to copy or renew with. */
  text: z.string(),
});
export type EnteredLicenseView = z.infer<typeof EnteredLicenseView>;

/** An extension package installed from this place. */
export const InstalledExtensionView = z.object({
  name: z.string(),
  version: z.string(),
  released: z.string().optional(),
  fnloom: z.string().optional(),
  installedAt: z.number(),
  /** Loaded by the hub running now. */
  running: z.boolean(),
  /** Why the hub running now didn't load it (another fnloom version), in words. */
  skipped: z.string().optional(),
});
export type InstalledExtensionView = z.infer<typeof InstalledExtensionView>;

/** Settings › License. */
export const HubLicenseView = z.object({
  license: EnteredLicenseView.optional(),
  /**
   * An extension's own setting holds a license, which wins over the one entered here (it is changed where the hub's
   * settings are, not here). Its name, when the extension says it.
   */
  fromSettings: z.boolean(),
  /** The extensions the hub running now loaded. */
  running: z.array(z.object({ name: z.string(), version: z.string() })),
  installed: z.array(InstalledExtensionView),
  /** An install or removal is waiting for the hub to start again. */
  restartNeeded: z.boolean(),
  /** This hub can stop and start itself (`fnloom start`, the desktop app); otherwise someone starts it again. */
  canRestart: z.boolean(),
  /** The last check of the issuer's list of licenses taken back. */
  revocations: z.object({ at: z.number(), ok: z.boolean(), problem: z.string().optional() }).optional(),
  /** Whether the hub checks that list at all (`FNLOOM_LICENSE_REVOCATIONS`). */
  revocationsOn: z.boolean(),
  /** This hub's fnloom version. */
  version: z.string(),
});
export type HubLicenseView = z.infer<typeof HubLicenseView>;

/** What the license's issuer offers this hub: its releases, which this hub can run, and the one it would install. */
export const LicenseReleasesView = z.object({
  releases: z.array(ExtensionRelease.extend({ compatible: z.boolean(), trusted: z.boolean() })),
  /** The newest release the license covers that runs on this fnloom, signed by a trusted issuer. */
  pick: z.string().optional(),
  /** Why there is none to install, in words. */
  problem: z.string().optional(),
});
export type LicenseReleasesView = z.infer<typeof LicenseReleasesView>;
