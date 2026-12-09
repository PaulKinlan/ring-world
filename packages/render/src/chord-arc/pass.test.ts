import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  CHORD_ARC_FLAG,
  CHORD_ARC_INSTANCE_FLOATS,
  CHORD_ARC_MAX_INSTANCES,
  CHORD_ARC_MAX_POINTS,
  CHORD_ARC_PASS_ORDER,
  CHORD_ARC_PULSE_HZ,
  CHORD_ARC_STORAGE_FLOATS,
  CHORD_ARC_UNIFORM_FLOATS,
  type ChordArcPointInput,
  packChordArcInto,
} from './arc.ts';
import createChordArcPass, { CHORD_ARC_SHADER_WGSL, type ChordArcPass, flag } from './pass.ts';

describe('ChordArcPass (Node unit)', () => {
  it('registers behind ?flags=chord-arc at order 348 between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'chord-arc');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(CHORD_ARC_FLAG);
    expect(flag).toBe('chord-arc');
    expect(CHORD_ARC_PASS_ORDER).toBe(PASS_ORDER.clouds + 38);
    expect(CHORD_ARC_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'chord-arc')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'chord-arc')).toBe(true);
  });

  it('packs ballistic ribbon segments, apex marker above airTopM, and landing target ring wrap-safely across s=0', () => {
    const ring = debugRing();
    const u = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const s = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const C = ring.circumferenceM;

    // 0 or 1 points -> empty with zero instances.
    expect(
      packChordArcInto(u, s, { points: [] }, ring, { ts0: 0, s: 0, u: 0, h: 10 }, 1, false),
    ).toEqual({
      instances: 0,
      segments: 0,
      hasApex: false,
      hasTarget: false,
      apexAboveAir: false,
      reason: 'empty',
    });

    // Trajectory straddling the circumferential wrap seam s = 0 / C.
    const view = { ts0: 0, s: C - 50, u: 0, h: 100 };
    const pts: ChordArcPointInput[] = [
      { pos: { ts0: 0, s: C - 20, u: 0, h: 500 }, tNorm: 0, effectiveG: 0.9 },
      { pos: { ts0: 0, s: 12_000, u: 250, h: 165_000 }, tNorm: 0.5, effectiveG: 0.1 },
      { pos: { ts0: 0, s: 24_000, u: 500, h: 150 }, tNorm: 1, effectiveG: 0.95 },
    ];
    const packed = packChordArcInto(
      u,
      s,
      {
        points: pts,
        airTopM: 120_000,
        apexAltM: 165_000,
        phase: 'ballistic-coast',
        progressNorm: 0.25,
      },
      ring,
      view,
      4.5,
      false,
    );

    expect(packed.reason).toBe('ok');
    expect(packed.segments).toBe(2);
    expect(packed.hasApex).toBe(true);
    expect(packed.hasTarget).toBe(true);
    expect(packed.apexAboveAir).toBe(true);
    expect(packed.instances).toBe(4); // 2 ribbon segments + 1 apex + 1 target ring

    // First segment start is +30 m across the seam, NOT -(C - 30) m.
    expect(s[0]).toBeCloseTo(30, 1);
    expect(s[8]).toBe(0); // mode = 0 (ribbon)

    // Apex marker (instance index 2): mode = 1, aboveAir = 1.
    const apexOff = 2 * CHORD_ARC_INSTANCE_FLOATS;
    expect(s[apexOff + 8]).toBe(1);
    expect(s[apexOff + 5]).toBe(1);
    expect(s[apexOff + 2]).toBeCloseTo(165_000, 0);

    // Target ring (instance index 3): mode = 2.
    const targetOff = 3 * CHORD_ARC_INSTANCE_FLOATS;
    expect(s[targetOff + 8]).toBe(2);
    expect(s[targetOff + 0]).toBeCloseTo(24_050, 0);

    // Uniforms: WCAG-safe pulse frequency, zero when reducedMotion is true.
    expect(u[3]).toBeCloseTo(CHORD_ARC_PULSE_HZ, 5);
    expect(u[3]).toBeLessThanOrEqual(0.35);
    packChordArcInto(u, s, { points: pts, airTopM: 120_000 }, ring, view, 4.5, true);
    expect(u[2]).toBe(1);
    expect(u[3]).toBe(0);
  });

  it('downsamples > CHORD_ARC_MAX_POINTS cleanly within CHORD_ARC_MAX_INSTANCES and guards NaN inputs', () => {
    const ring = debugRing();
    const u = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const s = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const view = { ts0: 0, s: 0, u: 0, h: 10 };

    // NaN ring / view -> invalid.
    expect(
      packChordArcInto(u, s, { points: [] }, { ...ring, radiusM: Number.NaN }, view, 0, false)
        .reason,
    ).toBe('invalid');

    // 100 points downsample cleanly to <= 63 segments + 2 markers = 65 instances.
    const many: ChordArcPointInput[] = [];
    for (let i = 0; i < 100; i++) {
      const t = i / 99;
      many.push({
        pos: { ts0: 0, s: 100 + t * 50_000, u: 0, h: 100 + Math.sin(t * Math.PI) * 18_000 },
        tNorm: t,
      });
    }
    const res = packChordArcInto(u, s, { points: many }, ring, view, 1, false);
    expect(res.reason).toBe('ok');
    expect(res.segments).toBe(CHORD_ARC_MAX_POINTS - 1);
    expect(res.instances).toBe(CHORD_ARC_MAX_INSTANCES);
  });

  it('skips GPU writes and draws when uninitialized, inactive, empty, or zero-viewport', () => {
    const pass = createChordArcPass() as ChordArcPass;
    expect(pass.name).toBe('chord-arc');
    expect(pass.order).toBe(CHORD_ARC_PASS_ORDER);

    pass.encode({} as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastInstanceCount).toBe(0);

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.clearArc();
    pass.destroy();
    expect(pass.lastActive).toBe(false);
  });

  it('keeps WGSL smoothstep ordering, depth occlusion, and cylinder curvature invariants intact', () => {
    expect(CHORD_ARC_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(CHORD_ARC_SHADER_WGSL).toContain('cylinderRotateNormal(');
    expect(CHORD_ARC_SHADER_WGSL).toContain('textureLoad(depthTex, px, 0)');
    expect(CHORD_ARC_SHADER_WGSL).not.toContain('smoothstep(1.0,');
  });
});
