import { PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import * as localPassModule from './pass.ts';
import createCoastalSurfPass, {
  COASTAL_SURF_HDR_CAP,
  COASTAL_SURF_PASS_ORDER,
  COASTAL_SURF_SHADER_F16_WGSL,
  COASTAL_SURF_SHADER_WGSL,
  type CoastalSurfPass,
  composeCoastalSurfWgsl,
  deviceHasShaderF16,
  flag,
} from './pass.ts';
import {
  COASTAL_SURF_INSTANCE_FLOATS,
  COASTAL_SURF_MAX_ALT_M,
  COASTAL_SURF_MIN_AIR_DENSITY,
  type CoastalHeightSampler,
  type CoastalSurfSkipReason,
  coastalSurfOneillBandPairCount,
  createCoastalSurfScratch,
  isCoastalSurfPosInOneillWindow,
  isInOneillWindowExclusion,
  packCoastalSurfInto,
} from './placement.ts';

function makeMockGpuHarness() {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let beginPassCalls = 0;
  const fakeDevice = {
    features: { has: (f: string) => f === 'shader-f16' },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: () => ({ destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    opts: { s?: number; u?: number; h?: number; timeS?: number; sharedHasDepth?: boolean } = {},
  ) =>
    ({
      view: {
        ts0: 0,
        s: opts.s ?? 0,
        u: opts.u ?? 0,
        h: opts.h ?? 45,
        yaw: 0,
        pitch: -0.25,
        fovRad: 1.15,
      },
      timeS: opts.timeS ?? 12,
      width: 1920,
      height: 1080,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              drawCalls++;
            },
            end: () => {},
          };
        },
      },
      sharedColorPass: opts.sharedHasDepth
        ? {
            hasDepth: true,
            hasReadOnlyDepth: false,
            encoder: {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {
                drawCalls++;
              },
            },
          }
        : undefined,
    }) as unknown as Parameters<CoastalSurfPass['encode']>[0];

  return {
    fakeDevice,
    makeCtx,
    getCounts: () => ({ writeBufferCalls, drawCalls, beginPassCalls }),
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      beginPassCalls = 0;
    },
  };
}

describe('CoastalSurfPass (Node unit)', () => {
  it('auto-discovers behind ?flags=coastal-surf at order 284 after water and before atmosphere', () => {
    const all = [{ id: 'coastal-surf', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'coastal-surf');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(COASTAL_SURF_PASS_ORDER).toBe(PASS_ORDER.water + 4);
    expect(COASTAL_SURF_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(COASTAL_SURF_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'coastal-surf')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'coastal-surf')).toBe(true);
  });

  it('detects dynamic shorelines across beaches, steep fjords, and seams; caches probes; excludes Option B window strips; and freezes reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const scratch = createCoastalSurfScratch();
    const res = {
      skip: false,
      reason: 'ok' as CoastalSurfSkipReason,
      instanceCount: 0,
      anchorCount: 0,
      cacheHit: false,
    };

    // Sloping shoreline at u = 0: water for u < 0, land for u > 0.
    const gentleBeach: CoastalHeightSampler = (_r, _ts0, _s, u) => u * 0.08;
    const steepFjord: CoastalHeightSampler = (_r, _ts0, _s, u) => u * 0.42;
    const dryInland: CoastalHeightSampler = () => 65;
    const deepOcean: CoastalHeightSampler = () => -80;

    // 1. Dry inland & deep open ocean fast-skip with 0 instances.
    packCoastalSurfInto(
      ring,
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      dryInland,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-coastline');

    packCoastalSurfInto(
      ring,
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      deepOcean,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-coastline');

    // 2. Airless, wrecked, dry-world, and high-altitude fast-skips.
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: COASTAL_SURF_MIN_AIR_DENSITY },
    };
    packCoastalSurfInto(
      vacuumRing,
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.reason).toBe('vacuum');

    packCoastalSurfInto(
      { ...ring, condition: 'wrecked' },
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.reason).toBe('wrecked');

    packCoastalSurfInto(
      { ...ring, oceanFraction: 0 },
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.reason).toBe('dry-world');

    packCoastalSurfInto(
      ring,
      { ts0: 0, s: 0, u: 0, h: COASTAL_SURF_MAX_ALT_M + 10, yaw: 0, pitch: -0.5, fovRad: 1.15 },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.reason).toBe('high-altitude');

    // 3. Gentle beach near s = C - 10 seam wraps cleanly and hits probe cache on repeat frames!
    packCoastalSurfInto(
      ring,
      { ts0: 0, s: C - 10, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      true,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');
    expect(res.cacheHit).toBe(false);
    expect(res.anchorCount).toBeGreaterThan(6);
    expect(res.instanceCount).toBeGreaterThan(0);
    expect(res.instanceCount).toBeLessThanOrEqual(res.anchorCount * 2);
    expect(res.instanceCount % 2).toBe(0);
    const gentleWaveWidth = scratch.instances[6] ?? 0;
    const gentleSprayH = scratch.instances[8] ?? 0;

    // Exact 0-byte reducedMotion animation & instance freeze + probe cache hit on advancing timeS in same cell!
    const uInfoSnap = new Uint8Array(scratch.uniforms.buffer.slice(0, 16));
    const iSnap = new Uint8Array(
      scratch.instances.buffer.slice(0, res.instanceCount * COASTAL_SURF_INSTANCE_FLOATS * 4),
    );
    packCoastalSurfInto(
      ring,
      { ts0: 0, s: C - 10, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      999.5,
      true,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.cacheHit).toBe(true);
    expect(scratch.uniforms[1]).toBe(0);
    expect(scratch.uniforms[2]).toBe(1);
    expect(new Uint8Array(scratch.uniforms.buffer, 0, 16)).toEqual(uInfoSnap);
    expect(
      new Uint8Array(
        scratch.instances.buffer.slice(0, res.instanceCount * COASTAL_SURF_INSTANCE_FLOATS * 4),
      ),
    ).toEqual(iSnap);

    // 4. Steep fjord shore produces taller spray plumes & tighter breaking swash than gentle sandy beach!
    packCoastalSurfInto(
      ring,
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      steepFjord,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(false);
    const fjordWaveWidth = scratch.instances[6] ?? 0;
    const fjordSprayH = scratch.instances[8] ?? 0;
    expect(fjordSprayH).toBeGreaterThan(gentleSprayH);
    expect(fjordWaveWidth).toBeLessThan(gentleWaveWidth);

    // 5. O'Neill Option B (`ends: 'caps', bands: 6`): strictly excludes window strips!
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };
    const windowCenterS = oneillBanded.circumferenceM * 0.25; // Window Strip 0 center (phase = 0.75)
    const landCenterS = oneillBanded.circumferenceM * (1 / 12); // Land Strip 0 center (phase = 0.25)
    expect(
      isInOneillWindowExclusion(oneillBanded, windowCenterS, oneillBanded.circumferenceM),
    ).toBe(true);
    expect(isInOneillWindowExclusion(oneillBanded, landCenterS, oneillBanded.circumferenceM)).toBe(
      false,
    );

    // Even with a coastline running straight through the window strip, zero anchors are placed!
    packCoastalSurfInto(
      oneillBanded,
      {
        ts0: Math.floor(windowCenterS / TILE_BASE_M),
        s: windowCenterS % TILE_BASE_M,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: -0.2,
        fovRad: 1.15,
      },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-coastline');
    expect(res.anchorCount).toBe(0);

    // On Land Strip 0 center, coastal surf packs cleanly!
    packCoastalSurfInto(
      oneillBanded,
      {
        ts0: Math.floor(landCenterS / TILE_BASE_M),
        s: landCenterS % TILE_BASE_M,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: -0.2,
        fovRad: 1.15,
      },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(res.anchorCount).toBeGreaterThan(4);
  });

  it('fast-skips with 0 GPU work, coalesces into sharedColorPass, supports shader-f16, and audits WGSL', async () => {
    const f16Wgsl = composeCoastalSurfWgsl(true);
    expect(COASTAL_SURF_SHADER_WGSL).toContain('fn vs(');
    expect(COASTAL_SURF_SHADER_WGSL).toContain('fn fs(');
    expect(COASTAL_SURF_SHADER_WGSL).toContain('cylinderCamRelPos');
    expect(f16Wgsl).toContain('enable f16;');
    expect(COASTAL_SURF_SHADER_WGSL).not.toContain('pow(');
    expect(f16Wgsl).not.toContain('pow(');
    expect(COASTAL_SURF_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);

    const pass = createCoastalSurfPass() as CoastalSurfPass;
    pass.encode({} as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = debugRing();
    const harness = makeMockGpuHarness();
    await pass.init(harness.fakeDevice, ring);
    expect(pass.useF16).toBe(true);

    // Dry inland -> 0 GPU work.
    pass.setHeightSampler(() => 50);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('no-coastline');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Active shoreline + sharedColorPass.hasDepth -> coalesces with 0 extra render passes.
    pass.setHeightSampler((_r, _ts0, _s, u) => u * 0.12);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBeGreaterThan(0);
    expect(harness.getCounts().drawCalls).toBe(1);
    expect(harness.getCounts().beginPassCalls).toBe(0);

    // Inactive -> 0 GPU work.
    harness.resetCounts();
    pass.setActive(false);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('inactive');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Lifecycle & mid-init destroy cancellation.
    pass.destroy();
    pass.destroy();

    let triggerResolve: () => void = () => {};
    const slowDevice = {
      features: { has: () => false },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolve = () => resolve({});
        }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    triggerResolve();
    await initPromise;
    pass.encode(harness.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('defaults to syntheticHeightRaw so live coastlines emit > 0 anchors and rejects NaN depth samples (#2757)', async () => {
    const ring = debugRing();
    // Real h = 0 ocean-shoreline coordinate on debugRing() under syntheticHeightRaw (negative basin -> positive shore).
    const shoreS = 37_376;
    const shoreU = -12_288;
    const shoreTs0 = Math.floor(shoreS / TILE_BASE_M);
    const shoreLocalS = shoreS - shoreTs0 * TILE_BASE_M;
    expect(syntheticHeightRaw(ring, shoreTs0, shoreLocalS, shoreU)).toBeLessThan(-0.5);
    expect(syntheticHeightRaw(ring, shoreTs0, shoreLocalS, shoreU + 48)).toBeGreaterThan(0.5);

    // 1. Direct packCoastalSurfInto with undefined sampler defaults to syntheticHeightRaw -> > 0 anchors!
    const scratch = createCoastalSurfScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as CoastalSurfSkipReason,
      instanceCount: 0,
      anchorCount: 0,
      cacheHit: false,
    };
    packCoastalSurfInto(
      ring,
      { ts0: shoreTs0, s: shoreLocalS, u: shoreU, h: 45, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      12,
      false,
      undefined,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');
    expect(res.anchorCount).toBeGreaterThan(0);
    expect(res.instanceCount).toBeGreaterThan(0);

    // 2. CoastalSurfPass default constructor & setHeightSampler(null) fallback both emit real shoreline draws.
    const pass = createCoastalSurfPass() as CoastalSurfPass;
    const harness = makeMockGpuHarness();
    await pass.init(harness.fakeDevice, ring);
    pass.encode(harness.makeCtx({ s: shoreS, u: shoreU, h: 45, sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastAnchorCount).toBeGreaterThan(0);
    expect(pass.lastDrawCalls).toBe(1);

    pass.setHeightSampler(() => 50);
    pass.encode(harness.makeCtx({ s: shoreS, u: shoreU, h: 45, sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('no-coastline');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setHeightSampler(null);
    pass.encode(harness.makeCtx({ s: shoreS, u: shoreU, h: 45, sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastAnchorCount).toBeGreaterThan(0);
    expect(pass.lastDrawCalls).toBe(1);
    pass.destroy();

    // 3. Non-finite (NaN / +/-Infinity) neighbor heights never fabricate fake shoreline anchors.
    const nanCardinalSampler: CoastalHeightSampler = (_r, _ts0, _s, u) =>
      Math.abs(u) > 20 ? Number.NaN : 6;
    packCoastalSurfInto(
      ring,
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      -5,
      false,
      nanCardinalSampler,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-coastline');
    expect(res.anchorCount).toBe(0);
  });

  it('applies scaled 5-arg applySharedColorViewport on both coalesced & standalone paths and guards missing beginRenderPass', async () => {
    const ring = debugRing();
    const harness = makeMockGpuHarness();
    const pass = createCoastalSurfPass() as CoastalSurfPass;
    pass.setHeightSampler((_r, _ts0, _s, u) => u * 0.12);
    await pass.init(harness.fakeDevice, ring);

    const standaloneViewports: Array<[number, number, number, number, number, number]> = [];
    const standaloneScissors: Array<[number, number, number, number]> = [];
    const baseCtx = harness.makeCtx({ sharedHasDepth: false });
    pass.encode({
      ...baseCtx,
      targets: { internalWidth: 960, internalHeight: 540 },
      encoder: {
        beginRenderPass: () => ({
          setViewport: (x: number, y: number, w: number, h: number, minD: number, maxD: number) =>
            standaloneViewports.push([x, y, w, h, minD, maxD]),
          setScissorRect: (x: number, y: number, w: number, h: number) =>
            standaloneScissors.push([x, y, w, h]),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      },
    } as unknown as Parameters<CoastalSurfPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(standaloneViewports[0]).toEqual([0, 0, 960, 540, 0, 1]);
    expect(standaloneScissors[0]).toEqual([0, 0, 960, 540]);

    harness.resetCounts();
    pass.encode({
      ...baseCtx,
      encoder: {},
    } as unknown as Parameters<CoastalSurfPass['encode']>[0]);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(harness.getCounts().writeBufferCalls).toBe(0);

    pass.destroy();
  });

  it('pins WGSL f16/f32 HDR cap, zero pow/derivatives/meta, ordered smoothstep, defaulted Option B 3L+3W, and throwing rp.end() cleanup', async () => {
    expect(COASTAL_SURF_SHADER_F16_WGSL).toBe(composeCoastalSurfWgsl(true));
    expect(COASTAL_SURF_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(COASTAL_SURF_SHADER_WGSL.startsWith('enable f16;')).toBe(false);

    for (const wgsl of [COASTAL_SURF_SHADER_WGSL, COASTAL_SURF_SHADER_F16_WGSL]) {
      const code = wgsl.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain(`const CS_HDR_CAP: f32 = ${COASTAL_SURF_HDR_CAP};`);
      expect(code).toContain('fn csClampHdr(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\s*:/);

      const smoothsteps = [
        ...code.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(8);
      for (const match of smoothsteps) {
        expect(Number(match[1])).toBeLessThan(Number(match[2]));
      }
    }

    // Defaulted O'Neill Option B normalization (even 6, odd 3, omitted bands on oneill-banded-v1 -> 3; Option A & open -> 0).
    const openRing = debugRing();
    const optionA: RingSpec = {
      ...openRing,
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      circumferenceM: 24_000,
    };
    const optionBOdd: RingSpec = {
      ...openRing,
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_000,
    };
    const optionBDefaulted: RingSpec = {
      ...openRing,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_000,
    };

    expect(coastalSurfOneillBandPairCount(openRing)).toBe(0);
    expect(coastalSurfOneillBandPairCount(optionA)).toBe(0);
    expect(coastalSurfOneillBandPairCount(optionBOdd)).toBe(3);
    expect(coastalSurfOneillBandPairCount(optionBDefaulted)).toBe(3);

    // Multi-tile absS(pos) check across tile-seam wrap.
    const windowAbsS = 6_000 + 24_000 * 9;
    const windowTs0 = Math.floor(windowAbsS / TILE_BASE_M);
    const windowPos = { ts0: windowTs0, s: windowAbsS - windowTs0 * TILE_BASE_M, u: 0, h: 35 };
    const landAbsS = 2_000 + 24_000 * 9;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landPos = { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 35 };

    expect(isCoastalSurfPosInOneillWindow(optionBDefaulted, windowPos)).toBe(true);
    expect(isCoastalSurfPosInOneillWindow(optionBDefaulted, landPos)).toBe(false);
    expect(isCoastalSurfPosInOneillWindow(optionA, windowPos)).toBe(false);

    // Defaulted Option B omits surf anchors over glass window strips cleanly.
    const scratch = createCoastalSurfScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as CoastalSurfSkipReason,
      instanceCount: 0,
      anchorCount: 0,
      cacheHit: false,
    };
    const gentleBeach: CoastalHeightSampler = (_r, _ts0, _s, u) => u * 0.1;
    packCoastalSurfInto(
      optionBDefaulted,
      { ...windowPos, yaw: 0, pitch: -0.2, fovRad: 1.15 },
      10,
      false,
      gentleBeach,
      null,
      scratch,
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.anchorCount).toBe(0);

    // usingF16 / lastUsedF16 lifecycle + throwing rp.end() nested finally view cleanup.
    const harness = makeMockGpuHarness();
    expect(deviceHasShaderF16(harness.fakeDevice)).toBe(true);
    const pass = createCoastalSurfPass({
      reducedMotion: true,
      heightSampler: gentleBeach,
    }) as CoastalSurfPass;
    expect(pass.reducedMotion).toBe(true);
    await pass.init(harness.fakeDevice, openRing);
    expect(pass.usingF16).toBe(true);
    expect(pass.useF16).toBe(true);

    let capturedDesc: GPURenderPassDescriptor | null = null;
    const baseCtx = harness.makeCtx({ sharedHasDepth: false });
    expect(() =>
      pass.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end: () => {
                throw new Error('simulated rp.end throw');
              },
            };
          },
        },
      } as unknown as Parameters<CoastalSurfPass['encode']>[0]),
    ).toThrow('simulated rp.end throw');
    const descObj = capturedDesc as GPURenderPassDescriptor | null;
    const colorAtts = descObj?.colorAttachments as Array<{ view?: unknown }> | undefined;
    expect(colorAtts?.[0]?.view).toBeUndefined();
    expect(
      (descObj?.depthStencilAttachment as { view?: unknown } | undefined)?.view,
    ).toBeUndefined();

    // Normal coalesced draw sets lastUsedF16 === true; destroy() resets both.
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastUsedF16).toBe(true);

    // Steady-state encode skips redundant uniform + instance writeBuffer calls.
    harness.resetCounts();
    pass.encode(harness.makeCtx({ timeS: 12, sharedHasDepth: true }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(harness.getCounts().writeBufferCalls).toBe(0);

    // Changing timeS skips redundant storageBuffer upload when shoreline instances are unchanged.
    pass.setReducedMotion(false);
    pass.encode(harness.makeCtx({ timeS: 100, sharedHasDepth: true }));
    expect(harness.getCounts().writeBufferCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(48);

    // Unusable layout / missing standalone encoder returns before writeBuffer.
    harness.resetCounts();
    const noEncCtx = harness.makeCtx({ timeS: 200, sharedHasDepth: false });
    (noEncCtx as { encoder: unknown }).encoder = {};
    pass.encode(noEncCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(harness.getCounts().writeBufferCalls).toBe(0);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.useF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
