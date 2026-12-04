/**
 * Code signing, on when its secrets are in the environment and off otherwise (an unsigned build works; it just warns
 * people when they install it, and doesn't update itself).
 *
 * Windows, either of:
 *   - a code-signing certificate file:    WIN_CSC_LINK (a .pfx path or base64), WIN_CSC_KEY_PASSWORD
 *                                          (CSC_LINK / CSC_KEY_PASSWORD work too)
 *   - Azure Trusted Signing (Artifact Signing): AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET for the app
 *                                          registration, and FNLOOM_AZURE_SIGN_ENDPOINT (e.g.
 *                                          https://eus.codesigning.azure.net), FNLOOM_AZURE_SIGN_ACCOUNT,
 *                                          FNLOOM_AZURE_SIGN_PROFILE, FNLOOM_WIN_PUBLISHER (the certificate's subject
 *                                          name, e.g. "ClickerMonkey LLC")
 * macOS (both, for a build people can open without warnings):
 *   - a Developer ID Application certificate: CSC_LINK (.p12 path or base64), CSC_KEY_PASSWORD
 *   - notarization: APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID
 *                   (or an App Store Connect API key: APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER)
 *   Without the certificate the app is signed ad hoc ("-"), which Apple Silicon needs to run it at all.
 * Linux: AppImage and deb packages aren't signed.
 */
'use strict';

const set = (env, name) => typeof env[name] === 'string' && env[name].trim() !== '';

/**
 * The signing settings for one platform: whether the build is signed, how, and the electron-builder settings that
 * make it so (merged into that platform's section of the config).
 */
function signingFor(platform, env) {
  if (platform === 'win32') {
    if (['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'FNLOOM_AZURE_SIGN_ENDPOINT', 'FNLOOM_AZURE_SIGN_ACCOUNT', 'FNLOOM_AZURE_SIGN_PROFILE', 'FNLOOM_WIN_PUBLISHER'].every((name) => set(env, name))) {
      return {
        signed: true,
        method: 'azure-trusted-signing',
        win: {
          azureSignOptions: {
            publisherName: env.FNLOOM_WIN_PUBLISHER,
            endpoint: env.FNLOOM_AZURE_SIGN_ENDPOINT,
            codeSigningAccountName: env.FNLOOM_AZURE_SIGN_ACCOUNT,
            certificateProfileName: env.FNLOOM_AZURE_SIGN_PROFILE,
          },
        },
        env: {},
      };
    }
    const link = env.WIN_CSC_LINK ?? env.CSC_LINK;
    const password = env.WIN_CSC_KEY_PASSWORD ?? env.CSC_KEY_PASSWORD;
    if (typeof link === 'string' && link.trim() !== '' && typeof password === 'string') {
      return { signed: true, method: 'certificate', win: {}, env: { WIN_CSC_LINK: link, WIN_CSC_KEY_PASSWORD: password } };
    }
    // never sign with whatever certificate happens to be installed on the build machine
    return { signed: false, method: 'none', win: {}, env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } };
  }
  if (platform === 'darwin') {
    const certificate = set(env, 'CSC_LINK') && typeof env.CSC_KEY_PASSWORD === 'string';
    const notarize = (set(env, 'APPLE_ID') && set(env, 'APPLE_APP_SPECIFIC_PASSWORD') && set(env, 'APPLE_TEAM_ID'))
      || (set(env, 'APPLE_API_KEY') && set(env, 'APPLE_API_KEY_ID') && set(env, 'APPLE_API_ISSUER'));
    if (certificate) {
      return { signed: true, method: notarize ? 'developer-id-notarized' : 'developer-id', mac: { notarize: Boolean(notarize) }, env: {} };
    }
    return { signed: false, method: 'ad-hoc', mac: { identity: '-', notarize: false }, env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } };
  }
  return { signed: false, method: 'none', env: {} };
}

module.exports = { signingFor };
