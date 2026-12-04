import { describe, expect, it } from 'vitest';
import type { LogRecord } from '@ayepi/log';
import { parseHubSettings } from './env.ts';
import { makeLogger } from './log.ts';
import { VaultGuard } from '../vault/guard.ts';

describe('makeLogger', () => {
  it('keeps structured fields and masks secrets at any depth', () => {
    const base = parseHubSettings();
    const log = makeLogger({ ...base, logEnv: { ...base.logEnv, FNLOOM_LOG_FILES: false, FNLOOM_LOG_LEVEL: 'debug' } });
    const records: LogRecord[] = [];
    log.setTransports([{ name: 'memory', write: (record) => { records.push(record); } }]);
    log.info('auth.signed-in', { user: 'act_1', password: 'hunter22', nested: { apiKey: 'sk-1', refreshToken: 'r' } });
    const text = JSON.stringify(records);
    expect(text).toContain('auth.signed-in');
    expect(text).toContain('act_1');
    for (const secret of ['hunter22', 'sk-1', '"r"']) { expect(text).not.toContain(secret); }
  });
});

describe('makeLogger with the vault\'s guard', () => {
  it('masks a held value under any field name, inside any message', () => {
    const base = parseHubSettings();
    const guard = new VaultGuard();
    guard.register('k@hub', 'maps_api_key', 'mk-0123456789abcdef');
    const log = makeLogger({ ...base, logEnv: { ...base.logEnv, FNLOOM_LOG_FILES: false } }, undefined, guard);
    const records: LogRecord[] = [];
    log.setTransports([{ name: 'memory', write: (record) => { records.push(record); } }]);
    log.info('api.exchange', { harmless: 'sent mk-0123456789abcdef to the service', list: ['mk-0123456789abcdef'] });
    const text = JSON.stringify(records);
    expect(text).not.toContain('mk-0123456789abcdef');
    expect(text).toContain('⟦vault:maps_api_key⟧');
  });
});
