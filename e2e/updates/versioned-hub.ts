/**
 * A hub that says it is another version (`FNLOOM_TEST_HUB_VERSION`), for the update test's runtime bundles: the same
 * code as this checkout, so the test proves the update's mechanics (finding, checking, staging, the brief stop, the
 * data left intact), not a real older release. `FNLOOM_TEST_HUB_FAIL=1` makes it stop at once, as a broken release would.
 */
import { HUB_INFO } from '../../packages/hub/src/boot/info.ts';

if (process.env['FNLOOM_TEST_HUB_FAIL'] === '1') {
  console.error('versioned-hub: failing on purpose');
  process.exit(1);
}
const version = process.env['FNLOOM_TEST_HUB_VERSION'];
// HUB_INFO is a plain object; a test hub says it is another version before anything reads it
if (version !== undefined && version !== '') Reflect.set(HUB_INFO, 'version', version);
await import('../../packages/hub/src/main.ts');
