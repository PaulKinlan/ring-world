// Node unit & contract tests for `?flags=upper-sprites`
// (Nocturnal Mesospheric Red Sprites & Blue Jets, unused order 398 = PASS_ORDER.clouds + 88).
import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createUpperSpritesScratch,
  packUpperSpritesInto,
  upperSpritesOneillBandPairCount,
  upperSpritesWindowMask,
  wrapUpperSpritesAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildUpperSpritesShaderWgsl,
  createUpperSpritesPass,
  flag,
  UPPER_SPRITES_SHADER_F16_WGSL,
  UPPER_SPRITES_SHADER_WGSL,
} from './pass.ts';
import {
  UPPER_SPRITES_FLAG,
  UPPER_SPRITES_MAX_CYCLE_HZ,
  UPPER_SPRITES_MAX_HDR,
  UPPER_SPRITES_MAX_SUN_ELEV_RAD,
  UPPER_SPRITES_PASS_ORDER,
  UPPER_SPRITES_UNIFORM_BYTES,
  UPPER_SPRITES_UNIFORM_FLOATS,
  UPPER_SPRITES_VACUUM_DENSITY,
} from './types.ts';

function openRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    ...overrides,
  };
}

function optionBRingSpec(bands: number): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261209n,
    ends: 'caps',
    bands,
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

function optionARingSpec(): RingSpec {
  return optionBRingSpec(1);
}

function nightView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 60,
    yaw: 0,
    pitch: 0.22,
    fovRad: 0.72,
    timeS: 100,
    ...overrides,
  } as ViewState;
}

function stripLineComments(wgsl: string): string {
  return wgsl.replace(/\/\/[^\n]*/g, '');
}

describe('UpperSpritesPass (Node contract, ?flags=upper-sprites)', () => {
  it('auto-discovers behind ?flags=upper-sprites at unused order 398 and stays off by default', () => {
    const discovered = [{ id: 'upper-sprites', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((p) => p.id === 'upper-sprites');
    expect(entry).toBeDefined();
    expect(flag).toBe(UPPER_SPRITES_FLAG);
    expect(entry?.module.flag).toBe('upper-sprites');

    const pass = createUpperSpritesPass();
    expect(pass.name).toBe('upper-sprites');
    expect(pass.order).toBe(UPPER_SPRITES_PASS_ORDER);
    expect(pass.order).toBe(398);

    const defaultIds = enabledPasses(discovered, new Set()).map((p) => p.id);
    expect(defaultIds).not.toContain('upper-sprites');

    const flaggedIds = enabledPasses(discovered, new Set(['upper-sprites'])).map((p) => p.id);
    expect(flaggedIds).toContain('upper-sprites');

    // Verify order 398 is strictly unique among all enabled passes with upper-sprites enabled.
    const allWithFlag = enabledPasses(discovered, new Set(['upper-sprites']));
    const sameOrder = allWithFlag.filter(
      (p) => p.module.default().order === UPPER_SPRITES_PASS_ORDER,
    );
    expect(sameOrder.map((p) => p.id)).toEqual(['upper-sprites']);
  });

  it('enforces all strict 0-draw skip gates (option-a, wrecked, vacuum, daylight, disabled, zero-viewport, invalid-view, uninitialized)', () => {
    const scratch = createUpperSpritesScratch();
    const out = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);
    const view = nightView();

    // Active nocturnal open-ring
    const active = packUpperSpritesInto(
      openRingSpec(),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.25, stormAzimuthRad: 0 },
      scratch,
      out,
      false,
    );
    expect(active.active).toBe(true);
    expect(active.reason).toBe('active');
    expect(active.mode).toBe('open-ring');
    expect(active.bandPairs).toBe(0);
    expect(out[15]).toBeCloseTo(UPPER_SPRITES_MAX_HDR, 5);
    expect(UPPER_SPRITES_MAX_HDR).toBeLessThanOrEqual(0.26);
    expect(UPPER_SPRITES_MAX_CYCLE_HZ).toBeLessThanOrEqual(0.22);
    expect(UPPER_SPRITES_UNIFORM_BYTES).toBe(144);

    // Uninitialized
    expect(
      packUpperSpritesInto(null, view, 100, 1920, 1080, false, null, scratch, out, false).reason,
    ).toBe('uninitialized');

    // Option A closed cylinder
    expect(
      packUpperSpritesInto(
        optionARingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('option-a');

    // Wrecked ring (trimmed case-insensitive)
    const wrecked = { ...openRingSpec(), condition: '  WReCkEd  ' } as unknown as RingSpec;
    expect(
      packUpperSpritesInto(
        wrecked,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');

    // Overflow-safe wrapUpperSpritesAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const circ = openRingSpec().circumferenceM;
    const extremeS = wrapUpperSpritesAbsS({ ts0: 1e305, s: 91.25 }, circ);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circ);
    expect(Object.is(wrapUpperSpritesAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);
    expect(
      packUpperSpritesInto(
        openRingSpec(),
        nightView({ ts0: 1e305, s: 91.25 }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25 },
        scratch,
        out,
        false,
      ).active,
    ).toBe(true);

    // Airless vacuum
    const vac = openRingSpec({
      atmosphere: { ...openRingSpec().atmosphere, density: UPPER_SPRITES_VACUUM_DENSITY },
    });
    expect(
      packUpperSpritesInto(
        vac,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('vacuum');

    // Daylight (`sunElevRad > -0.06`)
    expect(
      packUpperSpritesInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: UPPER_SPRITES_MAX_SUN_ELEV_RAD + 0.01 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('daylight');

    // Disabled override (`strength = 0`)
    expect(
      packUpperSpritesInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');

    // Zero viewport
    expect(
      packUpperSpritesInto(
        openRingSpec(),
        view,
        100,
        0,
        1080,
        false,
        { sunElevRad: -0.25 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');

    // Invalid view
    expect(
      packUpperSpritesInto(
        openRingSpec(),
        nightView({ yaw: Number.NaN }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('invalid-view');
  });

  it('supports O’Neill Option B dual-habitat normalization (even 6 and odd 3 bands -> 3 pairs) and analytic O(1) window mask returning exact 0 on Land Strips & end-caps', () => {
    const scratch = createUpperSpritesScratch();
    const out6 = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);
    const out3 = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);

    const res6 = packUpperSpritesInto(
      optionBRingSpec(6),
      nightView(),
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.25 },
      scratch,
      out6,
      false,
    );
    const res3 = packUpperSpritesInto(
      optionBRingSpec(3),
      nightView(),
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.25 },
      scratch,
      out3,
      false,
    );
    expect(res6.active).toBe(true);
    expect(res6.mode).toBe('oneill-option-b');
    expect(res6.bandPairs).toBe(3);
    expect(res3.active).toBe(true);
    expect(res3.mode).toBe('oneill-option-b');
    expect(res3.bandPairs).toBe(3);
    expect(out6[16]).toBe(1);
    expect(out6[17]).toBe(3);
    expect(out3[17]).toBe(3);

    // Defaulted `oneill-banded-v1` (bands omitted) defaults to 3 pairs, odd/even cap at 12, Option A -> 0
    expect(
      upperSpritesOneillBandPairCount({
        ...optionBRingSpec(6),
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(upperSpritesOneillBandPairCount(optionBRingSpec(30))).toBe(12);
    expect(upperSpritesOneillBandPairCount(optionBRingSpec(1))).toBe(0);

    // Camera on Land Strip center (`camSNorm = 1/12` -> phase = `0.25`, directly beneath Land Strip).
    // Straight up (`+z`) hits directly opposite barrel (`dTheta = pi -> sNorm = 1/12 + 0.5 = 7/12`,
    // `bandPhase = fract(7/12 * 3) = 0.75` -> dead center of opposite Window Strip -> mask === 1!).
    const oppositeWindow = upperSpritesWindowMask(0, 0, 1, 0, 0.98, 5.0, 1 / 12, 3);
    expect(oppositeWindow).toBeGreaterThan(0.99);

    // Straight down (`-z`) hits camera's own Land Strip (`dTheta = 0`, `bandPhase = 0.25`) -> exact 0!
    const ownLand = upperSpritesWindowMask(0, 0, -1, 0, 0.98, 5.0, 1 / 12, 3);
    expect(ownLand).toBe(0);

    // Strictly axial ray (`+y`) hits opaque end-cap disc -> exact 0!
    const endCap = upperSpritesWindowMask(0, 1, 0, 0, 0.98, 5.0, 1 / 12, 3);
    expect(endCap).toBe(0);

    // Shallow grazing ray aiming at the far end-cap (`u0OverR = 0`, `halfWOverR = 5.0`, `ray = (0, 0.99, 0.14)`):
    // `tBarrel ~ 14`, `hitY ~ 14 > 5.0` -> hits opaque end-cap -> exact 0!
    const grazingEndCap = upperSpritesWindowMask(0, 0.99, 0.14, 0, 0.98, 5.0, 1 / 12, 3);
    expect(grazingEndCap).toBe(0);
  });

  it('produces exact 0-byte uniform stability under reducedMotion across arbitrary time advances', () => {
    const scratch = createUpperSpritesScratch();
    const u1 = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);
    const u2 = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);
    const ring = openRingSpec();
    const view = nightView();

    packUpperSpritesInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: -0.25, timeS: 10, stormAzimuthRad: 0.4 },
      scratch,
      u1,
      false,
    );
    packUpperSpritesInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: -0.25, timeS: 987.65, stormAzimuthRad: 0.4 },
      scratch,
      u2,
      false,
    );

    expect(u1[13]).toBe(0); // animTimeS locked to 0
    expect(u1[19]).toBe(1); // reducedFlag === 1
    expect(Array.from(u1)).toEqual(Array.from(u2));
  });

  it('keeps WGSL free of pow(), screen-space derivatives, inverted smoothstep(), and enforces fast early-outs before textureLoad + WCAG <= 0.22 Hz cycle ceiling', () => {
    for (const src of [UPPER_SPRITES_SHADER_WGSL, UPPER_SPRITES_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      const code = stripLineComments(src);
      expect(code).toContain('fn clampUpperSpritesHdr(');
      expect(code).toContain('maxHdr / max(peak, 1e-6)');
      expect(code).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(code).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);

      // Verify smoothstep(lo, hi, ...) numeric literals are strictly lo < hi.
      const ssMatches = code.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g);
      for (const m of ssMatches) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }

      // Fast horizon & Option B barrel early-outs appear strictly BEFORE textureLoad(depthTex).
      const depthIdx = code.indexOf('textureLoad(depthTex');
      const optBRayZIdx = code.indexOf('ray.z < 0.04 || ray.z > 0.78');
      const winMaskIdx = code.indexOf('us_oneill_window_mask(ray)');
      const bandCheckIdx = code.indexOf('ray.z < us.band.x || ray.z > us.band.y');
      expect(src).toContain('override US_HW_DEPTH: bool = false;');
      expect(depthIdx).toBeGreaterThan(0);
      expect(optBRayZIdx).toBeGreaterThan(0);
      expect(winMaskIdx).toBeGreaterThan(0);
      expect(bandCheckIdx).toBeGreaterThan(0);
      expect(optBRayZIdx).toBeLessThan(winMaskIdx);
      expect(winMaskIdx).toBeLessThan(depthIdx);
      expect(bandCheckIdx).toBeLessThan(depthIdx);
    }
    expect(buildUpperSpritesShaderWgsl(false)).toBe(UPPER_SPRITES_SHADER_WGSL);
    expect(buildUpperSpritesShaderWgsl(true)).toBe(UPPER_SPRITES_SHADER_F16_WGSL);
    expect(UPPER_SPRITES_SHADER_F16_WGSL).toContain('enable f16;');
  });

  it('specializes US_HW_DEPTH pipelines, binds depth to vertex+fragment, applies 5-arg dynres viewport, and guards missing/partial contexts', async () => {
    const capturedBgls: GPUBindGroupLayoutDescriptor[] = [];
    const capturedPipes: Array<{ tag: string; desc: GPURenderPipelineDescriptor }> = [];
    const viewports: number[][] = [];
    const draws: Array<{ tag: string; verts: number; instances: number }> = [];
    let writes = 0;

    const makeEnc = (tag: string) =>
      ({
        setViewport(x: number, y: number, w: number, h: number, d0: number, d1: number) {
          viewports.push([x, y, w, h, d0, d1]);
        },
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        draw(verts: number, instances = 1) {
          draws.push({ tag, verts, instances });
        },
        end() {},
      }) as unknown as GPURenderPassEncoder;

    const device = {
      features: { has: (f: string) => f === 'shader-f16' },
      createShaderModule: () => ({}),
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        capturedBgls.push(desc);
        return {};
      },
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        const tag = desc.depthStencil ? 'ro-depth' : 'depthless';
        capturedPipes.push({ tag, desc });
        return { tag };
      },
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => writes++ },
    } as unknown as GPUDevice;

    const pass = createUpperSpritesPass({ reducedMotion: true });
    await pass.init(device);
    expect(capturedPipes).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(capturedBgls[0]?.entries).toHaveLength(3);
    expect(capturedBgls[0]?.entries?.[2]?.visibility).toBe(0x3);

    const dlessPipe = capturedPipes.find((p) => p.tag === 'depthless');
    const roPipe = capturedPipes.find((p) => p.tag === 'ro-depth');
    expect(dlessPipe?.desc.vertex.constants).toEqual({ US_HW_DEPTH: 0 });
    expect(roPipe?.desc.vertex.constants).toEqual({ US_HW_DEPTH: 1 });
    expect(roPipe?.desc.depthStencil?.depthWriteEnabled).toBe(false);
    expect(roPipe?.desc.depthStencil?.depthCompare).toBe('greater-equal');

    const ring = openRingSpec();
    const view = nightView();
    pass.setRing(ring);
    pass.setDebugOverride({ sunElevRad: -0.3, stormAzimuthRad: 0, timeS: 100 });

    const baseCtx = (extra: Partial<HifiFrameContext> = {}): HifiFrameContext =>
      ({
        ring,
        view,
        width: 1920,
        height: 1080,
        timeS: 100,
        dtS: 1 / 60,
        quality: 'high',
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        encoder: { beginRenderPass: () => makeEnc('standalone') } as unknown as GPUCommandEncoder,
        ...extra,
      }) as HifiFrameContext;

    // Coalesced ro-depth with dynres internal target (no standalone colorView or beginRenderPass needed).
    pass.encode(
      baseCtx({
        colorView: undefined as unknown as GPUTextureView,
        encoder: {} as unknown as GPUCommandEncoder,
        targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
        sharedColorPass: { encoder: makeEnc('ro-shared'), hasDepth: true, hasReadOnlyDepth: true },
      }),
    );
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(draws.at(-1)).toEqual({ tag: 'ro-shared', verts: 6, instances: 1 });
    expect(viewports.at(-1)).toEqual([0, 0, 960, 540, 0, 1]);

    // Second identical steady-state frame skips redundant queue.writeBuffer (0 uploaded bytes)
    const writesSteady = writes;
    pass.encode(
      baseCtx({
        colorView: undefined as unknown as GPUTextureView,
        encoder: {} as unknown as GPUCommandEncoder,
        targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
        sharedColorPass: { encoder: makeEnc('ro-shared'), hasDepth: true, hasReadOnlyDepth: true },
      }),
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writes).toBe(writesSteady);

    // Standalone fallback uses 5-arg viewport fallback to ctx.width/ctx.height on invalid internalWidth.
    pass.encode(
      baseCtx({
        targets: { internalWidth: Number.NaN, internalHeight: 0 } as HifiFrameContext['targets'],
      }),
    );
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(draws.at(-1)).toEqual({ tag: 'standalone', verts: 6, instances: 1 });
    expect(viewports.at(-1)).toEqual([0, 0, 1920, 1080, 0, 1]);

    // Partial context guards (missing frameUniforms or non-coalesced missing beginRenderPass): 0 writes/draws.
    const wBefore = writes;
    const dBefore = draws.length;
    pass.encode(baseCtx({ frameUniforms: undefined as unknown as GPUBuffer }));
    pass.encode(baseCtx({ encoder: {} as unknown as GPUCommandEncoder }));
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writes).toBe(wBefore);
    expect(draws.length).toBe(dBefore);

    // Mid-warmup destroy() cancels cleanly before setting readOnlyDepth pipeline.
    const resolveAsyncs: Array<() => void> = [];
    const slowDevice = {
      ...device,
      createRenderPipelineAsync: () =>
        new Promise((res) => {
          resolveAsyncs.push(() => res({}));
        }),
    } as unknown as GPUDevice;
    await pass.init(slowDevice);
    const slowWarmup = pass.warmupGpu();
    pass.destroy();
    while (resolveAsyncs.length > 0) resolveAsyncs.shift()?.();
    await slowWarmup;
    pass.encode(baseCtx());
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastDrawCalls).toBe(0);

    // shader-f16 failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fbLabels: string[] = [];
    const fbDevice = {
      ...device,
      createShaderModule: (d: { label?: string }) => {
        fbLabels.push(d.label ?? '');
        if (d.label?.includes('f16')) throw new Error('simulated f16 fail');
        return {};
      },
      createRenderPipeline: (d: GPURenderPipelineDescriptor) => ({
        tag: d.depthStencil ? 'ro-depth' : 'depthless',
      }),
      createRenderPipelineAsync: () => Promise.reject(new Error('simulated async fail')),
    } as unknown as GPUDevice;
    const fbPass = createUpperSpritesPass();
    await fbPass.init(fbDevice);
    await fbPass.warmupGpu();
    expect(fbPass.usingF16).toBe(false);
    expect(fbLabels).toContain('upper-sprites-f16');
    expect(fbLabels).toContain('upper-sprites-f32');
    fbPass.destroy();
  });

  it('meets the CPU uniform packing budget (<= 0.05 ms real, 10x CI cap 0.50 ms)', async () => {
    const scratch = createUpperSpritesScratch();
    const out = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);
    const ring = optionBRingSpec(6);
    const view = nightView();

    const m = await measureBudget(() => {
      packUpperSpritesInto(
        ring,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.25, stormAzimuthRad: 0 },
        scratch,
        out,
        false,
      );
    });
    // Real budget: <= 0.05 ms; CI 10x cap: 0.50 ms.
    console.info(`packUpperSpritesInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });
});
