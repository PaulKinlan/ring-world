import { fromAbsS, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { packShelterHearthsInto } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildShelterHearthFirelightShaderWgsl,
  buildShelterHearthShaderWgsl,
  createShelterHearthPass,
  flag,
  SHELTER_HEARTH_FIRELIGHT_SHADER_WGSL,
  SHELTER_HEARTH_HDR_CAP,
  SHELTER_HEARTH_PASS_ORDER,
  SHELTER_HEARTH_SHADER_F16_WGSL,
  SHELTER_HEARTH_SHADER_WGSL,
} from './pass.ts';
import {
  createShelterHearthPackResult,
  createShelterHearthScratch,
  isShelterHearthInOneillWindow,
  isShelterHearthPosInOneillWindow,
  isShelterHearthVacuum,
  SHELTER_HEARTH_FIRELIGHT_HDR_CAP,
  SHELTER_HEARTH_FIRELIGHT_MAX_RADIUS_M,
  SHELTER_HEARTH_FIRELIGHT_MIN_RADIUS_M,
  SHELTER_HEARTH_INSTANCE_FLOATS,
  SHELTER_HEARTH_MAX_AGL_M,
  SHELTER_HEARTH_MAX_INSTANCES,
  SHELTER_HEARTH_VERTS_PER_INSTANCE,
  type ShelterHearthSource,
  shelterHearthFirelightRadiusM,
  shelterHearthOneillBandPairCount,
} from './types.ts';

function flatGround(): number {
  return 10;
}

function makeMockDevice(hasF16: boolean) {
  const createdShaders: string[] = [];
  const destroyed: string[] = [];
  const writtenBuffers: { label: string; bytes: number }[] = [];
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
    queue: {
      writeBuffer: vi.fn(
        (
          buf: { label?: string },
          _offset: number,
          data: ArrayBufferLike | ArrayBufferView,
          _o?: number,
          size?: number,
        ) => {
          writtenBuffers.push({
            label: buf.label ?? 'buf',
            bytes: size ?? ('byteLength' in data ? data.byteLength : 0),
          });
        },
      ),
    },
  };
  return { device: device as unknown as GPUDevice, createdShaders, destroyed, writtenBuffers };
}

describe('ShelterHearthPass (?flags=shelter-hearth, order 311)', () => {
  it('registers behind ?flags=shelter-hearth at verified-unused order PASS_ORDER.clouds + 1 (311)', () => {
    const all = [{ id: 'shelter-hearth', module: localPassModule }] satisfies PassEntry[];
    expect(flag).toBe('shelter-hearth');
    expect(SHELTER_HEARTH_PASS_ORDER).toBe(PASS_ORDER.clouds + 1);
    expect(SHELTER_HEARTH_PASS_ORDER).toBe(311);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'shelter-hearth')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'shelter-hearth')).toBe(true);
    expect(SHELTER_HEARTH_HDR_CAP).toBeLessThanOrEqual(0.85);
  });

  it('keeps WGSL power-free, derivative-free, strictly ordered smoothstep(lo < hi), and dual f16/f32 clean', () => {
    const f32Code = buildShelterHearthShaderWgsl(false);
    const f16Code = buildShelterHearthShaderWgsl(true);
    const flCode = buildShelterHearthFirelightShaderWgsl();
    expect(f32Code).toBe(SHELTER_HEARTH_SHADER_WGSL);
    expect(f16Code).toBe(SHELTER_HEARTH_SHADER_F16_WGSL);
    expect(flCode).toBe(SHELTER_HEARTH_FIRELIGHT_SHADER_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');
    expect(f16Code).toContain('alias shf16 = f16;');
    expect(f32Code).toContain('alias shf16 = f32;');
    expect(f32Code).toContain('fn shFlameFbm(');
    expect(f32Code).toContain('fn shFlameTongue(');
    expect(f32Code).toContain('fn shFlameBlackbody(');
    expect(flCode).toContain('fn vsFirelight(');
    expect(flCode).toContain('fn fsFirelight(');
    expect(flCode).toContain('fn reconstructFirelightNormal(');
    expect(flCode).toContain('fn clampFirelightHdr(');
    expect(flCode).toContain('var depthTex: texture_depth_2d;');

    for (const src of [f32Code, f16Code, flCode]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      // Pin every numeric smoothstep(lo, hi, ...) strictly to lo < hi.
      const matches = src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g);
      let checked = 0;
      for (const m of matches) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(src === flCode ? 3 : 12);
    }

    expect(SHELTER_HEARTH_FIRELIGHT_HDR_CAP).toBeLessThanOrEqual(0.85);
    expect(shelterHearthFirelightRadiusM(0.5)).toBe(SHELTER_HEARTH_FIRELIGHT_MIN_RADIUS_M);
    expect(shelterHearthFirelightRadiusM(1.6)).toBeCloseTo(13.6, 4);
    expect(shelterHearthFirelightRadiusM(5.5)).toBe(SHELTER_HEARTH_FIRELIGHT_MAX_RADIUS_M);
  });

  it('enforces O’Neill Option B even 6 & odd 3 glass-strip exclusion with radius margin', () => {
    const base = debugRing();
    const openRing: RingSpec = { ...base, ends: 'rim', bands: 6 };
    const optionA: RingSpec = {
      ...base,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
      ends: 'caps',
      bands: 0,
    };
    const optionB6: RingSpec = { ...optionA, bands: 6 };
    const optionB3: RingSpec = { ...optionA, bands: 3 };
    const circ = optionB6.circumferenceM;

    // Open ring & Option A never exclude.
    expect(isShelterHearthInOneillWindow(openRing, circ * 0.25, 6)).toBe(false);
    expect(isShelterHearthInOneillWindow(optionA, circ * 0.25, 6)).toBe(false);

    // Even 6 & odd 3 normalize identically to 3L + 3W:
    // Land strip centers: 1/12, 5/12, 9/12; Window strip centers: 3/12, 7/12, 11/12.
    for (const r of [optionB6, optionB3]) {
      expect(isShelterHearthInOneillWindow(r, circ * (1 / 12), 6)).toBe(false);
      expect(isShelterHearthInOneillWindow(r, circ * (5 / 12), 6)).toBe(false);
      expect(isShelterHearthInOneillWindow(r, circ * (3 / 12), 6)).toBe(true);
      expect(isShelterHearthInOneillWindow(r, circ * (7 / 12), 6)).toBe(true);
      // Near land/window boundary (1/6 - 0.005) excluded by safety margin!
      expect(isShelterHearthInOneillWindow(r, circ * (1 / 6 - 0.005), 6)).toBe(true);
    }
  });

  it('enforces strict vacuum honesty, frustum culling, wrecked/altitude skips, and packs within CPU budget', async () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.0 },
    };
    expect(isShelterHearthVacuum(ring)).toBe(false);
    expect(isShelterHearthVacuum(vacuumRing)).toBe(true);
    expect(isShelterHearthVacuum(ring, 0.01)).toBe(true);

    const out = new Float32Array(SHELTER_HEARTH_MAX_INSTANCES * SHELTER_HEARTH_INSTANCE_FLOATS);
    const scratch = createShelterHearthScratch();
    const res = createShelterHearthPackResult();

    const hearths: ShelterHearthSource[] = [
      // Ahead of camera with combustion + beacon.
      { s: 1045, u: 0, h: 10, warmth: 0.9, beaconLit: true, smokeDensity: 0.85 },
      // Ahead of camera, pure woodfire without electric beacon -> skipped in vacuum.
      { s: 1080, u: 4, h: 10, warmth: 0.85, beaconLit: false, smokeDensity: 0.9 },
      // Behind camera -> frustum-culled.
      { s: 800, u: 0, h: 10, warmth: 0.9, beaconLit: true },
    ];

    // Atmospheric mode: both forward hearths pack, behind hearth frustum-culled.
    packShelterHearthsInto(
      out,
      scratch,
      res,
      ring,
      1000,
      0,
      20,
      0,
      -0.1,
      1.15,
      16 / 9,
      hearths,
      flatGround,
      true,
    );
    expect(res.skipReason).toBe('ok');
    expect(res.visibleCount).toBe(2);
    expect(res.vacuumMode).toBe(false);
    expect(res.frustumCulled).toBe(1);
    expect(out[5]).toBeGreaterThan(0.8); // combustionWarmth
    expect(out[7]).toBeGreaterThan(0.8); // smokeDensity
    expect(out[9]).toBe(0); // vacuumMode = 0

    // Vacuum mode: combustion warmth & smoke strictly 0; beacon-less hearth skipped!
    packShelterHearthsInto(
      out,
      scratch,
      res,
      vacuumRing,
      1000,
      0,
      20,
      0,
      -0.1,
      1.15,
      16 / 9,
      hearths,
      flatGround,
      true,
    );
    expect(res.skipReason).toBe('ok');
    expect(res.visibleCount).toBe(1);
    expect(res.vacuumMode).toBe(true);
    expect(out[5]).toBe(0); // combustionWarmth strictly 0 in vacuum!
    expect(out[6]).toBeGreaterThan(0.8); // electric induction beacon remains lit!
    expect(out[7]).toBe(0); // smokeDensity strictly 0 in vacuum!
    expect(out[9]).toBe(1); // vacuumMode = 1

    // Explicit empty array skips cleanly with 0 draws.
    packShelterHearthsInto(
      out,
      scratch,
      res,
      ring,
      1000,
      0,
      20,
      0,
      -0.1,
      1.15,
      16 / 9,
      [],
      flatGround,
      true,
    );
    expect(res.skipReason).toBe('no-hearths');
    expect(res.visibleCount).toBe(0);

    // High-altitude & wrecked skips.
    packShelterHearthsInto(
      out,
      scratch,
      res,
      ring,
      1000,
      0,
      SHELTER_HEARTH_MAX_AGL_M + 50,
      0,
      -0.1,
      1.15,
      16 / 9,
      hearths,
      flatGround,
      true,
    );
    expect(res.skipReason).toBe('high-altitude');
    expect(res.visibleCount).toBe(0);

    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    packShelterHearthsInto(
      out,
      scratch,
      res,
      wrecked,
      1000,
      0,
      20,
      0,
      -0.1,
      1.15,
      16 / 9,
      hearths,
      flatGround,
      true,
    );
    expect(res.skipReason).toBe('wrecked');
    expect(res.visibleCount).toBe(0);

    // Rule-9 zero-alloc CPU budget (real target < 0.05 ms/frame; 10x CI cap = 0.50 ms).
    const manyHearths: ShelterHearthSource[] = Array.from({ length: 48 }, (_, i) => ({
      s: 1020 + i * 18,
      u: ((i % 7) - 3) * 12,
      h: 10,
      warmth: 0.85,
      beaconLit: true,
    }));
    const N = 200;
    const budget = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packShelterHearthsInto(
            out,
            scratch,
            res,
            ring,
            1000,
            0,
            20,
            0,
            -0.1,
            1.15,
            16 / 9,
            manyHearths,
            flatGround,
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perFrameRaw = budget.ms / N;
    const perFrameNorm = budget.normalisedMs / N;
    console.info(
      `packShelterHearthsInto(48) raw=${perFrameRaw.toFixed(4)}ms norm=${perFrameNorm.toFixed(4)}ms (factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(perFrameNorm).toBeLessThan(0.5);
  });

  it('compiles shader-f16 & f32 fallback, applies scaled viewport on coalesced & standalone paths, freezes reducedMotion, and cleans up in destroy()', async () => {
    const ring = debugRing();
    for (const hasF16 of [true, false]) {
      const { device, createdShaders, destroyed } = makeMockDevice(hasF16);
      const pass = createShelterHearthPass({
        heightSampler: flatGround,
        hearths: [{ s: 1040, u: 0, h: 10, warmth: 0.9, beaconLit: true }],
      });
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.getStats().usingF16).toBe(hasF16);
      expect(createdShaders[0]?.includes('enable f16;')).toBe(hasF16);

      // Coalesced sharedColorPass path with scaled internalWidth/internalHeight.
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
        timeS: 42.5,
        dtS: 0.016,
        quality: 'high',
        origin: { absS: 1000, u: 0, h: 22 },
        ring,
        view: {
          ts0: 0,
          s: 1000,
          u: 0,
          h: 22,
          yaw: 0,
          pitch: -0.15,
          fovRad: 1.15,
          timeS: 42.5,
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
      expect(sharedDraw).toHaveBeenCalledWith(SHELTER_HEARTH_VERTS_PER_INSTANCE, 1, 0, 0);
      expect(sharedDraw).toHaveBeenCalledTimes(2); // deferred firelight + flame billboard in same pass
      expect(pass.getStats().lastCoalesced).toBe(true);
      expect(pass.getStats().firelightDrawCalls).toBe(1);
      expect(pass.getStats().drawCalls).toBe(2);
      expect(pass.getLastUniforms()[0]).toBeCloseTo(42.5, 4);
      expect(pass.getLastUniforms()[20]).toBe(1); // Hero quality tier
      expect(pass.getLastUniforms()[21]).toBe(1); // firelight enabled

      // Laptop quality tier + firelight toggle drops to 1 draw call cleanly.
      pass.setFirelightEnabled(false);
      sharedDraw.mockClear();
      pass.encode({ ...baseCtx, quality: 'low' });
      expect(sharedDraw).toHaveBeenCalledTimes(1);
      expect(pass.getStats().firelightDrawCalls).toBe(0);
      expect(pass.getStats().drawCalls).toBe(1);
      expect(pass.getLastUniforms()[20]).toBe(0); // Laptop quality tier
      expect(pass.getLastUniforms()[21]).toBe(0);
      pass.setFirelightEnabled(true);

      // Standalone path + reducedMotion freeze.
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
      expect(standaloneDraw).toHaveBeenCalledWith(SHELTER_HEARTH_VERTS_PER_INSTANCE, 1, 0, 0);
      expect(standaloneEnd).toHaveBeenCalledTimes(1);
      expect(pass.getStats().lastCoalesced).toBe(false);
      expect(pass.getLastUniforms()[0]).toBe(0); // animTimeS strictly 0 under reducedMotion
      expect(pass.getLastUniforms()[11]).toBe(1);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(pass.getStats().usingF16).toBe(false);
      expect(destroyed).toContain('shelter-hearth.uniforms');
      expect(destroyed).toContain('shelter-hearth.instances');
    }
  });

  it('normalizes defaulted Option B oneill-banded-v1, enforces f32 NaN-safe HDR cap & f16 clamps, and uploads 0 bytes on steady-state reducedMotion frames', async () => {
    for (const src of [SHELTER_HEARTH_SHADER_WGSL, SHELTER_HEARTH_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampShelterHearthHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32>');
      expect(src).toContain('fn safeShNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32>');
      expect(src).toContain('0.0, 64.0');
      expect(src).toContain('vec3<f32>(64.0)');
      const codeOnly = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dFdx|dFdy|dpdx|dpdy|fwidth)\s*\(/);
    }

    const base = debugRing();
    const defaultedOptionB: RingSpec = {
      ...base,
      radiusM: 3200,
      circumferenceM: 20_480,
      widthM: 24_000,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const nanOptionB = { ...defaultedOptionB, bands: Number.NaN } as unknown as RingSpec;
    const optionA: RingSpec = { ...defaultedOptionB, bands: 1 };

    expect(shelterHearthOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(shelterHearthOneillBandPairCount(nanOptionB)).toBe(3);
    expect(shelterHearthOneillBandPairCount(optionA)).toBe(0);
    expect(shelterHearthOneillBandPairCount(base)).toBe(0);

    const circ = defaultedOptionB.circumferenceM;
    const landPos = fromAbsS(circ * (1 / 12), circ, 0, 10);
    const windowPos = fromAbsS(circ * (3 / 12), circ, 0, 10);
    const wrappedWindowPos = {
      ts0: 1,
      s: circ * (3 / 12) - TILE_BASE_M,
      u: 0,
      h: 10,
    };

    expect(isShelterHearthInOneillWindow(defaultedOptionB, circ * (1 / 12), 6)).toBe(false);
    expect(isShelterHearthInOneillWindow(defaultedOptionB, circ * (3 / 12), 6)).toBe(true);
    expect(isShelterHearthInOneillWindow(nanOptionB, circ * (3 / 12), 6)).toBe(true);
    expect(isShelterHearthPosInOneillWindow(defaultedOptionB, landPos, 6)).toBe(false);
    expect(isShelterHearthPosInOneillWindow(defaultedOptionB, windowPos, 6)).toBe(true);
    expect(isShelterHearthPosInOneillWindow(defaultedOptionB, wrappedWindowPos, 6)).toBe(true);
    expect(isShelterHearthPosInOneillWindow(optionA, windowPos, 6)).toBe(false);

    // 0-byte steady-state reducedMotion upload skip (uniforms + instances).
    const { device, writtenBuffers } = makeMockDevice(true);
    const pass = createShelterHearthPass({
      reducedMotion: true,
      heightSampler: flatGround,
      hearths: [{ s: 1040, u: 0, h: 10, warmth: 0.9, beaconLit: true }],
    });
    pass.setDebugOverride({ skyLight: 0.08 });
    await pass.init(device, base);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    const sharedPass = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const ctx: HifiFrameContext = {
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      dtS: 0.016,
      quality: 'high',
      origin: { absS: 1000, u: 0, h: 22 },
      ring: base,
      view: {
        ts0: 0,
        s: 1000,
        u: 0,
        h: 22,
        yaw: 0,
        pitch: -0.15,
        fovRad: 1.15,
        timeS: 10,
      } as unknown as HifiFrameContext['view'],
      sharedColorPass: {
        encoder: sharedPass as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    };

    pass.encode(ctx);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.getStats().lastUploadedBytes).toBe(pass.lastUploadedBytes);
    const writesAfterFirst = writtenBuffers.length;

    // Second frame with advancing ctx.timeS under reducedMotion === true uploads 0 bytes!
    pass.encode({ ...ctx, timeS: 75 });
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(writtenBuffers.length).toBe(writesAfterFirst);

    // Turning reducedMotion off immediately resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({ ...ctx, timeS: 76 });
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writtenBuffers.length).toBe(writesAfterFirst + 1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
