// Node unit tests for 3D atmospheric wind-streamline & ridge-lift ribbons (`?flags=wind-ribbons`).
import { readFileSync } from 'node:fs';
import { type FrameContext, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import {
  buildWindRibbonsShaderWgsl,
  createWindRibbonsPass,
  WIND_RIBBONS_SHADER_F16_WGSL,
  WIND_RIBBONS_SHADER_WGSL,
  type WindRibbonsFrameContext,
  flag as windRibbonsFlag,
} from './pass.ts';
import {
  createWindRibbonsPackScratch,
  isWindRibbonsPosInOneillWindow,
  packWindRibbonsInto,
  resolveWindVector,
  WIND_RIBBON_INSTANCE_FLOATS,
  WIND_RIBBON_UNIFORM_FLOATS,
  WIND_RIBBON_VERTS_PER_INSTANCE,
  WIND_RIBBONS_FLAG,
  WIND_RIBBONS_MAX_VISIBLE,
  WIND_RIBBONS_PASS_ORDER,
  windRibbonsOneillBandPairCount,
  windRibbonsSkipReason,
  wrapWindRibbonsAbsS,
} from './placement.ts';

function makeBandedOneillRing(): RingSpec {
  return {
    ...debugRing(),
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    ends: 'caps',
    bands: 6,
    generator: 'oneill-banded-v1',
  };
}

describe('WindRibbonsPass placement, skip gates, Option B exclusion & lifecycle (?flags=wind-ribbons)', () => {
  it('auto-discovers behind ?flags=wind-ribbons at PASS_ORDER.atmosphere + 3 (303)', () => {
    expect(windRibbonsFlag).toBe(WIND_RIBBONS_FLAG);
    expect(WIND_RIBBONS_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 3);
    const all = [{ id: 'wind-ribbons', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'wind-ribbons')).toBe(false);
    const enabled = enabledPasses(all, new Set([WIND_RIBBONS_FLAG]));
    const found = enabled.find((p) => p.id === 'wind-ribbons');
    expect(found).toBeDefined();
    const inst = found?.module.default();
    expect(inst?.name).toBe('wind-ribbons');
    expect(inst?.order).toBe(303);
  });

  it('fast-skips cleanly on airless, wrecked, inactive, underground, and O’Neill axial core altitudes', () => {
    const ring = debugRing();
    const banded = makeBandedOneillRing();
    expect(windRibbonsSkipReason(ring, 40, false)).toBe('inactive');
    expect(windRibbonsSkipReason(ring, 40, true)).toBe('ok');
    expect(
      windRibbonsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        40,
        true,
      ),
    ).toBe('vacuum');
    expect(windRibbonsSkipReason({ ...ring, condition: 'wrecked' }, 40, true)).toBe('wrecked');
    expect(windRibbonsSkipReason(ring, -25, true)).toBe('underground');
    expect(windRibbonsSkipReason(ring, 14_000, true)).toBe('high-altitude');
    // Closed O'Neill cylinder: valid at 400 m AGL, skipped above 0.55 * R (1,760 m on Island Three).
    expect(windRibbonsSkipReason(banded, 400, true)).toBe('ok');
    expect(windRibbonsSkipReason(banded, 2_000, true)).toBe('high-altitude');
  });

  it('detects upslope ridge-lift currents with upward arching & warm ridgeMix vs calm laminar flats', () => {
    const ring = debugRing();
    const outFlat = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const outCliff = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const scratch = createWindRibbonsPackScratch();
    const cam = { ts0: 10, s: 20, u: 0, h: 65 };

    const flatCount = packWindRibbonsInto(ring, cam, outFlat, scratch, {
      windS: 10,
      windU: 0,
      groundSampler: () => 20,
    });
    expect(flatCount).toBeGreaterThan(8);

    let flatMaxRidge = 0;
    let flatMaxLift = 0;
    for (let i = 0; i < flatCount; i++) {
      const o = i * WIND_RIBBON_INSTANCE_FLOATS;
      flatMaxLift = Math.max(flatMaxLift, outFlat[o + 6] ?? 0);
      flatMaxRidge = Math.max(flatMaxRidge, outFlat[o + 10] ?? 0);
    }
    expect(flatMaxRidge).toBe(0);
    expect(flatMaxLift).toBe(0);

    // Steady upslope rising along +s (wind direction): triggers warm ridge-lift arching!
    const cliffCount = packWindRibbonsInto(ring, cam, outCliff, scratch, {
      windS: 10,
      windU: 0,
      groundSampler: (_r, ts0, s) => 10 + floorMod(ts0 * TILE_BASE_M + s, 2000) * 0.45,
    });
    expect(cliffCount).toBeGreaterThan(8);
    let cliffMaxRidge = 0;
    let cliffMaxLift = 0;
    for (let i = 0; i < cliffCount; i++) {
      const o = i * WIND_RIBBON_INSTANCE_FLOATS;
      cliffMaxLift = Math.max(cliffMaxLift, outCliff[o + 6] ?? 0);
      cliffMaxRidge = Math.max(cliffMaxRidge, outCliff[o + 10] ?? 0);
    }
    expect(cliffMaxRidge).toBeGreaterThan(0.8);
    expect(cliffMaxLift).toBeGreaterThan(12);
  });

  it('strictly excludes O’Neill Option B window strips across anchor & endpoints around the cylinder', () => {
    const banded = makeBandedOneillRing();
    const C = banded.circumferenceM;
    const out = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const scratch = createWindRibbonsPackScratch();

    // Sample 18 camera azimuths around the full 20,480 m cylinder.
    let totalLandRibbons = 0;
    for (let step = 0; step < 18; step++) {
      const camAbsS = (step / 18) * C;
      const ts0 = Math.floor(camAbsS / TILE_BASE_M);
      const s = camAbsS - ts0 * TILE_BASE_M;
      const count = packWindRibbonsInto(banded, { ts0, s, u: 0, h: 80 }, out, scratch, {
        maxDistM: 900,
        groundSampler: () => 20,
      });
      totalLandRibbons += count;
      for (let i = 0; i < count; i++) {
        const o = i * WIND_RIBBON_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const lenM = out[o + 3] ?? 0;
        const dirS = out[o + 4] ?? 1;
        const centerS = floorMod(camAbsS + ds, C);
        const halfS = Math.abs(dirS) * lenM * 0.5;
        expect(isOneillWindowStrip(banded, centerS / C)).toBe(false);
        expect(isOneillWindowStrip(banded, floorMod(centerS - halfS, C) / C)).toBe(false);
        expect(isOneillWindowStrip(banded, floorMod(centerS + halfS, C) / C)).toBe(false);
      }
    }
    expect(totalLandRibbons).toBeGreaterThan(40);

    // Standing dead-center in Window Strip 1 (s = 5,120 m, 1,706 m from both land strips) with maxDistM = 1,200 m -> 0 ribbons!
    const winCenter = packWindRibbonsInto(banded, { ts0: 80, s: 0, u: 0, h: 80 }, out, scratch, {
      maxDistM: 1_200,
      groundSampler: () => 20,
    });
    expect(winCenter).toBe(0);
  });

  it('wraps seamlessly across s = 0 / C, resolves wind vectors, and stays well inside CPU pack budget', async () => {
    const ring = debugRing();
    const [dS, dU, spd] = resolveWindVector(ring);
    expect(Math.hypot(dS, dU)).toBeCloseTo(1, 5);
    expect(spd).toBeGreaterThan(3);

    const out = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const scratch = createWindRibbonsPackScratch();
    const seamCount = packWindRibbonsInto(ring, { ts0: 0, s: 4, u: 0, h: 55 }, out, scratch, {
      groundSampler: () => 18,
    });
    expect(seamCount).toBeGreaterThan(8);

    // Rule-9 CPU pack budget (< 0.25 ms real -> 2.5 ms CI 10x cap).
    const iters = 20;
    const m = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        packWindRibbonsInto(ring, { ts0: 10, s: 12, u: 0, h: 65 }, out, scratch, {
          groundSampler: () => 22,
        });
      }
    });
    const perFrameMs = m.normalisedMs / iters;
    console.log(
      `[wind-ribbons] packWindRibbonsInto CPU norm=${perFrameMs.toFixed(4)} ms (raw=${(m.ms / iters).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(perFrameMs).toBeLessThan(2.5);
  });

  it('compiles clean WGSL (zero pow(), f16/f32 variants), coalesces into sharedColorPass, freezes reducedMotion, and guards stale init', async () => {
    expect(WIND_RIBBONS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(WIND_RIBBONS_SHADER_F16_WGSL).toBe(buildWindRibbonsShaderWgsl(true));
    const rawWgsl = readFileSync(new URL('./wind-ribbons.wgsl', import.meta.url), 'utf8');
    expect(rawWgsl).not.toMatch(/\bdiscard\b/);
    expect(rawWgsl).toContain('fn clampWindRibbonsHdr(');
    expect(rawWgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
    expect(buildWindRibbonsShaderWgsl(false)).toContain('alias wrf16 = f32;');
    expect(buildWindRibbonsShaderWgsl(true)).toContain('enable f16;');
    expect(buildWindRibbonsShaderWgsl(true)).toContain('alias wrf16 = f16;');

    const writtenUniforms: Float32Array[] = [];
    const drawCalls: Array<[number, number]> = [];
    const destroyed: string[] = [];
    const device = {
      features: { has: (f: string) => f === 'shader-f16' },
      createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
      createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      createBuffer: vi.fn((desc: { label?: string }) => ({
        destroy: vi.fn(() => destroyed.push(desc.label ?? '')),
      })),
      queue: {
        writeBuffer: vi.fn((_buf: GPUBuffer, _off: number, src: ArrayBufferView | ArrayBuffer) => {
          if (src instanceof Float32Array && src.length === WIND_RIBBON_UNIFORM_FLOATS) {
            writtenUniforms.push(new Float32Array(src));
          }
        }),
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createWindRibbonsPass({ groundSampler: () => 20 });
    await pass.init(device, ring);
    expect(pass.stats.usedF16).toBe(true);

    const sharedEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn((vc: number, ic: number) => drawCalls.push([vc, ic])),
    } as unknown as GPURenderPassEncoder;

    const makeCtx = (timeS: number, r: RingSpec = ring): WindRibbonsFrameContext =>
      ({
        device,
        encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        targets: { internalWidth: 640, internalHeight: 360 },
        timeS,
        quality: 'high',
        ring: r,
        origin: { absS: 0, u: 0 },
        view: { ts0: 2, s: 12, u: 0, h: 65, yaw: 0, pitch: -0.1, fovRad: 1.2, timeS },
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
      }) as unknown as WindRibbonsFrameContext;

    pass.encode(makeCtx(12.5) as unknown as FrameContext);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(0);
    expect(drawCalls).toHaveLength(1);
    expect(drawCalls[0]?.[0]).toBe(WIND_RIBBON_VERTS_PER_INSTANCE);
    expect(sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(sharedEncoder.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(writtenUniforms.at(-1)?.[0]).toBeCloseTo(12.5, 4);

    // reducedMotion freezes animTimeS to exact 0.
    pass.setReducedMotion(true);
    pass.encode(makeCtx(99.5) as unknown as FrameContext);
    expect(writtenUniforms.at(-1)?.[0]).toBe(0);

    // Airless world skips cleanly with 0 draw calls.
    pass.encode(
      makeCtx(100, {
        ...ring,
        atmosphere: { ...ring.atmosphere, density: 0 },
      }) as unknown as FrameContext,
    );
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('vacuum');

    pass.destroy();
    expect(destroyed).toContain('wind-ribbons.uniforms');
    expect(destroyed).toContain('wind-ribbons.instances');
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.usedF16).toBe(false);
  });

  it('applies scaled 5-arg applySharedColorViewport on standalone fallback and guards missing frameUniforms / depthView / beginRenderPass', async () => {
    const device = {
      features: { has: (f: string) => f === 'shader-f16' },
      createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
      createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createWindRibbonsPass({ groundSampler: () => 20 });
    await pass.init(device, ring);

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const draw = vi.fn();
    const baseCtx = {
      device,
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport,
          setScissorRect,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw,
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1280,
      height: 720,
      targets: { internalWidth: 640, internalHeight: 360 },
      timeS: 12.5,
      quality: 'high',
      ring,
      origin: { absS: 0, u: 0 },
      view: { ts0: 2, s: 12, u: 0, h: 65, yaw: 0, pitch: -0.1, fovRad: 1.2, timeS: 12.5 },
    } as unknown as FrameContext;

    pass.encode(baseCtx);
    expect(pass.stats.drawCalls).toBe(1);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(draw).toHaveBeenCalledTimes(1);

    pass.encode({ ...baseCtx, frameUniforms: undefined } as unknown as FrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    pass.encode({ ...baseCtx, encoder: {} } as unknown as FrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    pass.destroy();
  });

  it('normalizes Option B pairs, wraps extreme ts0 = 1e305, falls back f16 -> f32, supports viewless read-only-depth coalescing, and deduplicates steady-state GPU uploads to 0 bytes', async () => {
    expect(windRibbonsOneillBandPairCount({ ends: 'rim', bands: 6 })).toBe(0);
    expect(windRibbonsOneillBandPairCount({ ends: 'caps', bands: 1 })).toBe(0);
    expect(windRibbonsOneillBandPairCount({ ends: 'caps', bands: 3 })).toBe(3);
    expect(windRibbonsOneillBandPairCount({ ends: 'caps', bands: 6 })).toBe(3);
    expect(windRibbonsOneillBandPairCount({ ends: 'caps', bands: 100 })).toBe(12);
    expect(windRibbonsOneillBandPairCount({ ends: 'caps', generator: '  Oneill-Banded-V1 ' })).toBe(
      3,
    );
    expect(
      windRibbonsOneillBandPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    const defaultedCyl: RingSpec = {
      ...makeBandedOneillRing(),
      bands: undefined,
      generator: '  oneill-banded-v1 ',
    };
    const wrappedExtreme = wrapWindRibbonsAbsS({ ts0: 1e305, s: 12.5 }, 20_480);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(20_480);
    expect(isWindRibbonsPosInOneillWindow(defaultedCyl, { ts0: 80, s: 0 }, 50)).toBe(true);
    expect(isWindRibbonsPosInOneillWindow(defaultedCyl, { ts0: 26, s: 42 }, 50)).toBe(false);

    // shader-f16 -> f32 compile fallback when f16 pipeline compilation rejects.
    const writeBuffer = vi.fn();
    let attempts = 0;
    const fallbackDevice = {
      features: { has: (f: string) => f === 'shader-f16' },
      createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
      createRenderPipelineAsync: vi.fn(async () => {
        attempts++;
        if (attempts === 1) throw new Error('f16 unsupported');
        return {} as GPURenderPipeline;
      }),
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createWindRibbonsPass({ reducedMotion: true, groundSampler: () => 20 });
    await pass.init(fallbackDevice, ring);
    expect(pass.stats.usedF16).toBe(false);
    expect(attempts).toBe(2);

    // Coalesced draw with hasReadOnlyDepth: true works without colorView, depthView, or ctx.encoder.
    const sharedEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const roCtx = {
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      quality: 'high',
      ring,
      view: { ts0: 2, s: 12, u: 0, h: 65, yaw: 0, pitch: -0.1, fovRad: 1.2, timeS: 10 },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.encode(roCtx);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeBuffer.mock.calls.length;

    // Repeated steady-state reducedMotion frame uploads 0 bytes even across large timeS jump.
    pass.encode({ ...roCtx, timeS: 999 } as unknown as FrameContext);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFirst);
    pass.destroy();
  });
});
