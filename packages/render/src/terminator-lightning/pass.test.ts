import { emptyViewState, PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  LIGHTNING_ELEMENTS_PER_CELL,
  LIGHTNING_MAX_CELLS,
  LIGHTNING_NODE_FLOATS,
  LIGHTNING_STORAGE_FLOATS,
  LIGHTNING_UNIFORM_FLOATS,
  LIGHTNING_WCAG_MAX_RATE_HZ,
  packTerminatorLightningInto,
} from './lightning.ts';
import createTerminatorLightningPass, {
  flag,
  TERMINATOR_LIGHTNING_PASS_ORDER,
  TerminatorLightningPass,
} from './pass.ts';

describe('TerminatorLightningPass (Node)', () => {
  it('auto-discovers cleanly behind ?flags=rim-lightning at PASS_ORDER.clouds + 42 (352)', () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'terminator-lightning')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'terminator-lightning')).toBe(
      true,
    );
    const pass = createTerminatorLightningPass();
    expect(pass.name).toBe('terminator-lightning');
    expect(pass.order).toBe(TERMINATOR_LIGHTNING_PASS_ORDER);
    expect(TERMINATOR_LIGHTNING_PASS_ORDER).toBe(PASS_ORDER.clouds + 42);
    expect(LIGHTNING_WCAG_MAX_RATE_HZ).toBeLessThanOrEqual(0.25);
  });

  it('skips vacuum and clear sky, filters len2 <= 1e-8/NaN/out-of-range, and locks reducedMotion calm blooms', () => {
    const ring = debugRing();
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 100;
    view.u = 0;
    view.h = 40;

    const uniforms = new Float32Array(LIGHTNING_UNIFORM_FLOATS);
    const storage = new Float32Array(LIGHTNING_STORAGE_FLOATS);

    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    expect(
      packTerminatorLightningInto(uniforms, storage, [], vacuumRing, view, 0.9, 5, false).reason,
    ).toBe('vacuum');
    expect(
      packTerminatorLightningInto(uniforms, storage, [], ring, view, 0.01, 5, false).reason,
    ).toBe('clear-sky');
    expect(
      packTerminatorLightningInto(uniforms, storage, [], ring, view, 0.9, 5, false).reason,
    ).toBe('empty');

    const packed = packTerminatorLightningInto(
      uniforms,
      storage,
      [
        {
          // Degenerate zero-length axis must be skipped safely (len2 <= 1e-8)
          pos: { ts0: 0, s: 12_000, u: 0, h: 400 },
          axisS: 1e-6,
          axisU: 0,
          axisH: 0,
          heightM: 4_500,
          widthM: 320,
          spriteOffsetM: 2_800,
          intensity: 1,
        },
        {
          // Out-of-range cell (> 260 km) must be culled
          pos: { ts0: 0, s: 380_000, u: 0, h: 400 },
          axisS: 0,
          axisU: 0,
          axisH: 1,
          heightM: 5_000,
          widthM: 320,
          spriteOffsetM: 2_800,
          intensity: 1,
        },
        {
          // NaN coordinates must be skipped
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 400 },
          axisS: 0,
          axisU: 0,
          axisH: 1,
          heightM: 5_000,
          widthM: 320,
          spriteOffsetM: 2_800,
          intensity: 1,
        },
        {
          // Valid terminator storm cell
          pos: { ts0: 0, s: 24_000, u: -1_800, h: 500 },
          axisS: 0.08,
          axisU: 0.06,
          axisH: 0.99,
          heightM: 4_800,
          widthM: 360,
          spriteOffsetM: 3_200,
          intensity: 1.15,
          phaseSeed: 0.8,
        },
      ],
      ring,
      view,
      0.85,
      14.2,
      true,
    );

    expect(packed.reason).toBe('ok');
    expect(packed.instances).toBe(LIGHTNING_ELEMENTS_PER_CELL);
    expect(uniforms[0]).toBe(1);
    expect(uniforms[2]).toBe(1); // reducedMotion
    expect(uniforms[3]).toBe(0); // bloomHz locked at 0 Hz
    expect(storage[0]).toBeCloseTo(23_900, 3);
    expect(storage[8]).toBe(3_200);

    const many = Array.from({ length: LIGHTNING_MAX_CELLS + 5 }, (_, idx) => ({
      pos: { ts0: 0, s: 4_000 + idx * 900, u: idx * 300, h: 400 },
      axisS: 0,
      axisU: 0.05,
      axisH: 1,
      heightM: 4_200,
      widthM: 280,
      spriteOffsetM: 2_600,
      intensity: 1.0,
    }));
    const capped = packTerminatorLightningInto(
      uniforms,
      storage,
      many,
      ring,
      view,
      0.9,
      5.0,
      false,
    );
    expect(capped.instances).toBe(LIGHTNING_MAX_CELLS * LIGHTNING_ELEMENTS_PER_CELL);
    expect(uniforms[3]).toBeCloseTo(LIGHTNING_WCAG_MAX_RATE_HZ, 5);
    expect(storage[(LIGHTNING_MAX_CELLS - 1) * LIGHTNING_NODE_FLOATS + 3]).toBe(280);
  });

  it('skips cleanly when uninitialized and resets cleanly on idempotent destroy()', () => {
    const pass = new TerminatorLightningPass();
    pass.setStormActivity(0.8);
    pass.setCells([
      {
        pos: { ts0: 0, s: 12_000, u: 0, h: 400 },
        axisS: 0,
        axisU: 0,
        axisH: 1,
        heightM: 4_500,
        widthM: 320,
        spriteOffsetM: 2_800,
        intensity: 1,
      },
    ]);
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);

    pass.destroy();
    pass.destroy();
    expect(pass.lastSkipReason).toBe('uninitialized');
  });
});
