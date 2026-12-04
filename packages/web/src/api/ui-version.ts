/**
 * What this web build is, for the version handshake with the hub (core's `uiVerdict`): every API call says it in the
 * `x-fnloom-ui` header, and the socket in its `ui` parameter, so a hub this window is too old for answers "reload"
 * instead of half-working. The build defines the version and build id (`vite.config.ts`); in tests and dev they read
 * `dev`.
 */
import { API_EPOCH, uiVersionHeader, type UiVersion } from '@fnloom/core';

declare const __FNLOOM_VERSION__: string;
declare const __FNLOOM_BUILD__: string;

/** This web build. */
export const UI_VERSION: UiVersion = {
  version: typeof __FNLOOM_VERSION__ === 'string' ? __FNLOOM_VERSION__ : 'dev',
  apiEpoch: API_EPOCH,
  build: typeof __FNLOOM_BUILD__ === 'string' ? __FNLOOM_BUILD__ : 'dev',
};

/** The header's value. */
export const UI_HEADER_VALUE = uiVersionHeader(UI_VERSION);
