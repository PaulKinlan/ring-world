import { emptyViewState, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  buildDockStrobesShaderWgsl,
  DOCK_STROBES_PASS_ORDER,
  DockStrobesPass,
  flag,
} from './pass.ts';
import {
  createDockStrobesPackScratch,
  DOCK_STROBES_FLAG,
  DOCK_STROBES_INSTANCE_FLOATS,
  type DockStrobesPackResult,
  dockStrobesSkipReason,
  hashToUnit24,
  isDockStrobeLaneInOneillWindow,
  mixHashU32,
  packDockStrobesInto,
  wrapStrobeTimeS,
} from './placement.ts';

describe('DockStrobesPass (Node unit, ?flags=dock-strobes)', () => {
  it('auto-discovers behind ?flags=dock-strobes at unused order 424 (PASS_ORDER.clouds + 114)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'dock-strobes');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(DOCK_STROBES_FLAG).toBe('dock-strobes');
    expect(DOCK_STROBES_PASS_ORDER).toBe(PASS_ORDER.clouds + 114);
    expect(DOCK_STROBES_PASS_ORDER).toBe(424);
    expect(DOCK_STROBES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(DOCK_STROBES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'dock-strobes')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'dock-strobes')).toBe(true);
  });

  it('fast-skips inactive, zero-viewport, wrecked, uninhabitable, and underground states', () => {
    const ring = debugRing();
    expect(dockStrobesSkipReason(ring, false, 120, 20)).toBe('inactive');
    expect(dockStrobesSkipReason(ring, true, 120, 20, 0, 1080)).toBe('zero-viewport');
    expect(dockStrobesSkipReason(ring, true, 120, 20, 1920, 0)).toBe('zero-viewport');
    expect(dockStrobesSkipReason(null, true, 120, 20)).toBe('uninhabitable');
    expect(dockStrobesSkipReason({ ...ring, condition: 'wrecked' }, true, 120, 20)).toBe('wrecked');
    expect(dockStrobesSkipReason(ring, true, 5, 25)).toBe('underground');
    expect(dockStrobesSkipReason(ring, true, 120, 20)).toBe('ok');
    expect(
      dockStrobesSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        true,
        120,
        20,
      ),
    ).toBe('ok');
  });

  it('wraps s = 0 / C deterministically, preserves wrapStrobeTimeS precision, and builds valid f32/f16 WGSL', () => {
    const ring = { ...debugRing(), seed: 481516n };
    const C = ring.circumferenceM;
    const flatSampler = () => 26;

    const scratchA = createDockStrobesPackScratch();
    const scratchB = createDockStrobesPackScratch();
    const resA: DockStrobesPackResult = { laneCount: 0, approachingCount: 0 };
    const resB: DockStrobesPackResult = { laneCount: 0, approachingCount: 0 };

    const view = emptyViewState();
    const camNearZero = { ts0: 0, s: 120, u: 0, h: 65 };
    const nearEdgeS = C - TILE_BASE_M + 120;
    const edgeTs0 = Math.floor(nearEdgeS / TILE_BASE_M);
    const camEquivalent = {
      ts0: edgeTs0,
      s: nearEdgeS - edgeTs0 * TILE_BASE_M + TILE_BASE_M,
      u: 0,
      h: 65,
    };
    expect(view.yaw).toBe(0);

    const countA = packDockStrobesInto(
      ring,
      camNearZero,
      0,
      1.2,
      2800,
      scratchA,
      flatSampler,
      resA,
    );
    const countB = packDockStrobesInto(
      ring,
      camEquivalent,
      0,
      1.2,
      2800,
      scratchB,
      flatSampler,
      resB,
    );
    expect(countA).toBeGreaterThan(2);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * DOCK_STROBES_INSTANCE_FLOATS; i++) {
      expect(scratchB.instances[i]).toBeCloseTo(scratchA.instances[i] as number, 3);
    }

    // Distinct palettes and non-collapsed mantissa across seeded hashes.
    let minU = 1;
    let maxU = 0;
    const tints = new Set<string>();
    for (let k = 0; k < 64; k++) {
      const u = hashToUnit24(mixHashU32(k + 1, 0x9e3779b1));
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
    }
    expect(maxU - minU).toBeGreaterThan(0.75);
    for (let i = 0; i < countA; i++) {
      const o = i * DOCK_STROBES_INSTANCE_FLOATS;
      tints.add(
        `${scratchA.instances[o + 12]?.toFixed(2)},${scratchA.instances[o + 13]?.toFixed(2)}`,
      );
    }
    expect(tints.size).toBeGreaterThanOrEqual(2);

    // Modular time wrap keeps shader float precision crisp at t = 43_200 s.
    expect(wrapStrobeTimeS(43_200.5)).toBeCloseTo(2240.5, 6);
    expect(wrapStrobeTimeS(-10)).toBeCloseTo(4086, 6);
    expect(wrapStrobeTimeS(Number.NaN)).toBe(0);

    // WGSL invariance checks (ascending smoothstep, conditional f16, zero forbidden builtins).
    for (const f16 of [false, true]) {
      const src = buildDockStrobesShaderWgsl(f16);
      expect(src).toContain('vsDockStrobes');
      expect(src).toContain('fsDockStrobes');
      expect(src).not.toContain('pow(');
      expect(src).not.toContain('dpdx');
      expect(src).not.toContain('dpdy');
      expect(src).not.toContain('fwidth');
      expect(src).not.toContain('smoothstep(ds_f(1.0), ds_f(0.84)');
      expect(src).not.toContain('smoothstep(ds_f(0.56), ds_f(0.08)');
      if (f16) {
        expect(src).toContain('enable f16;');
        expect(src).toContain('alias ds_f = f16;');
      } else {
        expect(src).not.toContain('enable f16;');
        expect(src).toContain('alias ds_f = f32;');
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
    const scratch = createDockStrobesPackScratch();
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
        const cam = { ts0, s, u: 0, h: 65 };
        const n = packDockStrobesInto(cyl, cam, 0, Math.PI * 0.9, 2800, scratch, flatSampler);
        for (let i = 0; i < n; i++) {
          const o = i * DOCK_STROBES_INSTANCE_FLOATS;
          const ds = scratch.instances[o] as number;
          const yaw = scratch.instances[o + 3] as number;
          const len = scratch.instances[o + 4] as number;
          const halfW = scratch.instances[o + 5] as number;
          const padAbsS = floorMod(sOffset + ds, cyl.circumferenceM);
          expect(isDockStrobeLaneInOneillWindow(cyl, padAbsS, Math.cos(yaw), len, halfW)).toBe(
            false,
          );
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(4);
    }
  });

  it('handles destroy() safely before/during init() and stays well under Rule-9 pack budget', async () => {
    const ring = debugRing();
    const pass = new DockStrobesPass();
    pass.destroy();
    const fakeDevice = {
      features: new Set<string>(),
      createShaderModule: () => {
        throw new Error('must not allocate after destroy()');
      },
    } as unknown as GPUDevice;
    await pass.init(fakeDevice, ring);
    expect(pass.stats.drawCalls).toBe(0);

    const cam = { ts0: 0, s: 120, u: 0, h: 65 };
    const scratch = createDockStrobesPackScratch();
    const res: DockStrobesPackResult = { laneCount: 0, approachingCount: 0 };
    const flatSampler = () => 26;

    const timing = await measureBudget(
      () => {
        packDockStrobesInto(ring, cam, 0, 1.2, 2800, scratch, flatSampler, res);
      },
      { rounds: 24, warmups: 6, pauseMs: 1 },
    );
    // Real budget: 0.25 ms; Rule-9 CI threshold: 10x (2.5 ms) to avoid shared-host flake.
    const realBudgetMs = 0.25;
    console.log(
      `[dock-strobes-pack] raw=${timing.ms.toFixed(4)}ms norm=${timing.normalisedMs.toFixed(4)}ms factor=${timing.runnerFactor.toFixed(2)} lanes=${res.laneCount} (budget ${realBudgetMs}ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(realBudgetMs * 10);
    expect(res.laneCount).toBeGreaterThan(2);
  });
});
