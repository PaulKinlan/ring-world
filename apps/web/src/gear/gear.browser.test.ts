import { ringSpecFromName } from '@arcward/ringspec';
import { GEAR_FLAG } from '@arcward/sim';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { createGearBridge } from './bridge.ts';
import { createBrowserGearStorage } from './storage.ts';

describe('web-gear-flag Chromium persistence & event flow (#1472)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    window.localStorage.clear();
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('hydrates from browser storage and round-trips Shift+G visibility & beacon actions', () => {
    const spec = ringSpecFromName('amber-reach').spec;
    const app = {
      spec,
      flags: [GEAR_FLAG],
      readLiveView: () => ({
        tick: 5,
        pos: { ts0: 0, s: 12, u: 3, h: 14 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const ctrl = createGearBridge(app, {
      storage: createBrowserGearStorage(window.localStorage),
    });
    cleanups.push(() => ctrl.stop());

    expect(ctrl.getDetail().active).toBe(true);
    expect(ctrl.open).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', shiftKey: true }));
    expect(ctrl.open).toBe(true);

    const res = ctrl.handleAction({ action: 'deploy-beacon', label: 'Browser Shelter' });
    expect(res.ok).toBe(true);
    expect(ctrl.getDetail().beacons).toHaveLength(1);
    expect(ctrl.getDetail().beacons[0]?.label).toBe('Browser Shelter');
  });
});
