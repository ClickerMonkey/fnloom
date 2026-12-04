/**
 * The artifacts system's process: its settings, Mermaid's checker (warmed at start, since the
 * first check loads Mermaid), the uploads factory runs keep files through, and its renderers (the chat card and the
 * Artifacts page) built into its state folder, served to the hub. Artifacts live in the hub; nothing is kept here.
 */
import { join } from 'node:path';
import { loggedHost, placeFolders, rendererFolder, serve } from '@fnloom/sdk/server';
import { artifacts } from '../shared/index.ts';
import { artifactsEnv } from './env.ts';
import { createArtifactsImpl } from './impl.ts';
import { MermaidChecker } from './mermaid/check.ts';
import { RunUploads } from './outputs.ts';

const settings = artifactsEnv.parse();
placeFolders(settings.FNLOOM_SYSTEM_STATE, settings);
const { host, log } = loggedHost(artifacts.name);

const mermaid = new MermaidChecker(settings.ARTIFACTS_MERMAID_TIMEOUT);
// the first check loads Mermaid (seconds): do it now, not in someone's first write
void mermaid.check('flowchart LR\n  A --> B').then((warm) => { log.info('artifacts.mermaid.ready', { ok: warm.ok }); });
const uploads = new RunUploads(settings.FNLOOM_SYSTEM_STATE);

const clientFolder = await rendererFolder({ main: import.meta.url, outDir: join(settings.FNLOOM_SYSTEM_STATE, 'client') });

log.info('artifacts.serving', { hub: settings.FNLOOM_HUB });
const running = await serve(artifacts, createArtifactsImpl({ settings, mermaid, uploads }), {
  hub: settings.FNLOOM_HUB,
  state: settings.FNLOOM_SYSTEM_STATE,
  client: clientFolder,
  files: uploads.factory,
  ...(settings.FNLOOM_PAIRING_TOKEN === undefined ? {} : { pairingToken: settings.FNLOOM_PAIRING_TOKEN }),
}, host);
running.onStatus((status) => { log.info('artifacts.status', { status }); });
await running.ready();

const stop = () => {
  mermaid.close().finally(() => running.stop()).finally(() => { process.exit(0); }).catch(() => undefined);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
