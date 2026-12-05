/** Callers for Settings › License (admins). */
import type { Hub } from './client.ts';

/** Make the license callers. */
export function licenseApi(hub: Hub) {
  return {
    hubLicense: hub.caller('hubLicense'),
    enterHubLicense: hub.caller('enterHubLicense'),
    removeHubLicense: hub.caller('removeHubLicense'),
    checkHubLicense: hub.caller('checkHubLicense'),
    hubLicenseReleases: hub.caller('hubLicenseReleases'),
    installHubExtension: hub.caller('installHubExtension'),
    restartHub: hub.caller('restartHub'),
  };
}

/** The license callers. */
export type LicenseApi = ReturnType<typeof licenseApi>;
