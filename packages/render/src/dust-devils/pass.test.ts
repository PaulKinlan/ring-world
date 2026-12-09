import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  DUST_DEVILS_FLOATS_PER_ITEM,
  DUST_DEVILS_STORAGE_FLOATS,
  DUST_DEVILS_UNIFORM_FLOATS,
  DUST_DEVILS_WCAG_MAX_PULSE_HZ,
  DUST_RIBBONS_PER_DEVIL,
  dustToneToId,
  packDustDevilsInto,
} from './devils.ts';
import createDustDevilsPass, {
  DUST_DEVILS_PASS_ORDER,
  DUST_DEVILS_SHADER_WGSL,
  type DustDevilsPass,
  flag,
} from './pass.ts';

describe('DustDevilsPass CPU packing & contract', () => {
  it('registers at clouds + 44 and builds valid WGSL with cylinderCamRelPos', () => {
    expect(flag).toBe('dust-devils');
    expect(DUST_DEVILS_PASS_ORDER).toBe(PASS_ORDER.clouds + 44);
    expect(DUST_DEVILS_SHADER_WGSL).toContain('cylinderCamRelPos');
    expect(DUST_DEVILS_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(DUST_DEVILS_SHADER_WGSL).toContain('inverseSqrt');

    const pass = createDustDevilsPass() as DustDevilsPass;
    expect(pass.name).toBe('dust-devils');
    expect(pass.order).toBe(DUST_DEVILS_PASS_ORDER);
    pass.destroy();
  });

  it('skips vacuum, umbra, weak, or >6.5 km vortices and packs ring-seam wrapped coords cleanly', () => {
    const ring = debugRing();
    const u = new Float32Array(DUST_DEVILS_UNIFORM_FLOATS);
    const s = new Float32Array(DUST_DEVILS_STORAGE_FLOATS);
    const viewPos = { ts0: 0, s: 10, u: 0, h: 20 };

    // Vacuum -> 0
    expect(
      packDustDevilsInto(
        u,
        s,
        [
          {
            pos: { ts0: 0, s: 80, u: 0, h: 0 },
            radiusM: 20,
            heightM: 80,
            strength: 1.1,
            tone: 'ochre',
          },
        ],
        viewPos,
        ring.circumferenceM,
        0,
        1,
        12,
        0,
        0,
        false,
      ),
    ).toBe(0);

    // Full umbra -> 0
    expect(
      packDustDevilsInto(
        u,
        s,
        [
          {
            pos: { ts0: 0, s: 80, u: 0, h: 0 },
            radiusM: 20,
            heightM: 80,
            strength: 1.1,
            tone: 'ochre',
          },
        ],
        viewPos,
        ring.circumferenceM,
        1,
        0.05,
        12,
        0,
        0,
        false,
      ),
    ).toBe(0);

    // Seam-crossing + active sunlit plains vortex
    const count = packDustDevilsInto(
      u,
      s,
      [
        {
          pos: { ts0: Math.floor((ring.circumferenceM - 50) / 64), s: 0, u: 12, h: 2 },
          radiusM: 24,
          heightM: 120,
          strength: 1.2,
          tone: 'terracotta',
        },
        {
          pos: { ts0: 0, s: 8000, u: 0, h: 0 },
          radiusM: 24,
          heightM: 120,
          strength: 1.2,
          tone: 'silt',
        },
      ],
      viewPos,
      ring.circumferenceM,
      1.0,
      0.95,
      18,
      0,
      0,
      false,
    );

    expect(count).toBe(DUST_RIBBONS_PER_DEVIL);
    expect(u[0]).toBe(1);
    expect(u[3]).toBeLessThanOrEqual(DUST_DEVILS_WCAG_MAX_PULSE_HZ);
    expect(s[DUST_DEVILS_FLOATS_PER_ITEM]).toBe(0);
    expect(s[6]).toBe(dustToneToId('terracotta'));
  });

  it('meets Rule-9 zero-allocation packing budget', async () => {
    const ring = debugRing();
    const u = new Float32Array(DUST_DEVILS_UNIFORM_FLOATS);
    const s = new Float32Array(DUST_DEVILS_STORAGE_FLOATS);
    const viewPos = { ts0: 0, s: 0, u: 0, h: 25 };
    const devils = Array.from({ length: 12 }, (_, i) => ({
      pos: { ts0: 0, s: 80 + i * 90, u: (i % 3) * 20, h: 0 },
      radiusM: 22,
      heightM: 110,
      strength: 1.1,
      tone: 'ochre' as const,
    }));

    const budget = await measureBudget(
      () => {
        for (let r = 0; r < 100; r++) {
          packDustDevilsInto(
            u,
            s,
            devils,
            viewPos,
            ring.circumferenceM,
            1,
            0.9,
            r * 0.1,
            0,
            0,
            false,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    expect(budget.normalisedMs).toBeLessThan(2.0);
  });
});
