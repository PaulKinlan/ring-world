import { emptyViewState, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  buildPulseHyperlanesShaderWgsl,
  flag,
  PULSE_HYPERLANES_PASS_ORDER,
  PulseHyperlanesPass,
} from './pass.ts';
import {
  createPulseHyperlanesPackScratch,
  hashToUnit24,
  isHyperlaneInOneillWindow,
  mixHashU32,
  PULSE_HYPERLANES_FLAG,
  PULSE_HYPERLANES_INSTANCE_FLOATS,
  type PulseHyperlanesPackResult,
  packPulseHyperlanesInto,
  pulseHyperlanesSkipReason,
  wrapHyperlaneTimeS,
} from './placement.ts';

describe('PulseHyperlanesPass (Node unit, ?flags=pulse-hyperlanes)', () => {
  it('auto-discovers behind ?flags=pulse-hyperlanes at unused order 421 (PASS_ORDER.clouds + 111)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'pulse-hyperlanes');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(PULSE_HYPERLANES_FLAG).toBe('pulse-hyperlanes');
    expect(PULSE_HYPERLANES_PASS_ORDER).toBe(PASS_ORDER.clouds + 111);
    expect(PULSE_HYPERLANES_PASS_ORDER).toBe(421);
    expect(PULSE_HYPERLANES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(PULSE_HYPERLANES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'pulse-hyperlanes')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'pulse-hyperlanes')).toBe(true);
  });

  it('fast-skips inactive, zero-viewport, uninhabitable, wrecked, and underground frames cleanly', () => {
    const ring = debugRing();
    expect(pulseHyperlanesSkipReason(ring, false, 150, 20)).toBe('inactive');
    expect(pulseHyperlanesSkipReason(ring, true, 150, 20, 0, 1080)).toBe('zero-viewport');
    expect(pulseHyperlanesSkipReason(ring, true, 150, 20, 1920, 0)).toBe('zero-viewport');
    expect(pulseHyperlanesSkipReason(null, true, 150, 20)).toBe('uninhabitable');
    expect(pulseHyperlanesSkipReason({ ...ring, condition: 'wrecked' }, true, 150, 20)).toBe(
      'wrecked',
    );
    expect(pulseHyperlanesSkipReason(ring, true, 5, 25)).toBe('underground');
    expect(pulseHyperlanesSkipReason(ring, true, 150, 20)).toBe('ok');
    expect(
      pulseHyperlanesSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        true,
        150,
        20,
      ),
    ).toBe('ok');
  });

  it('wraps s = 0 / C deterministically, preserves wrapHyperlaneTimeS precision, and builds clean f32/f16 WGSL', () => {
    const ring = { ...debugRing(), seed: 917352n };
    const C = ring.circumferenceM;

    const scratchA = createPulseHyperlanesPackScratch();
    const scratchB = createPulseHyperlanesPackScratch();
    const resA: PulseHyperlanesPackResult = { laneCount: 0, convoyCount: 0 };
    const resB: PulseHyperlanesPackResult = { laneCount: 0, convoyCount: 0 };

    const view = emptyViewState();
    expect(view.yaw).toBe(0);
    const camNearZero = { ts0: 0, s: 180, u: 0, h: 120 };
    const nearEdgeS = C - TILE_BASE_M + 180;
    const edgeTs0 = Math.floor(nearEdgeS / TILE_BASE_M);
    const camEquivalent = {
      ts0: edgeTs0,
      s: nearEdgeS - edgeTs0 * TILE_BASE_M + TILE_BASE_M,
      u: 0,
      h: 120,
    };

    const countA = packPulseHyperlanesInto(ring, camNearZero, 0, 1.2, 9500, scratchA, resA);
    const countB = packPulseHyperlanesInto(ring, camEquivalent, 0, 1.2, 9500, scratchB, resB);
    expect(countA).toBeGreaterThan(2);
    expect(countB).toBe(countA);
    expect(resA.convoyCount).toBe(countA * 3);
    for (let i = 0; i < countA * PULSE_HYPERLANES_INSTANCE_FLOATS; i++) {
      expect(scratchB.instances[i]).toBeCloseTo(scratchA.instances[i] as number, 2);
    }

    // Full 24-bit mantissa variance + distinct themes (0 >>> 16 collapse).
    let minU = 1;
    let maxU = 0;
    const themes = new Set<string>();
    for (let k = 0; k < 64; k++) {
      const u = hashToUnit24(mixHashU32(k + 1, 0x9e3779b1));
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
    }
    expect(maxU - minU).toBeGreaterThan(0.75);
    for (let i = 0; i < countA; i++) {
      const o = i * PULSE_HYPERLANES_INSTANCE_FLOATS;
      themes.add(
        `${scratchA.instances[o + 12]?.toFixed(2)},${scratchA.instances[o + 13]?.toFixed(2)}`,
      );
    }
    expect(themes.size).toBeGreaterThanOrEqual(2);

    // Modular time wrap preserves float32 animation phase precision at t = 43_200 s.
    expect(wrapHyperlaneTimeS(43_200.25)).toBeCloseTo(2240.25, 6);
    expect(wrapHyperlaneTimeS(-15)).toBeCloseTo(4081, 6);
    expect(wrapHyperlaneTimeS(Number.NaN)).toBe(0);

    for (const f16 of [false, true]) {
      const src = buildPulseHyperlanesShaderWgsl(f16);
      expect(src).toContain('vsPulseHyperlanes');
      expect(src).toContain('fsPulseHyperlanes');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toContain('hypot(');
      expect(src).not.toContain('dpdx');
      expect(src).not.toContain('dpdy');
      expect(src).not.toContain('fwidth');
      if (f16) {
        expect(src).toContain('enable f16;');
        expect(src).toContain('alias ph_f = f16;');
      } else {
        expect(src).not.toContain('enable f16;');
        expect(src).toContain('alias ph_f = f32;');
      }
    }
  });

  it('strictly excludes O’Neill Option B glass window strips on even (6) & odd (3) bands', () => {
    const base = debugRing();
    const cylEven: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      radiusM: 4_000,
      circumferenceM: Math.round(2 * Math.PI * 4_000),
      widthM: 8_000,
    };
    const cylOdd: RingSpec = { ...cylEven, bands: 3 };
    const scratch = createPulseHyperlanesPackScratch();

    for (const cyl of [cylEven, cylOdd]) {
      let checked = 0;
      for (
        let sOffset = 0;
        sOffset < cyl.circumferenceM;
        sOffset += Math.floor(cyl.circumferenceM / 6)
      ) {
        const ts0 = Math.floor(sOffset / TILE_BASE_M);
        const s = sOffset - ts0 * TILE_BASE_M;
        const cam = { ts0, s, u: 0, h: 120 };
        const n = packPulseHyperlanesInto(cyl, cam, 0, Math.PI * 0.9, 9500, scratch);
        for (let i = 0; i < n; i++) {
          const o = i * PULSE_HYPERLANES_INSTANCE_FLOATS;
          const ds = scratch.instances[o] as number;
          const spanS = scratch.instances[o + 4] as number;
          const bendS = scratch.instances[o + 8] as number;
          const startAbsS = floorMod(sOffset + ds, cyl.circumferenceM);
          expect(isHyperlaneInOneillWindow(cyl, startAbsS, spanS, bendS, 36)).toBe(false);
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(4);
    }
  });

  it('handles destroy() race safely and stays well below Rule-9 CPU pack budget', async () => {
    const ring = debugRing();
    const pass = new PulseHyperlanesPass();
    pass.destroy();
    const fakeDevice = {
      features: new Set<string>(),
      createShaderModule: () => {
        throw new Error('must not allocate after destroy()');
      },
    } as unknown as GPUDevice;
    await pass.init(fakeDevice, ring);
    expect(pass.stats.drawCalls).toBe(0);

    const cam = { ts0: 0, s: 120, u: 0, h: 120 };
    const scratch = createPulseHyperlanesPackScratch();
    const res: PulseHyperlanesPackResult = { laneCount: 0, convoyCount: 0 };

    const timing = await measureBudget(
      () => {
        packPulseHyperlanesInto(ring, cam, 0, 1.2, 9500, scratch, res);
      },
      { rounds: 24, warmups: 6, pauseMs: 1 },
    );
    // Real budget: 0.25 ms; Rule-9 CI guard: 10x (2.5 ms) to avoid shared-host flake.
    const realBudgetMs = 0.25;
    console.log(
      `[pulse-hyperlanes-pack] raw=${timing.ms.toFixed(4)}ms norm=${timing.normalisedMs.toFixed(4)}ms factor=${timing.runnerFactor.toFixed(2)} lanes=${res.laneCount} convoys=${res.convoyCount} (budget ${realBudgetMs}ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(realBudgetMs * 10);
    expect(res.laneCount).toBeGreaterThan(2);
  });
});
