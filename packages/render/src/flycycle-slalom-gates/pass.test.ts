import { emptyViewState, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  buildFlycycleSlalomGatesShaderWgsl,
  FLYCYCLE_SLALOM_GATES_PASS_ORDER,
  FlycycleSlalomGatesPass,
  flag,
} from './pass.ts';
import {
  createFlycycleSlalomPackScratch,
  FLYCYCLE_SLALOM_GATES_FLAG,
  FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS,
  type FlycycleSlalomPackResult,
  flycycleSlalomSkipReason,
  hashToUnit24,
  isSlalomGateInOneillWindow,
  mixHashU32,
  packFlycycleSlalomGatesInto,
  wrapSlalomTimeS,
} from './placement.ts';

describe('FlycycleSlalomGatesPass (Node unit, ?flags=flycycle-slalom-gates)', () => {
  it('auto-discovers behind ?flags=flycycle-slalom-gates at unused order 422 (PASS_ORDER.clouds + 112)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'flycycle-slalom-gates');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(FLYCYCLE_SLALOM_GATES_FLAG).toBe('flycycle-slalom-gates');
    expect(FLYCYCLE_SLALOM_GATES_PASS_ORDER).toBe(PASS_ORDER.clouds + 112);
    expect(FLYCYCLE_SLALOM_GATES_PASS_ORDER).toBe(422);
    expect(FLYCYCLE_SLALOM_GATES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(FLYCYCLE_SLALOM_GATES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'flycycle-slalom-gates')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'flycycle-slalom-gates')).toBe(
      true,
    );
  });

  it('fast-skips inactive, zero-viewport, uninhabitable, wrecked, vacuum, and underground states', () => {
    const ring = debugRing();
    expect(flycycleSlalomSkipReason(ring, false, 120, 20)).toBe('inactive');
    expect(flycycleSlalomSkipReason(ring, true, 120, 20, 0, 1080)).toBe('zero-viewport');
    expect(flycycleSlalomSkipReason(ring, true, 120, 20, 1920, 0)).toBe('zero-viewport');
    expect(flycycleSlalomSkipReason(null, true, 120, 20)).toBe('uninhabitable');
    expect(flycycleSlalomSkipReason({ ...ring, condition: 'wrecked' }, true, 120, 20)).toBe(
      'wrecked',
    );
    expect(
      flycycleSlalomSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        true,
        120,
        20,
      ),
    ).toBe('vacuum');
    expect(flycycleSlalomSkipReason(ring, true, 5, 25)).toBe('underground');
    expect(flycycleSlalomSkipReason(ring, true, 120, 20)).toBe('ok');
  });

  it('wraps s = 0 / C deterministically, preserves wrapSlalomTimeS precision, and builds clean f32/f16 WGSL', () => {
    const ring = { ...debugRing(), seed: 735241n };
    const C = ring.circumferenceM;
    const flatSampler = () => 30;

    const scratchA = createFlycycleSlalomPackScratch();
    const scratchB = createFlycycleSlalomPackScratch();
    const resA: FlycycleSlalomPackResult = { gateCount: 0, alignedCount: 0 };
    const resB: FlycycleSlalomPackResult = { gateCount: 0, alignedCount: 0 };

    const view = emptyViewState();
    expect(view.yaw).toBe(0);
    const camNearZero = { ts0: 0, s: 120, u: 0, h: 90 };
    const nearEdgeS = C - TILE_BASE_M + 120;
    const edgeTs0 = Math.floor(nearEdgeS / TILE_BASE_M);
    const camEquivalent = {
      ts0: edgeTs0,
      s: nearEdgeS - edgeTs0 * TILE_BASE_M + TILE_BASE_M,
      u: 0,
      h: 90,
    };

    const countA = packFlycycleSlalomGatesInto(
      ring,
      camNearZero,
      0,
      1.2,
      3200,
      scratchA,
      flatSampler,
      resA,
    );
    const countB = packFlycycleSlalomGatesInto(
      ring,
      camEquivalent,
      0,
      1.2,
      3200,
      scratchB,
      flatSampler,
      resB,
    );
    expect(countA).toBeGreaterThan(2);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS; i++) {
      expect(scratchB.instances[i]).toBeCloseTo(scratchA.instances[i] as number, 3);
    }

    let minU = 1;
    let maxU = 0;
    const palettes = new Set<string>();
    for (let k = 0; k < 64; k++) {
      const u = hashToUnit24(mixHashU32(k + 1, 0x9e3779b1));
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
    }
    expect(maxU - minU).toBeGreaterThan(0.75);
    for (let i = 0; i < countA; i++) {
      const o = i * FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS;
      palettes.add(
        `${scratchA.instances[o + 8]?.toFixed(2)},${scratchA.instances[o + 9]?.toFixed(2)}`,
      );
    }
    expect(palettes.size).toBeGreaterThanOrEqual(2);

    expect(wrapSlalomTimeS(43_200.75)).toBeCloseTo(2240.75, 6);
    expect(wrapSlalomTimeS(-10)).toBeCloseTo(4086, 6);
    expect(wrapSlalomTimeS(Number.NaN)).toBe(0);

    for (const f16 of [false, true]) {
      const src = buildFlycycleSlalomGatesShaderWgsl(f16);
      expect(src).toContain('vsFlycycleSlalomGates');
      expect(src).toContain('fsFlycycleSlalomGates');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toContain('hypot(');
      expect(src).not.toContain('dpdx');
      expect(src).not.toContain('dpdy');
      expect(src).not.toContain('fwidth');
      if (f16) {
        expect(src).toContain('enable f16;');
        expect(src).toContain('alias fg_f = f16;');
      } else {
        expect(src).not.toContain('enable f16;');
        expect(src).toContain('alias fg_f = f32;');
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
    const scratch = createFlycycleSlalomPackScratch();
    const flatSampler = () => 22;

    for (const cyl of [cylEven, cylOdd]) {
      let checked = 0;
      for (
        let sOffset = 0;
        sOffset < cyl.circumferenceM;
        sOffset += Math.floor(cyl.circumferenceM / 6)
      ) {
        const ts0 = Math.floor(sOffset / TILE_BASE_M);
        const s = sOffset - ts0 * TILE_BASE_M;
        const cam = { ts0, s, u: 0, h: 90 };
        const n = packFlycycleSlalomGatesInto(
          cyl,
          cam,
          0,
          Math.PI * 0.9,
          3200,
          scratch,
          flatSampler,
        );
        for (let i = 0; i < n; i++) {
          const o = i * FLYCYCLE_SLALOM_GATES_INSTANCE_FLOATS;
          const ds = scratch.instances[o] as number;
          const radiusM = scratch.instances[o + 3] as number;
          const gateAbsS = floorMod(sOffset + ds, cyl.circumferenceM);
          expect(isSlalomGateInOneillWindow(cyl, gateAbsS, radiusM)).toBe(false);
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(4);
    }
  });

  it('handles destroy() race safely and stays well below Rule-9 pack budget', async () => {
    const ring = debugRing();
    const pass = new FlycycleSlalomGatesPass();
    pass.destroy();
    const fakeDevice = {
      features: new Set<string>(),
      createShaderModule: () => {
        throw new Error('must not allocate after destroy()');
      },
    } as unknown as GPUDevice;
    await pass.init(fakeDevice, ring);
    expect(pass.stats.drawCalls).toBe(0);

    const cam = { ts0: 0, s: 120, u: 0, h: 90 };
    const scratch = createFlycycleSlalomPackScratch();
    const res: FlycycleSlalomPackResult = { gateCount: 0, alignedCount: 0 };
    const flatSampler = () => 30;

    const timing = await measureBudget(
      () => {
        packFlycycleSlalomGatesInto(ring, cam, 0, 1.2, 3200, scratch, flatSampler, res);
      },
      { rounds: 24, warmups: 6, pauseMs: 1 },
    );
    // Real budget: 0.25 ms; Rule-9 CI guard: 10x (2.5 ms) to avoid shared-host flake.
    const realBudgetMs = 0.25;
    console.log(
      `[flycycle-slalom-gates-pack] raw=${timing.ms.toFixed(4)}ms norm=${timing.normalisedMs.toFixed(4)}ms factor=${timing.runnerFactor.toFixed(2)} gates=${res.gateCount} (budget ${realBudgetMs}ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(realBudgetMs * 10);
    expect(res.gateCount).toBeGreaterThan(2);
  });
});
