import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { SHARED_TRACES_FLAG } from './shared-traces.ts';

function fakeApp(shared: boolean, withSpec = true): App {
  const listeners: ((next: unknown) => void)[] = [];
  return {
    spec: withSpec ? ({ circumferenceM: 2048 * 100 } as never) : undefined,
    address: { ring: 'amber-reach', shared, overrides: {}, flags: [] },
    readLiveView: () => null,
    onRingChange: (fn: (next: unknown) => void) => {
      listeners.push(fn);
      return () => listeners.splice(listeners.indexOf(fn), 1);
    },
  } as unknown as App;
}

describe('shared-traces flag', () => {
  afterEach(async () => {
    await vi.dynamicImportSettled();
  });

  it('is an experimental flag owned by #5986 and listed in the hub', () => {
    expect(flag.name).toBe(SHARED_TRACES_FLAG);
    expect(flag.stage).toBe('experimental');
    expect(flag.ownerIssue).toBe(5986);
    expect(flag.hub?.label).toBe('Expedition Traces');
    expect(flag.defaults).toBeUndefined();
  });

  it('does nothing without a ring and loads nothing on private worlds', async () => {
    expect(flag.apply?.(fakeApp(false, false))).toBeUndefined();
    const stop = flag.apply?.(fakeApp(false));
    await vi.dynamicImportSettled();
    expect(typeof stop).toBe('function');
    stop?.();
  });

  it('attaches lazily on shared worlds and tears down cleanly', async () => {
    const stop = flag.apply?.(fakeApp(true));
    await vi.dynamicImportSettled();
    expect(typeof stop).toBe('function');
    stop?.();
  });
});
