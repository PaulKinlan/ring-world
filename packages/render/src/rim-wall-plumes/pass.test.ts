import { PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { packRimWallPlumesInto } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildRimWallPlumesShaderWgsl,
  createRimWallPlumesPass,
  flag,
  RIM_WALL_PLUMES_HDR_CAP,
  RIM_WALL_PLUMES_PASS_ORDER,
  RIM_WALL_PLUMES_SHADER_F16_WGSL,
  RIM_WALL_PLUMES_SHADER_WGSL,
} from './pass.ts';
import {
  createRimWallPlumesPackResult,
  createRimWallPlumesScratch,
  isRimWallPlumeInOneillWindow,
  isRimWallPlumesVacuum,
  RIM_WALL_PLUMES_INSTANCE_FLOATS,
  RIM_WALL_PLUMES_MAX_INSTANCES,
  RIM_WALL_PLUMES_ONEILL_CEIL_FRAC,
  RIM_WALL_PLUMES_VERTS_PER_INSTANCE,
  resolveRimWallPlumesHabitatMode,
  rimWallPlumesBandPairCount,
  wrapRimWallPlumesAbsS,
} from './types.ts';

function makeMockDevice(hasF16: boolean) {
  const createdShaders: string[] = [];
  const destroyed: string[] = [];
  const device = {
    features: new Set<string>(hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ label: 'pl' })),
    createShaderModule: vi.fn((desc: { code: string }) => {
      createdShaders.push(desc.code);
      return { label: 'sm' };
    }),
    createRenderPipelineAsync: vi.fn(async () => ({ label: 'rp' })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => ({
      label: desc.label ?? 'buf',
      size: desc.size,
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
    queue: { writeBuffer: vi.fn() },
  };
  return { device: device as unknown as GPUDevice, createdShaders, destroyed };
}

describe('RimWallPlumesPass (?flags=rim-wall-plumes, order 313)', () => {
  it('registers behind ?flags=rim-wall-plumes at verified-unused order PASS_ORDER.clouds + 3 (313)', () => {
    const all = [{ id: 'rim-wall-plumes', module: localPassModule }] satisfies PassEntry[];
    expect(flag).toBe('rim-wall-plumes');
    expect(RIM_WALL_PLUMES_PASS_ORDER).toBe(PASS_ORDER.clouds + 3);
    expect(RIM_WALL_PLUMES_PASS_ORDER).toBe(313);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'rim-wall-plumes')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'rim-wall-plumes')).toBe(true);
    expect(RIM_WALL_PLUMES_HDR_CAP).toBeLessThanOrEqual(0.75);
  });

  it('keeps WGSL power-free, derivative-free, strictly ordered smoothstep(lo < hi), and dual f16/f32 clean', () => {
    const f32Code = buildRimWallPlumesShaderWgsl(false);
    const f16Code = buildRimWallPlumesShaderWgsl(true);
    expect(f32Code).toBe(RIM_WALL_PLUMES_SHADER_WGSL);
    expect(f16Code).toBe(RIM_WALL_PLUMES_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');
    expect(f16Code).toContain('alias rwpf16 = f16;');
    expect(f32Code).toContain('alias rwpf16 = f32;');

    for (const src of [f32Code, f16Code]) {
      expect(src).toContain('fn clampRimWallPlumesHdr');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      const matches = src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g);
      let checked = 0;
      for (const m of matches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(5);
    }
  });

  it('classifies open-ring vs Option A vs Option B (even 6 & odd 3) and enforces Land-Strip condensation zones & <= 0.85 * R ceiling', () => {
    const base = debugRing();
    const optionA: RingSpec = {
      ...base,
      radiusM: 2400,
      circumferenceM: 2 * Math.PI * 2400,
      widthM: 18000,
      ends: 'caps',
      bands: 0,
    };
    const optionB6: RingSpec = { ...optionA, bands: 6 };
    const optionB3: RingSpec = { ...optionA, bands: 3 };
    const defaultedOptionB = {
      ...optionA,
      bands: undefined,
      generator: ' Oneill-Banded-V1 ',
    } as unknown as RingSpec;
    const circ = optionB6.circumferenceM;

    expect(resolveRimWallPlumesHabitatMode(base)).toBe('open-ring');
    expect(resolveRimWallPlumesHabitatMode(optionA)).toBe('oneill-option-a');
    expect(resolveRimWallPlumesHabitatMode(optionB6)).toBe('oneill-option-b');
    expect(resolveRimWallPlumesHabitatMode(optionB3)).toBe('oneill-option-b');
    expect(resolveRimWallPlumesHabitatMode(defaultedOptionB)).toBe('oneill-option-b');
    expect(rimWallPlumesBandPairCount(defaultedOptionB)).toBe(3);
    expect(rimWallPlumesBandPairCount({ ...defaultedOptionB, bands: Number.NaN })).toBe(3);
    expect(rimWallPlumesBandPairCount({ ...defaultedOptionB, bands: 1 })).toBe(0);

    for (const r of [optionB6, optionB3, defaultedOptionB]) {
      expect(isRimWallPlumeInOneillWindow(r, circ * (1 / 12), 180)).toBe(false);
      expect(isRimWallPlumeInOneillWindow(r, circ * (3 / 12), 180)).toBe(true);
      expect(isRimWallPlumeInOneillWindow(r, circ * (7 / 12), 180)).toBe(true);
    }

    // Overflow-safe huge `ts0` wrap parity.
    const tilesPerWrap = Math.round(base.circumferenceM / TILE_BASE_M);
    expect(
      wrapRimWallPlumesAbsS(tilesPerWrap * 1_000_000_000, 1200, base.circumferenceM),
    ).toBeCloseTo(wrapRimWallPlumesAbsS(0, 1200, base.circumferenceM), 6);

    const out = new Float32Array(RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS);
    const scratch = createRimWallPlumesScratch();
    const res = createRimWallPlumesPackResult();
    packRimWallPlumesInto(
      out,
      scratch,
      res,
      optionB6,
      circ * (1 / 12),
      5500,
      400,
      Math.PI * 0.5, // looking straight toward +u end-cap shoulder
      0.08,
      1.15,
      16 / 9,
      true,
    );
    expect(res.skipReason).toBe('ok');
    expect(res.habitatMode).toBe('oneill-option-b');
    expect(res.visibleCount).toBeGreaterThan(0);
    expect(res.excludedOptionB).toBeGreaterThan(0);
    expect(res.maxPlumeTopM).toBeLessThanOrEqual(2400 * RIM_WALL_PLUMES_ONEILL_CEIL_FRAC + 1e-3);

    // Defaulted Option B (`oneill-banded-v1`, omitted `bands`) also excludes glass bays in packRimWallPlumesInto (WASM + TS).
    packRimWallPlumesInto(
      out,
      scratch,
      res,
      defaultedOptionB,
      circ * (1 / 12),
      5500,
      400,
      Math.PI * 0.5,
      0.08,
      1.15,
      16 / 9,
      true,
    );
    expect(res.skipReason).toBe('ok');
    expect(res.habitatMode).toBe('oneill-option-b');
    expect(res.visibleCount).toBeGreaterThan(0);
    expect(res.excludedOptionB).toBeGreaterThan(0);
    expect(res.maxPlumeTopM).toBeLessThanOrEqual(2400 * RIM_WALL_PLUMES_ONEILL_CEIL_FRAC + 1e-3);
  });

  it('enforces vacuum, underground, space & wrecked fast-skips and meets zero-alloc CPU budget', async () => {
    const ring: RingSpec = { ...debugRing(), widthM: 40_000 };
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.03 },
    };
    const wreckedRing = { ...ring, condition: ' Wrecked ' } as unknown as RingSpec;
    expect(isRimWallPlumesVacuum(ring)).toBe(false);
    expect(isRimWallPlumesVacuum(vacuumRing)).toBe(true);

    const out = new Float32Array(RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS);
    const scratch = createRimWallPlumesScratch();
    const res = createRimWallPlumesPackResult();

    // Vacuum fast-skip
    packRimWallPlumesInto(
      out,
      scratch,
      res,
      vacuumRing,
      1000,
      14000,
      600,
      Math.PI * 0.5,
      0.05,
      1.15,
      16 / 9,
      true,
    );
    expect(res.skipReason).toBe('vacuum');
    expect(res.visibleCount).toBe(0);

    // Underground fast-skip (< -2 m)
    packRimWallPlumesInto(
      out,
      scratch,
      res,
      ring,
      1000,
      14000,
      -5,
      Math.PI * 0.5,
      0.05,
      1.15,
      16 / 9,
      true,
    );
    expect(res.skipReason).toBe('underground');
    expect(res.visibleCount).toBe(0);

    // Space fast-skip (> 12 km)
    packRimWallPlumesInto(
      out,
      scratch,
      res,
      ring,
      1000,
      14000,
      13000,
      Math.PI * 0.5,
      0.05,
      1.15,
      16 / 9,
      true,
    );
    expect(res.skipReason).toBe('space');
    expect(res.visibleCount).toBe(0);

    // Wrecked fast-skip
    packRimWallPlumesInto(
      out,
      scratch,
      res,
      wreckedRing,
      1000,
      14000,
      600,
      Math.PI * 0.5,
      0.05,
      1.15,
      16 / 9,
      true,
    );
    expect(res.skipReason).toBe('wrecked');
    expect(res.visibleCount).toBe(0);

    // Active approach to +u Rim Wall packs within zero-alloc CPU budget (< 0.08 ms real; 10x CI = 0.80 ms).
    const N = 160;
    const budget = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packRimWallPlumesInto(
            out,
            scratch,
            res,
            ring,
            1000 + k * 2,
            15000,
            600,
            Math.PI * 0.5,
            0.05,
            1.15,
            16 / 9,
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    expect(res.skipReason).toBe('ok');
    expect(res.visibleCount).toBeGreaterThan(4);
    const perFrameRaw = budget.ms / N;
    const perFrameNorm = budget.normalisedMs / N;
    console.info(
      `packRimWallPlumesInto raw=${perFrameRaw.toFixed(4)}ms norm=${perFrameNorm.toFixed(4)}ms (curtains=${res.visibleCount}, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(perFrameNorm).toBeLessThan(0.8);
  });

  it('compiles shader-f16 & f32 fallback, applies scaled viewport on coalesced & standalone paths, freezes reducedMotion, and cleans up in destroy()', async () => {
    const ring: RingSpec = { ...debugRing(), widthM: 40_000 };
    for (const hasF16 of [true, false]) {
      const { device, createdShaders, destroyed } = makeMockDevice(hasF16);
      const pass = createRimWallPlumesPass();
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.getStats().usingF16).toBe(hasF16);
      expect(createdShaders[0]?.includes('enable f16;')).toBe(hasF16);

      const sharedSetViewport = vi.fn();
      const sharedDraw = vi.fn();
      const sharedPass = {
        setViewport: sharedSetViewport,
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: sharedDraw,
      };
      const baseCtx: HifiFrameContext = {
        device,
        encoder: {
          beginRenderPass: vi.fn(() => {
            throw new Error('should coalesce');
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        width: 1920,
        height: 1080,
        timeS: 33.0,
        dtS: 0.016,
        quality: 'high',
        origin: { absS: 1000, u: 15000, h: 600 },
        ring,
        view: {
          ts0: 0,
          s: 1000,
          u: 15000,
          h: 600,
          yaw: Math.PI * 0.5,
          pitch: 0.06,
          fovRad: 1.15,
          timeS: 33.0,
        } as unknown as HifiFrameContext['view'],
        targets: { internalWidth: 1280, internalHeight: 720 } as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: sharedPass as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      };

      pass.encode(baseCtx);
      expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(sharedDraw).toHaveBeenCalledWith(
        RIM_WALL_PLUMES_VERTS_PER_INSTANCE,
        pass.getStats().visibleCount,
        0,
        0,
      );
      expect(pass.getStats().lastCoalesced).toBe(true);
      expect(pass.getLastUniforms()[0]).toBeCloseTo(33.0, 4);

      pass.setReducedMotion(true);
      const standaloneSetViewport = vi.fn();
      const standaloneDraw = vi.fn();
      const standaloneEnd = vi.fn();
      const standaloneCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: undefined,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: standaloneSetViewport,
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: standaloneDraw,
            end: standaloneEnd,
          })),
        } as unknown as GPUCommandEncoder,
      };
      pass.encode(standaloneCtx);
      expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(standaloneDraw).toHaveBeenCalledTimes(1);
      expect(standaloneEnd).toHaveBeenCalledTimes(1);
      expect(pass.getStats().lastCoalesced).toBe(false);
      expect(pass.getStats().lastUsedF16).toBe(hasF16);
      expect(pass.getLastUniforms()[0]).toBe(0);
      expect(pass.getLastUniforms()[7]).toBe(1);

      // Steady-state reducedMotion frame deduplicates BOTH uniform & instance buffers -> 0 bytes written!
      const writesBeforeSteady = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls
        .length;
      pass.encode({
        ...standaloneCtx,
        timeS: 43_200,
        view: { ...standaloneCtx.view, timeS: 43_200 },
      });
      expect(pass.getStats().drawCalls).toBe(1);
      expect(pass.getStats().lastUploadedBytes).toBe(0);
      expect((device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        writesBeforeSteady,
      );

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.getStats().lastUsedF16).toBe(false);
      expect(pass.getStats().lastUploadedBytes).toBe(0);
      expect(destroyed).toContain('rim-wall-plumes.uniforms');
      expect(destroyed).toContain('rim-wall-plumes.instances');
    }

    // shader-f16 pipeline compile failure falls back cleanly to f32 without leaking buffers.
    const fb = makeMockDevice(true);
    let lastCode = '';
    (fb.device as unknown as { createShaderModule: unknown }).createShaderModule = vi.fn(
      (d: { code: string }) => {
        lastCode = d.code;
        return { label: 'sm' };
      },
    );
    (fb.device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync =
      vi.fn(async () => {
        if (lastCode.includes('enable f16;')) {
          throw new Error('simulated f16 failure');
        }
        return { label: 'rp-f32' };
      });
    const fbPass = createRimWallPlumesPass();
    await fbPass.init(fb.device, ring);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.getStats().lastUsedF16).toBe(false);
    fbPass.destroy();
    expect(fb.destroyed).toContain('rim-wall-plumes.uniforms');
    expect(fb.destroyed).toContain('rim-wall-plumes.instances');
  });

  it('falls back to sync createRenderPipeline on async rejection, coalesces without standalone views, and skips before writeBuffer on incomplete standalone frames', async () => {
    const ring: RingSpec = { ...debugRing(), widthM: 40_000 };
    const { device } = makeMockDevice(true);
    const writeBuffer = device.queue.writeBuffer as ReturnType<typeof vi.fn>;
    (device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync = vi.fn(
      async () => {
        throw new Error('async compile rejected');
      },
    );
    (device as unknown as { createRenderPipeline: unknown }).createRenderPipeline = vi.fn(() => ({
      label: 'sync-fallback',
    }));

    const pass = createRimWallPlumesPass();
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);

    const sharedEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const baseCtx: HifiFrameContext = {
      device,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      dtS: 0.016,
      quality: 'high',
      origin: { absS: 1000, u: 15000, h: 600 },
      ring,
      view: {
        ts0: 0,
        s: 1000,
        u: 15000,
        h: 600,
        yaw: Math.PI * 0.5,
        pitch: 0.06,
        fovRad: 1.15,
        timeS: 10,
      } as unknown as HifiFrameContext['view'],
    };

    // Missing standalone colorView/depthView/beginRenderPass -> 0 writeBuffer calls.
    pass.encode(baseCtx);
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.encode({
      ...baseCtx,
      colorView: { label: 'c' } as unknown as GPUTextureView,
      depthView: { label: 'd' } as unknown as GPUTextureView,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    // Depth-attached sharedColorPass coalesces without standalone colorView/depthView/encoder.
    const coalescedCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: {
        encoder: sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    };
    pass.encode(coalescedCtx);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().lastCoalesced).toBe(true);
    expect(writeBuffer).toHaveBeenCalled();
    expect(sharedEncoder.draw).toHaveBeenCalledTimes(1);

    pass.destroy();
  });
});
