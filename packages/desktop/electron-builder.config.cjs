/**
 * electron-builder's settings for the desktop app. `scripts/dist.mjs` builds with it, adding the version (the root
 * package.json's), the signing settings (`scripts/signing.cjs`) and where updates come from.
 *
 *   Windows  NSIS installer (x64), installed for the person only (no administrator needed)
 *   macOS    dmg and zip (the zip is what updates download), one of each for Apple silicon (arm64) and for Intel (x64):
 *            fnloom-<version>-mac-arm64.dmg and fnloom-<version>-mac-x64.dmg. Not one universal app: the hub's runtime
 *            has native packages that exist for one architecture only, which a universal app can't merge.
 *   Linux    AppImage and deb (x64)
 *
 * The hub's Node.js and the fnloom package ride along as `resources/runtime/` (`scripts/prepare-runtime.mjs`).
 */
'use strict';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.fnloom.desktop',
  productName: 'fnloom',
  executableName: 'fnloom',
  copyright: 'Copyright © fnloom contributors',
  directories: { output: 'release', buildResources: 'build' },
  files: ['dist/**/*', '!dist/**/*.map', 'package.json'],
  extraResources: [{ from: 'build/runtime/${platform}-${arch}', to: 'runtime', filter: ['**/*'] }],
  asar: true,
  protocols: [{ name: 'fnloom', schemes: ['fnloom'] }],
  // the zip/blockmap files updates download, and latest*.yml; where they're published is set by dist.mjs
  generateUpdatesFilesForAllChannels: false,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.png',
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    artifactName: 'fnloom-Setup-${version}.${ext}',
    shortcutName: 'fnloom',
    deleteAppDataOnUninstall: false,
  },
  mac: {
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }],
    artifactName: 'fnloom-${version}-mac-${arch}.${ext}',
    icon: 'build/icon.png',
    category: 'public.app-category.productivity',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
  },
  dmg: {
    artifactName: 'fnloom-${version}-mac-${arch}.${ext}',
  },
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }],
    icon: 'build/icon.png',
    category: 'Development',
    synopsis: 'Your own AI workspace',
    maintainer: 'fnloom <hello@fnloom.com>',
    artifactName: 'fnloom-${version}-linux-${arch}.${ext}',
  },
  appImage: { artifactName: 'fnloom-${version}-linux-${arch}.${ext}' },
};
