/**
 * The web app's extension points: the registration API a bundle's `register(api)` gets, the named slots, the
 * capability checks, and the loading the app does at start. See `docs/extending.md`.
 */
export { ExtensionCallError, extensionCaller, type CallOptions } from './call.ts';
export type {
  AdminNavItem, ContextTabProps, Contribution, ExtensionAdminPage, ExtensionContextTab, ExtensionPage, ExtensionPeopleTab, ExtensionSettingsSection, PageKind, PageSource, RegisterExtension, SidebarItem,
  SlotEntry, SlotName, SlotProps, WebExtensionApi,
} from './api.ts';
export { SLOT_NAMES } from './api.ts';
export { CapabilitySet, capabilitiesOf, PERSONAL_CAPABILITIES, PERSONAL_SEATS, personalCapabilities, type CapabilityView, type UseCapabilities } from './capabilities.ts';
export { EXTENSIONS_PATH, ExtensionsHost, type ExtensionsHostDeps, type LoadOutcome } from './host.ts';
export { EXTENSIONS, useCapabilities, useExtensions } from './inject.ts';
export { extensionRouteName, Extensions, type ExtensionFailure, type Registered } from './registry.ts';
export { ExtensionListing, ExtensionNotice, ExtensionsResponse, readExtensions, type ExtensionsListed } from './schema.ts';
export { default as ExtensionSlot } from './ExtensionSlot.vue';
export type { AdminGroupId } from '../admin/logic/nav.ts';
