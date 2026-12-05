/**
 * Settings › License over the web API (admins; the owner on a personal hub): the license entered on this hub, checking
 * it again, what its issuer offers for it, installing that, and starting the hub again so it loads.
 */
import { plugin } from '@ayepi/plugin';
import { hubLicenseSlice, type HubLicenseView } from '@fnloom/core';
import type { FullHandlers } from '../api/web/access.ts';
import type { systemsPlugin } from '../api/web/systems.ts';
import type { UpdateService } from '../updates/service.ts';
import type { HubLicense } from './hub-license.ts';

/** What the plugin works with. */
export interface HubLicenseParts {
  readonly license: HubLicense;
  /** Check the licenses again (`force`: the list of licenses taken back too) and follow what changed. */
  readonly recheck: (force?: boolean) => Promise<void>;
  /** The update service, whose launcher starts the hub again. */
  readonly updates: UpdateService;
}

/** The license plugin. Requires the systems plugin, which binds `adminOnly`. */
export function hubLicensePlugin(parts: () => HubLicenseParts, systems: ReturnType<typeof systemsPlugin>) {
  const view = (): Promise<HubLicenseView> => parts().license.view();
  return plugin({ name: 'web.hubLicense', spec: hubLicenseSlice, requires: [systems] })
    .handlers((): FullHandlers<typeof hubLicenseSlice> => ({
      hubLicense: () => view(),
      enterHubLicense: async ({ data, user }) => {
        await parts().license.enter(data.license, user.id);
        // an extension that is loaded follows the new license at once
        await parts().recheck(true);
        return view();
      },
      removeHubLicense: async ({ user }) => {
        parts().license.remove(user.id);
        await parts().recheck();
        return view();
      },
      checkHubLicense: async () => { await parts().recheck(true); return view(); },
      hubLicenseReleases: () => parts().license.releases(),
      installHubExtension: async ({ data, user }) => {
        const installed = await parts().license.install(data.version, user.id);
        if (parts().updates.canRestart()) parts().updates.restart(`installed ${installed.name} ${installed.version}`);
        return view();
      },
      restartHub: async () => {
        parts().updates.restart('asked in Settings › License');
        return view();
      },
    }));
}
