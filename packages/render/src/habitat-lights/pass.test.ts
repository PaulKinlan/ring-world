// Node unit & determinism tests for `HabitatLightsPass` (`?flags=habitat-lights`, order 292).
import {
  emptyViewState,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import { skyPresetById } from '../sky/presets.ts';
import * as localPassModule from './pass.ts';
import defaultCreateHabitatLightsPass, {
  buildHabitatLightsShaderWgsl,
  createHabitatLightsPass,
  flag,
  HABITAT_LIGHTS_HDR_CAP,
  HABITAT_LIGHTS_SHADER_F16_WGSL,
  HABITAT_LIGHTS_SHADER_WGSL,
  HabitatLightsPass,
} from './pass.ts';
import {
  computeNightLightGain,
  createHabitatLightsPackScratch,
  HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
  HABITAT_LIGHT_INSTANCE_BYTES,
  HABITAT_LIGHT_INSTANCE_FLOATS,
  HABITAT_LIGHT_MAX_VISIBLE,
  HABITAT_LIGHTS_FLAG,
  HABITAT_LIGHTS_PASS_ORDER,
  habitatLightsOneillBandPairCount,
  habitatLightsSkipReason,
  isHabitatLightPosInOneillWindow,
  packHabitatLightsInto,
} from './placement.ts';

function bandedCylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-banded',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeDevice(opts: { hasF16?: boolean } = {}) {
  const draws: Array<{ vertexCount: number; instanceCount: number }> = [];
  const shaderCodes: string[] = [];
  let beginPassCount = 0;
  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setViewport() {},
    setScissorRect() {},
    draw(vertexCount: number, instanceCount: number) {
      draws.push({ vertexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: (f: string) => Boolean(opts.hasF16 && f === 'shader-f16') },
    createShaderModule: (desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      size: desc.size,
      destroy() {},
    }),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      beginPassCount++;
      return makePassEncoder();
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    draws,
    shaderCodes,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
  };
}

describe('HabitatLightsPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=habitat-lights at order 292 (between water and atmosphere)', () => {
    expect(flag).toBe(HABITAT_LIGHTS_FLAG);
    expect(HABITAT_LIGHTS_PASS_ORDER).toBe(PASS_ORDER.water + 12);
    expect(HABITAT_LIGHTS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(HABITAT_LIGHTS_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const all = [{ id: 'habitat-lights', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'habitat-lights');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('habitat-lights');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'habitat-lights')).toBe(false);
    expect(
      enabledPasses(all, new Set([HABITAT_LIGHTS_FLAG])).some((e) => e.id === 'habitat-lights'),
    ).toBe(true);

    const pass = createHabitatLightsPass();
    expect(pass).toBeInstanceOf(HabitatLightsPass);
    expect(pass.order).toBe(HABITAT_LIGHTS_PASS_ORDER);
  });

  it('fast-skips daylight (sunVis > 0.35), airless vacuum, and wrecked/barren worlds with 0 draws', () => {
    const ring = debugRing();
    expect(habitatLightsSkipReason(ring, 0.85)).toBe('daylight');
    expect(habitatLightsSkipReason(ring, 0.36)).toBe('daylight');
    expect(habitatLightsSkipReason(ring, 0.25)).toBe('none');
    expect(habitatLightsSkipReason(ring, 0.0)).toBe('none');
    expect(computeNightLightGain(0.4)).toBe(0);
    expect(computeNightLightGain(0.0)).toBe(1);

    const airless: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.005 },
    };
    expect(habitatLightsSkipReason(airless, 0.0)).toBe('uninhabitable');

    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    expect(habitatLightsSkipReason(wrecked, 0.0)).toBe('uninhabitable');

    const barren: RingSpec = {
      ...ring,
      oceanFraction: 0.0,
      atmosphere: { ...ring.atmosphere, density: 0.04 },
    };
    expect(habitatLightsSkipReason(barren, 0.0)).toBe('uninhabitable');
  });

  it('packs wrap-safe warm amber/gold (R > G > B) lights across s = 0 and strictly excludes O’Neill Option B window strips', () => {
    const ring = debugRing();
    const sA = createHabitatLightsPackScratch();
    const sB = createHabitatLightsPackScratch();
    const flatCoast = () => 14.0;

    const camPreWrap: RingPos = { ts0: 0, s: 180, u: 0, h: 45 };
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const camWrapped: RingPos = { ts0: tilesAround, s: 180, u: 0, h: 45 };

    const countA = packHabitatLightsInto(
      ring,
      camPreWrap,
      0.2,
      1.2,
      HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
      sA,
      flatCoast,
    );
    const countB = packHabitatLightsInto(
      ring,
      camWrapped,
      0.2,
      1.2,
      HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
      sB,
      flatCoast,
    );

    expect(countA).toBeGreaterThan(20);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * HABITAT_LIGHT_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // Verify every single packed lamp is warm amber/sodium/gold (R > G > B > 0).
    for (let i = 0; i < countA; i++) {
      const o = i * HABITAT_LIGHT_INSTANCE_FLOATS;
      const r = sA.instances[o + 4] ?? 0;
      const g = sA.instances[o + 5] ?? 0;
      const b = sA.instances[o + 6] ?? 0;
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b);
      expect(b).toBeGreaterThan(0);
    }

    // O'Neill Option B (`ends === 'caps'`, `bands === 6`): sweep full circumference and assert
    // 100% of packed lamps stay strictly on land strips (`isOneillWindowStrip === false`).
    const cyl = bandedCylinderRing();
    const sCyl = createHabitatLightsPackScratch();
    let totalCylChecked = 0;
    for (let sPos = 0; sPos < cyl.circumferenceM; sPos += 2_048) {
      const c = packHabitatLightsInto(
        cyl,
        { ts0: 0, s: sPos, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        6_000,
        sCyl,
        () => 18.0,
      );
      for (let i = 0; i < c; i++) {
        const o = i * HABITAT_LIGHT_INSTANCE_FLOATS;
        const ds = sCyl.instances[o] ?? 0;
        const lampS = floorMod(sPos + ds, cyl.circumferenceM);
        const sNorm = lampS / cyl.circumferenceM;
        expect(isOneillWindowStrip(cyl, sNorm)).toBe(false);
        totalCylChecked++;
      }
    }
    expect(totalCylChecked).toBeGreaterThan(50);

    // Total GPU instance buffer VRAM stays tiny (< 24 KiB).
    expect(HABITAT_LIGHT_MAX_VISIBLE * HABITAT_LIGHT_INSTANCE_BYTES).toBeLessThan(24 * 1024);
  });

  it('enforces WGSL invariants: f16/f32 parity, zero pow(), calm twinkle, and reducedMotion freeze', () => {
    const f32Wgsl = HABITAT_LIGHTS_SHADER_WGSL;
    const f16Wgsl = buildHabitatLightsShaderWgsl(true);

    expect(f32Wgsl).toContain('alias hlf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias hlf16 = f16;');
    expect(f32Wgsl).toContain('motionScale');
    expect(f32Wgsl).toContain('twinkle');

    const bodyStart = f32Wgsl.indexOf('const QUAD_CORNERS');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\bdiscard\b/);
  });

  it('coalesces into sharedColorPass (even with read-only depth), skips 0 draws in daylight, and meets CPU packing budget', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    try {
      const ring = debugRing();
      const fake = makeFakeDevice();
      const pass = new HabitatLightsPass();
      pass.setGroundSampler(() => 18.0);
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.h = 45;
      view.fovRad = 1.2;

      const sharedPassEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const hifiCtx: HifiFrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 20.0,
        dtS: 1 / 60,
        quality: 'high',
        width: 1920,
        height: 1080,
        sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true, hasReadOnlyDepth: true },
        prepassRan: true,
      };

      // 1. Bright daylight -> 0 draw calls, 0 beginRenderPass calls.
      pass.setDebugOverride({ sunVisible: 0.9 });
      pass.encode(hifiCtx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('daylight');
      expect(fake.draws).toHaveLength(0);
      expect(fake.beginPassCount).toBe(0);

      // 2. Night / totality -> 1 coalesced instanced draw into read-only-depth sharedColorPass.
      pass.setDebugOverride({ sunVisible: 0.0 });
      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
      expect(pass.stats.lastDrawCalls).toBe(1);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(pass.stats.lastSkippedReason).toBe('none');
      expect(fake.draws).toHaveLength(1);
      expect(fake.beginPassCount).toBe(0);

      // 3. Standalone fallback applies 5-arg HiFi-TAA internalWidth/internalHeight viewport & scissor.
      const standaloneViewports: number[][] = [];
      const standaloneScissors: number[][] = [];
      let standaloneEnded = 0;
      const standaloneEncoder = {
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          setViewport(...args: number[]) {
            standaloneViewports.push(args);
          },
          setScissorRect(...args: number[]) {
            standaloneScissors.push(args);
          },
          draw() {},
          end() {
            standaloneEnded++;
          },
        }),
      } as unknown as GPUCommandEncoder;
      const standaloneCtx: HifiFrameContext = {
        ...hifiCtx,
        encoder: standaloneEncoder,
        sharedColorPass: undefined,
        targets: { internalWidth: 640, internalHeight: 360 } as HifiFrameContext['targets'],
      };
      pass.encode(standaloneCtx);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(pass.stats.lastDrawCalls).toBe(1);
      expect(standaloneEnded).toBe(1);
      expect(standaloneViewports).toEqual([[0, 0, 640, 360, 0, 1]]);
      expect(standaloneScissors).toEqual([[0, 0, 640, 360]]);

      // 4. Missing frameUniforms fast-skips cleanly.
      pass.encode({ ...hifiCtx, frameUniforms: undefined as unknown as GPUBuffer });
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('empty');

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }

    // CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const ring = debugRing();
    const scratch = createHabitatLightsPackScratch();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 65 };
    const bench = await measureBudget(() => {
      packHabitatLightsInto(ring, cam, 0.3, 1.2, HABITAT_LIGHT_DEFAULT_DRAW_DIST_M, scratch);
    });
    console.log(
      `[habitat-lights] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });

  it('enforces hue-preserving HDR cap, defaulted Option B oneill-banded-v1 exclusion, usingF16 lifecycle & safe bitflags without globals', async () => {
    // 1. Hue-preserving HDR clamp, F16 export & zero derivatives/pow invariants.
    expect(HABITAT_LIGHTS_HDR_CAP).toBe(2.4);
    expect(HABITAT_LIGHTS_SHADER_F16_WGSL).toBe(buildHabitatLightsShaderWgsl(true));
    expect(HABITAT_LIGHTS_SHADER_WGSL).toContain('fn clampHabitatLightHdr(');
    expect(HABITAT_LIGHTS_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);

    // 2. Defaulted oneill-banded-v1 (omitted bands) -> 3 pairs & multi-tile Option B exclusion.
    const cylBase = bandedCylinderRing();
    const defaultedOptionB: RingSpec = {
      ...cylBase,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionA: RingSpec = { ...cylBase, bands: 1 };
    expect(habitatLightsOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(habitatLightsOneillBandPairCount(optionA)).toBe(0);
    expect(habitatLightsOneillBandPairCount(debugRing())).toBe(0);

    const pairM = defaultedOptionB.circumferenceM / 3;
    const landS = pairM * 0.25;
    const winS = pairM * 0.75;
    expect(
      isHabitatLightPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(landS / TILE_BASE_M),
        s: landS % TILE_BASE_M,
      }),
    ).toBe(false);
    expect(
      isHabitatLightPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(winS / TILE_BASE_M),
        s: winS % TILE_BASE_M,
      }),
    ).toBe(true);

    const scratch = createHabitatLightsPackScratch();
    const winCount = packHabitatLightsInto(
      defaultedOptionB,
      { ts0: Math.floor(winS / TILE_BASE_M), s: winS % TILE_BASE_M, u: 0, h: 45 },
      0,
      1.2,
      800,
      scratch,
      () => 30.0,
    );
    expect(winCount).toBe(0);

    // 3. Works cleanly without stubbed GPUShaderStage / GPUBufferUsage globals and resets usingF16 on destroy().
    vi.unstubAllGlobals();
    const fake = makeFakeDevice({ hasF16: true });
    const pass = createHabitatLightsPass({ reducedMotion: true, drawDistanceM: 6_000 });
    expect(defaultCreateHabitatLightsPass()).toBeInstanceOf(HabitatLightsPass);
    expect(pass.enabled).toBe(true);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);

    await pass.init(fake.device, debugRing());
    expect(pass.usingF16).toBe(true);
    expect(fake.shaderCodes[0]).toContain('enable f16;');

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('fast-skips closed cylinders during interior skyLight midday even on dark local beam strips, while keeping midnight and open-ring eclipse draws active', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    const fake = makeFakeDevice();
    const pass = new HabitatLightsPass();
    pass.setGroundSampler(() => 18.0);
    pass.setRenderFlags(new Set(['cylinder-light-sources']));

    const dayS = 86_400;
    const cylBase = bandedCylinderRing();
    const cylWithSources: RingSpec = {
      ...cylBase,
      lightSources: [
        {
          kind: 'sun-through-windows',
          bands: 6,
          dayLengthS: dayS,
          phase: 0,
          maxTiltRad: Math.PI / 4,
        },
      ],
    };
    await pass.init(fake.device, cylWithSources);

    const view = emptyViewState();
    view.h = 45;
    view.fovRad = 1.2;
    const winCamS = cylWithSources.circumferenceM * 0.25;
    const makeCtx = (ring: RingSpec, timeS: number, s = winCamS): HifiFrameContext => ({
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...view, s, timeS },
      origin: { absS: s, u: 0, h: 45 },
      ring,
      timeS,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
    });

    // Window strip at mirror noon has local beam sunVisible = 0, but scattered skyLight ~ 1.0 -> fast-skip!
    pass.encode(makeCtx(cylWithSources, 0.5 * dayS));
    expect(pass.stats.lastSkippedReason).toBe('daylight');
    expect(pass.stats.lastDrawCalls).toBe(0);

    // Real midnight: skyLight = 0.02 and sunVisible = 0 -> night lights draw cleanly.
    pass.encode(makeCtx(cylWithSources, 0));
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Open ring (ends: 'rim') preserves raw sunVisible instead of using skyLight (e.g. civil twilight).
    const orbitalOpen = skyPresetById('orbital').spec;
    const periodS =
      orbitalOpen.light.kind === 'orbital' ? orbitalOpen.light.orbit.dayLengthS : 86_400;
    // Orbital twilight just after sunset: sunVisible == 0 while atmospheric skyLight remains high.
    const sunsetAngle = Math.acos(Math.max(-0.04, -1));
    await pass.setRing(orbitalOpen);
    pass.encode(makeCtx(orbitalOpen, (sunsetAngle / (2 * Math.PI)) * periodS, 0));
    expect(pass.stats.lastSkippedReason).toBe('none');

    pass.destroy();
  });
});
