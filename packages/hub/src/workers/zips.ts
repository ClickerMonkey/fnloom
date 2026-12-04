/**
 * Packing and unpacking system zips (`link/package/zip.ts`) as worker tasks (`hub/zip`, `hub/unzip`), so deflating a
 * large package or export never holds the hub. A damaged zip is refused with the same `ZipError` as before.
 */
import type { ZipWork } from '../link/packages.ts';
import { ZipError, type ZipEntry } from '../link/package/zip.ts';
import { TaskFailed, type HubTasks } from './hub-tasks.ts';
import { UnzipOutput } from './tasks.ts';

/** Zips through the hub's worker tasks. */
export function taskZips(tasks: () => Pick<HubTasks, 'run'>): ZipWork {
  return {
    zip: async (entries) => {
      const done = await tasks().run('hub/zip', { paths: entries.map((entry) => entry.path) }, { priority: 'interactive', bytes: entries.map((entry) => entry.bytes) });
      const [zipped] = done.blobs;
      if (zipped === undefined) throw new Error('hub/zip gave no zip');
      return zipped.bytes;
    },
    unzip: async (stored, maxBytes) => {
      try {
        const done = await tasks().run('hub/unzip', { maxBytes }, { priority: 'interactive', bytes: [stored.bytes], ...(stored.hash === undefined ? {} : { hashes: [stored.hash] }) });
        const { paths } = UnzipOutput.parse(done.output);
        return paths.map((path, i): ZipEntry => ({ path, bytes: done.blobs[i]?.bytes ?? new Uint8Array() }));
      } catch (error) {
        if (error instanceof TaskFailed && error.kind === 'ZipError') throw new ZipError(error.message);
        throw error;
      }
    },
  };
}
