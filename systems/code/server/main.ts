/**
 * The code system's process: its contract served to the hub. Code fns live in the hub, so nothing is restored here,
 * and it has no client bundle.
 */
import { loggedHost, placeFolders, serve } from '@fnloom/sdk/server';
import { code } from '../shared/index.ts';
import { codeEnv } from './env.ts';
import { createCodeImpl } from './impl.ts';

const settings = codeEnv.parse();
placeFolders(settings.FNLOOM_SYSTEM_STATE, settings);
const { host, log } = loggedHost(code.name);

log.info('code.serving', { hub: settings.FNLOOM_HUB });
const running = await serve(code, createCodeImpl({ settings }), {
  hub: settings.FNLOOM_HUB,
  state: settings.FNLOOM_SYSTEM_STATE,
  ...(settings.FNLOOM_PAIRING_TOKEN === undefined ? {} : { pairingToken: settings.FNLOOM_PAIRING_TOKEN }),
}, host);
running.onStatus((status) => { log.info('code.status', { status }); });
await running.ready();

const stop = () => {
  running.stop().finally(() => { process.exit(0); }).catch(() => undefined);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
