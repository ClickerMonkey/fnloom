/**
 * The admin's workers switch is a hub option in the shared store: a hub reads it again every few seconds, so a switch
 * made on another hub on the same data (an update's second hub, a second local copy) reaches this one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followSetting, WORKERS_OPTION_EVERY } from './create.ts';

afterEach(() => { vi.useRealTimers(); });

describe('the workers switch', () => {
  it('is read again every few seconds, keeping the value before when a read fails, until stopped', async () => {
    vi.useFakeTimers();
    // the store both hubs share
    const shared = { enabled: true };
    let seen = shared.enabled;
    let fail = false;
    const errors: unknown[] = [];
    const stop = followSetting(() => {
      if (fail) return Promise.reject(new Error('busy'));
      seen = shared.enabled;
      return Promise.resolve();
    }, WORKERS_OPTION_EVERY, (error) => { errors.push(error); });
    // another hub switches workers off
    shared.enabled = false;
    await vi.advanceTimersByTimeAsync(WORKERS_OPTION_EVERY);
    expect(seen).toBe(false);
    fail = true;
    shared.enabled = true;
    await vi.advanceTimersByTimeAsync(WORKERS_OPTION_EVERY);
    expect(seen).toBe(false);
    expect(errors).toHaveLength(1);
    stop();
    fail = false;
    await vi.advanceTimersByTimeAsync(WORKERS_OPTION_EVERY * 3);
    expect(seen).toBe(false);
  });
});
