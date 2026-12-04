import { describe, expect, it } from 'vitest';
import { EnvError } from '@ayepi/env';
import { HUB_ENV, HUB_SETTINGS, hubEnv, parseHubSettings } from './env.ts';

describe('hub settings', () => {
  it('parses every slice, with defaults from the schemas', () => {
    const settings = parseHubSettings();
    expect(Object.keys(settings).sort()).toEqual(Object.keys(HUB_ENV).sort());
    expect(settings.queueEnv.FNLOOM_TOOL_TIMEOUT).toBeGreaterThan(0);
    expect(settings.modelEnv.FNLOOM_EMBED_BATCH).toBeGreaterThan(0);
  });

  it('derives the public URL from the port unless it is given', () => {
    hubEnv.set('FNLOOM_PORT', 4321);
    expect(hubEnv.get('FNLOOM_URL')).toBe('http://localhost:4321');
  });

  it('derives the data paths from the data folder', () => {
    hubEnv.set('FNLOOM_DATA', 'test-data');
    expect(hubEnv.get('FNLOOM_DB_FILE')).toBe('test-data/hub.sqlite');
  });

  it('reports every bad value of every slice at once', () => {
    HUB_SETTINGS.set({ FNLOOM_LOG_LEVEL: 'loud', FNLOOM_EMBED_BATCH: '0', FNLOOM_TURN_ERRORS: '-1' });
    try {
      const error: unknown = (() => { try { parseHubSettings(); return undefined; } catch (thrown) { return thrown; } })();
      expect(error).toBeInstanceOf(EnvError);
      const keys = error instanceof EnvError ? error.issues.map((issue) => issue.path.join('.')).sort() : [];
      expect(keys).toEqual(['FNLOOM_EMBED_BATCH', 'FNLOOM_LOG_LEVEL', 'FNLOOM_TURN_ERRORS']);
    } finally {
      HUB_SETTINGS.set({ FNLOOM_LOG_LEVEL: 'info', FNLOOM_EMBED_BATCH: '32', FNLOOM_TURN_ERRORS: '3' });
    }
    expect(parseHubSettings().logEnv.FNLOOM_LOG_LEVEL).toBe('info');
  });

  it('describes every tunable of every slice, each once', () => {
    const keys = HUB_SETTINGS.describe().map((field) => field.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(Object.values(HUB_ENV).reduce((sum, slice) => sum + slice.describe().length, 0));
  });
});
