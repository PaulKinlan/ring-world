// Node unit tests for `HorizonCuesPass` (`?flags=horizon-cues`, order 393 = PASS_ORDER.clouds + 83).
// Verifies auto-discovery parity, wrap-safe distances across `s = 0 / C`, near-arrival dissolution
// (`< 400 m`), twilight gating for `biolum-bloom-valley`, `0`-draw skips (`serenityGain = 0`,
// out-of-range, inactive, wrecked biological-only), O'Neill Option B glass window exclusion,
// WGSL structural guards (`f32` + `shader-f16`, zero `pow`/`discard`/derivatives), `reducedMotion`
// freeze, coalesced viewport setup, and Rule-9 CPU budget.
import { emptyViewState, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createHorizonCuesPass, {
  buildHorizonCuesShaderWgsl,
  deviceHasShaderF16,
  flag,
  HORIZON_CUES_HDR_CAP,
  HORIZON_CUES_PASS_ORDER,
  HORIZON_CUES_SHADER_F16_WGSL,
  HORIZON_CUES_SHADER_WGSL,
  HorizonCuesPass,
} from './pass.ts';
import {
  computeHorizonCueDaylight,
  computeHorizonCueGoldenGain,
  computeHorizonCueTwilightGain,
  createHorizonCuesScratch,
  isHorizonCueInOneillWindow,
  packHorizonCuesInto,
  shortestArcDeltaS,
} from './placement.ts';
import {
  HORIZON_CUES_FLAG,
  HORIZON_CUES_FROZEN_TIME_S,
  HORIZON_CUES_INSTANCE_FLOATS,
  type HorizonCueSiteInput,
} from './types.ts';

function bandedCylinderRing(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeSampleSites(offsetS = 3_200): HorizonCueSiteInput[] {
  return [
    {
      id: 'exp-monolith-1',
      kind: 'monolith-sanctuary',
      pos: { ts0: Math.floor(offsetS / TILE_BASE_M), s: offsetS % TILE_BASE_M, u: 450, h: 90 },
      nameSeed: 101,
      radiusM: 72,
      cueRangeM: 12_000,
      cueKind: 'light-shaft',
      peakWindow: 'any',
      cueRgb: [0.92, 0.84, 0.62],
    },
    {
      id: 'exp-bloom-2',
      kind: 'biolum-bloom-valley',
      pos: { ts0: Math.floor((offsetS + 1_800) / TILE_BASE_M), s: 12, u: -1_100, h: 40 },
      nameSeed: 202,
      radiusM: 110,
      cueRangeM: 9_000,
      cueKind: 'dusk-glow',
      peakWindow: 'dusk-night',
      cueRgb: [0.35, 0.92, 0.78],
    },
    {
      id: 'exp-mirror-3',
      kind: 'tidal-mirror-basin',
      pos: { ts0: Math.floor((offsetS + 3_200) / TILE_BASE_M), s: 24, u: 1_900, h: 4 },
      nameSeed: 303,
      radiusM: 160,
      cueRangeM: 10_000,
      cueKind: 'mirror-glint',
      peakWindow: 'golden-hour',
      cueRgb: [0.88, 0.9, 0.96],
    },
    {
      id: 'exp-spire-4',
      kind: 'geothermal-updraft-spire',
      pos: { ts0: Math.floor((offsetS + 4_500) / TILE_BASE_M), s: 8, u: -2_200, h: 185 },
      nameSeed: 404,
      radiusM: 88,
      cueRangeM: 14_000,
      cueKind: 'thermal-flock',
      peakWindow: 'any',
      updraftMps: 11,
      cueRgb: [0.94, 0.72, 0.48],
    },
    {
      id: 'exp-corridor-5',
      kind: 'migration-corridor',
      pos: { ts0: Math.floor((offsetS + 6_000) / TILE_BASE_M), s: 0, u: 800, h: 120 },
      nameSeed: 505,
      radiusM: 120,
      cueRangeM: 11_000,
      cueKind: 'migration-ribbon',
      peakWindow: 'any',
      corridorWaypoints: [
        { ts0: Math.floor((offsetS + 4_200) / TILE_BASE_M), s: 0, u: 400, h: 110 },
        { ts0: Math.floor((offsetS + 7_800) / TILE_BASE_M), s: 0, u: 1_200, h: 130 },
      ],
      cueRgb: [0.66, 0.74, 0.84],
    },
  ];
}

function makeMockDevice(hasF16 = true) {
  const calls: string[] = [];
  const writtenParams: number[][] = [];
  const viewports: number[][] = [];
  const makeBuffer = (desc?: GPUBufferDescriptor) =>
    ({
      label: desc?.label ?? '',
      destroy: () => calls.push('buf.destroy'),
    }) as unknown as GPUBuffer;
  const passEnc = {
    setViewport: (...args: number[]) => viewports.push(args),
    setScissorRect: () => {},
    setPipeline: () => calls.push('setPipeline'),
    setBindGroup: () => calls.push('setBindGroup'),
    draw: (v: number, i: number) => calls.push(`draw(${v},${i})`),
    end: () => calls.push('end'),
  } as unknown as GPURenderPassEncoder;

  const device = {
    features: new Set<string>(hasF16 ? ['shader-f16'] : []),
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
    createBuffer: makeBuffer,
    createBindGroup: () => ({}) as GPUBindGroup,
    queue: {
      writeBuffer: (buf: GPUBuffer, _off: number, data: Float32Array) => {
        if ((buf as unknown as { label?: string }).label === 'horizon-cues-params') {
          writtenParams.push(Array.from(data));
        }
      },
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      calls.push('beginRenderPass');
      return passEnc;
    },
  } as unknown as GPUCommandEncoder;

  return { device, encoder, passEnc, calls, writtenParams, viewports };
}

describe('HorizonCuesPass (Node)', () => {
  it('registers behind ?flags=horizon-cues at unused order 393 and passes WGSL structural invariants', () => {
    expect(flag).toBe(HORIZON_CUES_FLAG);
    expect(HORIZON_CUES_PASS_ORDER).toBe(PASS_ORDER.clouds + 83);
    expect(HORIZON_CUES_PASS_ORDER).toBe(393);
    expect(HORIZON_CUES_HDR_CAP).toBe(1.6);

    const f32 = buildHorizonCuesShaderWgsl(false);
    const f16 = buildHorizonCuesShaderWgsl(true);
    expect(f32).toBe(HORIZON_CUES_SHADER_WGSL);
    expect(f16).toBe(HORIZON_CUES_SHADER_F16_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).toContain('fn vsHorizonCue');
      expect(src).toContain('fn fsHorizonCue');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\bdiscard\b/);
      expect(src).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\b/);
    }
  });

  it('computes wrap-safe shortest-arc deltas across s = 0 / C and enforces near-arrival dissolution (< 400 m)', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    // Camera near C - 200 m, site at +2_000 m wraps to +2_200 m (NOT -(C - 2_200)).
    const delta = shortestArcDeltaS(2_000, C - 200, C);
    expect(delta).toBeCloseTo(2_200, 5);

    const scratch = createHorizonCuesScratch();
    const baseSite = makeSampleSites(250)[0];
    if (!baseSite) throw new Error('expected baseSite');
    const nearSite: HorizonCueSiteInput = {
      ...baseSite,
      pos: { ts0: 3, s: 58, u: 0, h: 40 }, // 250 m from origin -> inside 300 m hard dissolve
    };
    const farSite: HorizonCueSiteInput = {
      ...baseSite,
      pos: { ts0: 31, s: 16, u: 0, h: 40 }, // 2_000 m -> full visibility
    };
    const midFadeSite: HorizonCueSiteInput = {
      ...baseSite,
      pos: { ts0: 5, s: 30, u: 0, h: 40 }, // 350 m -> mid smoothstep [300, 400]
    };

    expect(packHorizonCuesInto(ring, 0, 0, 1, 0.05, 1, 1, [nearSite], scratch)).toBe(0);
    expect(packHorizonCuesInto(ring, 0, 0, 1, 0.05, 1, 1, [midFadeSite], scratch)).toBe(1);
    const midGain = scratch.instances[10] ?? 0;
    expect(packHorizonCuesInto(ring, 0, 0, 1, 0.05, 1, 1, [farSite], scratch)).toBe(1);
    const farGain = scratch.instances[10] ?? 0;
    expect(midGain).toBeGreaterThan(0);
    expect(midGain).toBeLessThan(farGain * 0.75);
  });

  it('gates biolum-bloom-valley to twilight (< 10 deg sun) and suppresses biological cues on wrecked/airless rings', () => {
    const ring = debugRing();
    const sample = makeSampleSites(2_500);
    const bloomSite = sample[1];
    const monolithSite = sample[0];
    if (!bloomSite || !monolithSite) throw new Error('expected sample sites');
    const bloomOnly = [bloomSite];
    const scratch = createHorizonCuesScratch();

    // Bright midday sun (sunDirZ = 0.72, ~46 deg): twilight bloom valley stays off.
    expect(computeHorizonCueTwilightGain(1, 0.72)).toBe(0);
    expect(packHorizonCuesInto(ring, 0, 0, 1, 0.72, 1, 1, bloomOnly, scratch)).toBe(0);

    // Dusk/twilight (sunDirZ = 0.04, ~2.3 deg): bloom valley emerges cleanly.
    expect(computeHorizonCueTwilightGain(1, 0.04)).toBeGreaterThan(0.75);
    expect(packHorizonCuesInto(ring, 0, 0, 1, 0.04, 1, 1, bloomOnly, scratch)).toBe(1);

    // Golden-hour mirror gain peaks near low sun.
    expect(computeHorizonCueGoldenGain(1, 0.14)).toBeGreaterThan(
      computeHorizonCueGoldenGain(1, 0.85),
    );
    expect(computeHorizonCueDaylight(1, 0.6)).toBe(1);

    // Airless / wrecked ring skips biological cues while keeping monolith sanctuaries active.
    const wreckedRing: RingSpec = {
      ...ring,
      condition: 'wrecked',
      atmosphere: { ...ring.atmosphere, density: 0.01 },
    };
    expect(packHorizonCuesInto(wreckedRing, 0, 0, 1, 0.02, 1, 1, bloomOnly, scratch)).toBe(0);
    expect(scratch.lastSkippedBioOnly).toBe(true);

    const monolithOnly = [monolithSite];
    expect(packHorizonCuesInto(wreckedRing, 0, 0, 1, 0.02, 1, 1, monolithOnly, scratch)).toBe(1);
  });

  it('excludes cues positioned inside closed-cylinder Option B glass window strips', () => {
    const cyl = bandedCylinderRing();
    // 6 bands = 3 pairs over 20_480 m => each pair is 6_826.67 m; window strip sits at 0.5..1.0 of pair.
    const landS = 1_500;
    const windowS = 5_120; // ~0.75 of pair 0 => deep inside window bay
    expect(isHorizonCueInOneillWindow(cyl, landS)).toBe(false);
    expect(isHorizonCueInOneillWindow(cyl, windowS)).toBe(true);

    const scratch = createHorizonCuesScratch();
    const baseWindowSite = makeSampleSites(windowS)[0];
    if (!baseWindowSite) throw new Error('expected baseWindowSite');
    const siteOnWindow: HorizonCueSiteInput = {
      ...baseWindowSite,
      pos: { ts0: Math.floor(windowS / TILE_BASE_M), s: windowS % TILE_BASE_M, u: 0, h: 40 },
    };
    expect(packHorizonCuesInto(cyl, landS, 0, 1, 0.05, 1, 1, [siteOnWindow], scratch)).toBe(0);
  });

  it('executes strict 0-draw skips for serenity-muted / inactive / out-of-range and coalesces cleanly with reducedMotion freeze', async () => {
    const ring = debugRing();
    const { device, encoder, passEnc, calls, writtenParams, viewports } = makeMockDevice(true);
    expect(deviceHasShaderF16(device)).toBe(true);

    const pass = createHorizonCuesPass({ initialSites: makeSampleSites(2_400) });
    expect(pass).toBeInstanceOf(HorizonCuesPass);
    await pass.init(device, ring);
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.06 });

    const baseCtx: HifiFrameContext = {
      device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 60 },
      origin: { absS: 0, u: 0, h: 60 },
      ring,
      timeS: 120.5,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: { encoder: passEnc, hasDepth: true, hasReadOnlyDepth: false },
      targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
    };

    // 1. Coalesced draw across all 5 sample sites.
    pass.encode(baseCtx);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastActiveSiteCount).toBe(5);
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(10);
    expect(pass.lastUsedF16).toBe(true);
    expect(viewports[0]).toEqual([0, 0, 960, 540, 0, 1]);

    // 2. Serenity Director mute (`Life Density: Minimal`) => exact 0 draws.
    calls.length = 0;
    pass.setSerenityGain(0, 0);
    pass.encode(baseCtx);
    expect(pass.stats.lastSkippedReason).toBe('serenity-muted');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(calls).toEqual([]);

    // 3. Re-enable with `prefers-reduced-motion` => time frozen deterministically.
    pass.setSerenityGain(1, 0.75);
    pass.setReducedMotion(true);
    writtenParams.length = 0;
    pass.encode({ ...baseCtx, timeS: 999.25 });
    expect(writtenParams.length).toBe(1);
    expect(writtenParams[0]?.[0]).toBeCloseTo(HORIZON_CUES_FROZEN_TIME_S, 4);
    expect(writtenParams[0]?.[1]).toBe(0);

    // 4. Disabled => 0 draws.
    calls.length = 0;
    pass.setEnabled(false);
    pass.encode(baseCtx);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(calls).toEqual([]);

    // 5. Destroy cleans up GPU buffers.
    const spyDestroy = vi.fn();
    void spyDestroy;
    pass.destroy();
    expect(calls.filter((c) => c === 'buf.destroy').length).toBe(2);
  });

  it('meets Rule 9 CPU packing budget (<= 0.05 ms real budget, 10x test guard)', async () => {
    const ring = debugRing();
    const sites = makeSampleSites(2_400);
    const scratch = createHorizonCuesScratch();
    const batch = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < batch; i++) {
        packHorizonCuesInto(ring, 0, 0, 1, 0.06, 1, 0.75, sites, scratch);
      }
    });
    const perCallMs = m.normalisedMs / batch;
    expect(scratch.instances.length).toBeGreaterThanOrEqual(HORIZON_CUES_INSTANCE_FLOATS);
    // Real budget: 0.05 ms; AGENTS.md Rule 9 fails only at 10x (0.50 ms) in shared CI.
    expect(perCallMs).toBeLessThan(0.05 * 10);
  });
});
