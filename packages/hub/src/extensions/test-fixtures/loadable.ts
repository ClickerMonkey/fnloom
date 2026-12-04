/** A test extension the loader imports by path: the smallest valid one. */
import type { HubExtension } from '../index.ts';

const extension: HubExtension = { name: 'loadable-test', version: '1.0.0' };

export default extension;
