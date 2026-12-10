import { type FrameContext, PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { createTerrainSurfacesPass, flag } from './pass.ts';

describe('TerrainSurfacesPass lifecycle & teardown guards', () => {
  it('registers behind flag "surfaces" at PASS_ORDER.prepare and toggles terrain targets', async () => {
    expect(flag).toBe('surfaces');
    const pass = createTerrainSurfacesPass();
    expect(pass.name).toBe('surfaces');
    expect(pass.order).toBe(PASS_ORDER.prepare);
    await pass.init({} as GPUDevice, {} as never);

    const setA = vi.fn();
    const targetA = { name: 'terrain', order: 200, setSurfacesEnabled: setA };
    pass.encode({ passes: [targetA] } as unknown as FrameContext);
    expect(setA).toHaveBeenCalledWith(true);

    // Repeating encode with same target is idempotent.
    pass.encode({ passes: [targetA] } as unknown as FrameContext);
    expect(setA).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(setA).toHaveBeenLastCalledWith(false);
  });

  it('guards nullish ctx and isolates throwing setSurfacesEnabled(false) on target swap and destroy()', async () => {
    const pass = createTerrainSurfacesPass();
    await pass.init({} as GPUDevice, {} as never);
    expect(() => pass.encode(null as unknown as FrameContext)).not.toThrow();

    let enabledA = false;
    const targetA = {
      name: 'terrain-a',
      order: 200,
      setSurfacesEnabled(v: boolean) {
        enabledA = v;
        if (!v) throw new Error('targetA teardown error');
      },
    };
    const setB = vi.fn();
    const targetB = { name: 'terrain-b', order: 200, setSurfacesEnabled: setB };

    pass.encode({ passes: [targetA] } as unknown as HifiFrameContext);
    expect(enabledA).toBe(true);

    // Swapping to targetB still enables targetB even if disabling targetA throws.
    expect(() => pass.encode({ passes: [targetB] } as unknown as HifiFrameContext)).not.toThrow();
    expect(setB).toHaveBeenCalledWith(true);

    // Throwing setSurfacesEnabled(false) during destroy() is isolated and clears #bound.
    setB.mockImplementation((v: boolean) => {
      if (!v) throw new Error('targetB destroy error');
    });
    expect(() => pass.destroy()).not.toThrow();
    expect(() => pass.destroy()).not.toThrow();
    expect(setB).toHaveBeenCalledTimes(2);

    // Non-array passes and throwing setSurfacesEnabled(true) are isolated cleanly.
    const pass2 = createTerrainSurfacesPass();
    await pass2.init({} as GPUDevice, {} as never);
    expect(() =>
      pass2.encode({ passes: 'not-an-array' } as unknown as HifiFrameContext),
    ).not.toThrow();
    const throwingEnable = {
      name: 'terrain-broken',
      order: 200,
      setSurfacesEnabled() {
        throw new Error('enable failed');
      },
    };
    expect(() =>
      pass2.encode({ passes: [throwingEnable] } as unknown as HifiFrameContext),
    ).not.toThrow();
    pass2.destroy();
  });
});
