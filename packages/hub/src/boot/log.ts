/**
 * The hub's logger (`@ayepi/log`): structured records whose message is a stable dotted key, secrets masked at any
 * depth, written to the console and (unless turned off) to daily files in the log folder. `console.*` anywhere in
 * the process goes through it once `interceptConsole()` is called, so library output is structured too.
 */
import { join } from 'node:path';
import { consoleTransport, createLogger, type LogRecord, type Logger, type Transport } from '@ayepi/log';
import type { VaultGuard } from '../vault/guard.ts';
import { fileTransport } from '@ayepi/log/file';
import type { HubSettings } from './env.ts';

/** Field names whose values never reach a log. */
export const SENSITIVE_KEYS: readonly (string | RegExp)[] = [
  'password', 'authorization', 'cookie', 'refresh', 'access', 'apiKey', 'credentials', 'privateKey', /token$/i, /secret/i, /^key$/i,
];

/**
 * Make the hub logger from its settings. With the vault's guard, every record is masked first: a secret value the vault
 * holds becomes its placeholder in any field, at any depth, inside any message (the field names above are only the
 * sanitizer's own extra rule).
 */
export function makeLogger(settings: Pick<HubSettings, 'logEnv' | 'hubEnv'>, now?: () => number, guard?: Pick<VaultGuard, 'maskValue'>, more: readonly Transport[] = []): Logger {
  const { logEnv, hubEnv } = settings;
  // Made before `interceptConsole()`: the transport binds the console's methods now, so lines never loop back.
  const transports: Transport[] = [consoleTransport()];
  if (logEnv.FNLOOM_LOG_FILES) {
    transports.push(fileTransport({ path: join(hubEnv.FNLOOM_LOG_DIR, 'hub.log'), strategy: 'date', maxFiles: logEnv.FNLOOM_LOG_KEEP, structured: true }));
  }
  // extensions' transports (`HubExtension.telemetry.logTransports`): every record, masked the same way
  transports.push(...more);
  return createLogger({
    level: logEnv.FNLOOM_LOG_LEVEL,
    structured: logEnv.FNLOOM_LOG_JSON,
    transports,
    sanitize: { sensitiveKeys: SENSITIVE_KEYS, maxStringLength: 4_000, maxArrayLength: 50 },
    ...(guard === undefined ? {} : { filter: (record: LogRecord) => guard.maskValue(record, 'log').value }),
    ...(now === undefined ? {} : { now }),
  });
}
