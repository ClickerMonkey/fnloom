/**
 * What this hub is, for the version handshake with the web app (core's `uiVerdict`): its version, the web build it
 * serves (named in the build's `build.json`), the web API generation it speaks and the ones it still accepts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_ACCEPTS, API_EPOCH, WEB_BUILD_FILE, type HubUiInfo } from '@fnloom/core';
import { z } from 'zod';

const WebBuild = z.object({ build: z.string() });

/** The build id a web build folder names, or '' when it names none (an older build, or none built). */
export function webBuildOf(dist: string): string {
  try {
    return WebBuild.parse(JSON.parse(readFileSync(join(dist, WEB_BUILD_FILE), 'utf8'))).build;
  } catch {
    return '';
  }
}

/** This hub's side of the handshake. */
export function hubUiInfo(version: string, dist: string): HubUiInfo {
  return { version, build: webBuildOf(dist), apiEpoch: API_EPOCH, apiAccepts: API_ACCEPTS };
}
