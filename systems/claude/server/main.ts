/**
 * The claude system's process, one per machine: Claude Code through the Agent SDK, served to the hub. Live sessions
 * are this process's; on a stop they are closed and stay resumable from Claude's store.
 */
import { loggedHost, placeFolders, serve, type RunningSystem } from '@fnloom/sdk/server';
import { claude } from '../shared/index.ts';
import { AgentSdkDriver } from './agent-sdk.ts';
import { claudeEnv, dialogKinds, sessionEnv } from './env.ts';
import { createClaudeImpl } from './impl.ts';

const settings = claudeEnv.parse();
placeFolders(settings.FNLOOM_SYSTEM_STATE, settings);
const { host, log } = loggedHost(claude.name);

// imported skills are declared once the system is serving
let resolveRunning: (system: RunningSystem<typeof claude.name>) => void = () => undefined;
const serving = new Promise<RunningSystem<typeof claude.name>>((resolve) => { resolveRunning = resolve; });
const server = createClaudeImpl({
  settings,
  driver: new AgentSdkDriver({ executable: settings.CLAUDE_EXECUTABLE, dialogKinds: dialogKinds(settings), textMax: settings.CLAUDE_TRANSCRIPT_TEXT_MAX, env: sessionEnv(process.env, settings) }),
  runtime: () => serving,
});

log.info('claude.serving', { hub: settings.FNLOOM_HUB, instance: settings.FNLOOM_INSTANCE });
const running = await serve(claude, server.impl, {
  hub: settings.FNLOOM_HUB,
  state: settings.FNLOOM_SYSTEM_STATE,
  ...(settings.FNLOOM_PAIRING_TOKEN === undefined ? {} : { pairingToken: settings.FNLOOM_PAIRING_TOKEN }),
}, host);
resolveRunning(running);
running.onStatus((status) => { log.info('claude.status', { status }); });
await running.ready();

const stop = () => {
  server.close().then(() => running.stop()).finally(() => { process.exit(0); }).catch(() => undefined);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
