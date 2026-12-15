// Node unit tests for `RimSpiresPass` (`?flags=rim-spires`, order 258):
// - Flag-gated auto-discovery & collision-free order (258: after groundcover/inscriptions, before sky/sceneCopy)
// - Outward-CW mesh geometry, sub-assembly coverage (wall, buttress, collars, spill spires, cloud-shelf), VRAM budget
// - Strict 0-draw fast-skip on O'Neill capped cylinders (`ends === 'caps'`), missing rim wall, underground, disabled
// - Wrap-safety across `s = 0 / C` seam, multi-scale Great Ring 1,600 km + orbital 1 km rim wall continuity, airless cloud suppression
// - WGSL invariants (`shader-f16`/`f32`, `CYLINDER_MATH_WGSL`, 0 `pow()`/derivatives/barriers, `reducedMotion` freeze)
// - Lifecycle (`#initToken` preemption, OOM catch cleanup, safe coalescing + read-only depth fallback, 5-arg viewport)
// - Rule-9 normalized CPU packing budget via `@arcward/perfkit` `measureBudget` (`10x` cap, 0 raw `performance.now()`)
import {
  CIRC_QUANTUM_M,
  emptyViewState,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { buildRimSpireMesh } from './mesh.ts';
import * as localPassModule from './pass.ts';
import createRimSpiresPass, {
  buildRimSpiresShaderWgsl,
  flag,
  RIM_SPIRES_SHADER_F16_WGSL,
  RIM_SPIRES_SHADER_WGSL,
  RimSpiresPass,
} from './pass.ts';
import {
  computeRimSpireSectorGrid,
  createRimSpiresPackScratch,
  packRimSpiresInto,
  RIM_SPIRE_INSTANCE_FLOATS,
  RIM_SPIRE_VERTEX_FLOATS,
  RIM_SPIRES_FLAG,
  RIM_SPIRES_PASS_ORDER,
  type RimSpiresPackResult,
  rimSpiresSkipReason,
  wrapRimSpiresAbsS,
} from './placement.ts';

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'oneill-capped-test',
    seed: 0x0e111ca95n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
    rimWallHeightM: 0,
  };
}

function greatScaleRing(): RingSpec {
  const base = debugRing();
  const targetC = 2 * Math.PI * 1.53e11;
  const C = Math.round(targetC / CIRC_QUANTUM_M) * CIRC_QUANTUM_M;
  const radiusM = C / (Math.PI * 2);
  return {
    ...base,
    name: 'great-scale-rim',
    seed: 0x475245415452494dn,
    circumferenceM: C,
    radiusM,
    widthM: 1.6e9,
    rimWallHeightM: 1.6e6,
  };
}

function mockGpuDevice(opts?: {
  hasF16?: boolean;
  failOnBufferIndex?: number;
  failF16Pipeline?: boolean;
  deferredPipeline?: { resolve: () => void };
}) {
  let bufferCount = 0;
  let destroyedBuffers = 0;
  let drawIndexedCalls = 0;
  let standalonePassCalls = 0;
  let sharedDraws = 0;
  let viewportCalls = 0;
  let writeBufferCalls = 0;
  let writeBufferBytes = 0;
  let lastShaderCode = '';

  const makeBuffer = () => {
    const idx = ++bufferCount;
    if (opts?.failOnBufferIndex && idx === opts.failOnBufferIndex) {
      throw new Error(`simulated OOM on buffer #${idx}`);
    }
    let destroyed = false;
    return {
      destroy() {
        if (!destroyed) {
          destroyed = true;
          destroyedBuffers++;
        }
      },
    } as unknown as GPUBuffer;
  };

  const makePassEncoder = (isShared: boolean) =>
    ({
      setViewport() {
        viewportCalls++;
      },
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed(_count: number, _instances: number) {
        drawIndexedCalls++;
        if (isShared) sharedDraws++;
      },
      end() {},
    }) as unknown as GPURenderPassEncoder;

  const device = {
    features: {
      has: (name: string) => (name === 'shader-f16' ? Boolean(opts?.hasF16) : false),
    },
    queue: {
      writeBuffer(
        _buf: GPUBuffer,
        _offset: number,
        data: ArrayBufferLike | ArrayBufferView,
        _dataOffset?: number,
        size?: number,
      ) {
        writeBufferCalls++;
        writeBufferBytes += size ?? (ArrayBuffer.isView(data) ? data.byteLength : data.byteLength);
      },
    },
    createShaderModule: (desc: { code: string }) => {
      lastShaderCode = desc.code;
      return {} as GPUShaderModule;
    },
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createRenderPipeline: () => {
      if (opts?.failF16Pipeline && lastShaderCode.includes('enable f16;')) {
        throw new Error('simulated f16 pipeline failure');
      }
      return {} as GPURenderPipeline;
    },
    createRenderPipelineAsync: () => {
      if (opts?.failF16Pipeline && lastShaderCode.includes('enable f16;')) {
        return Promise.reject(new Error('simulated f16 pipeline failure'));
      }
      return opts?.deferredPipeline
        ? new Promise<GPURenderPipeline>((resolve) => {
            if (opts.deferredPipeline) {
              opts.deferredPipeline.resolve = () => resolve({} as GPURenderPipeline);
            }
          })
        : Promise.resolve({} as GPURenderPipeline);
    },
    createBuffer: makeBuffer,
    createBindGroup: () => ({}) as GPUBindGroup,
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      standalonePassCalls++;
      return makePassEncoder(false);
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    sharedEncoder: makePassEncoder(true),
    counts: () => ({
      bufferCount,
      destroyedBuffers,
      drawIndexedCalls,
      standalonePassCalls,
      sharedDraws,
      viewportCalls,
      writeBufferCalls,
      writeBufferBytes,
    }),
  };
}

describe('RimSpiresPass (Node)', () => {
  const prevShaderStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
  const prevBufferUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;

  beforeAll(() => {
    // Verify RimSpiresPass requires zero browser WebGPU globals in Node.
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = undefined;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = undefined;
  });

  afterAll(() => {
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevShaderStage;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufferUsage;
  });
  it('auto-discovers strictly behind ?flags=rim-spires at order 258 (after groundcover/inscriptions, before sky/sceneCopy)', () => {
    expect(flag).toBe(RIM_SPIRES_FLAG);
    expect(RIM_SPIRES_PASS_ORDER).toBe(PASS_ORDER.groundcover + 18);
    expect(RIM_SPIRES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.groundcover + 15);
    expect(RIM_SPIRES_PASS_ORDER).toBeLessThan(260);
    expect(RIM_SPIRES_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);

    const all = [{ id: 'rim-spires', module: localPassModule }] satisfies PassEntry[];
    expect(all.some((e) => e.id === 'rim-spires')).toBe(true);
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'rim-spires')).toBe(false);
    expect(enabledPasses(all, new Set([RIM_SPIRES_FLAG])).some((e) => e.id === 'rim-spires')).toBe(
      true,
    );

    const pass = createRimSpiresPass();
    expect(pass.name).toBe('rim-spires');
    expect(pass.order).toBe(RIM_SPIRES_PASS_ORDER);
    pass.destroy();
  });

  it('builds a deterministic sculpted SmoothMeshBuilder rim-wall buttress, spill-mountain spire & cloud-shelf mesh within VRAM budget', () => {
    const a = buildRimSpireMesh();
    const b = buildRimSpireMesh();
    expect(a.vertices).toEqual(b.vertices);
    expect(a.indices).toEqual(b.indices);
    expect(a.vertexCount).toBeGreaterThan(300);
    expect(a.triangleCount).toBeGreaterThan(400);
    expect(a.triangleCount).toBeLessThanOrEqual(1_600);
    expect(a.vertexCount / a.triangleCount).toBeLessThan(1.2);
    expect(a.vertices.byteLength + a.indices.byteLength).toBeLessThan(48 * 1024);

    let hasWall = false;
    let hasCollar = false;
    let hasTalus = false;
    let hasCrag = false;
    let hasCloudShelf = false;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < a.vertexCount; i++) {
      const o = i * RIM_SPIRE_VERTEX_FLOATS;
      const x = a.vertices[o] ?? 0;
      const y = a.vertices[o + 1] ?? 0;
      const z = a.vertices[o + 2] ?? 0;
      const zone = a.vertices[o + 3] ?? 0;
      const nx = a.vertices[o + 4] ?? 0;
      const ny = a.vertices[o + 5] ?? 0;
      const nz = a.vertices[o + 6] ?? 0;
      const band = a.vertices[o + 7] ?? 0;

      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      expect(Number.isFinite(zone)).toBe(true);
      expect(Number.isFinite(band)).toBe(true);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);

      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);

      if (band < 0.14) hasWall = true;
      else if (band < 0.28) hasCollar = true;
      else if (band < 0.45) hasTalus = true;
      else if (band < 0.7) hasCrag = true;
      if (zone >= 0.75 && band > 0.8) hasCloudShelf = true;
    }

    // Verify every triangle's geometric winding aligns with ALL three smooth corner normals (`dot > 0`).
    for (let t = 0; t < a.triangleCount; t++) {
      const i0 = (a.indices[t * 3] ?? 0) * RIM_SPIRE_VERTEX_FLOATS;
      const i1 = (a.indices[t * 3 + 1] ?? 0) * RIM_SPIRE_VERTEX_FLOATS;
      const i2 = (a.indices[t * 3 + 2] ?? 0) * RIM_SPIRE_VERTEX_FLOATS;
      const ax = a.vertices[i0] ?? 0;
      const ay = a.vertices[i0 + 1] ?? 0;
      const az = a.vertices[i0 + 2] ?? 0;
      const bx = (a.vertices[i1] ?? 0) - ax;
      const by = (a.vertices[i1 + 1] ?? 0) - ay;
      const bz = (a.vertices[i1 + 2] ?? 0) - az;
      const cx = (a.vertices[i2] ?? 0) - ax;
      const cy = (a.vertices[i2 + 1] ?? 0) - ay;
      const cz = (a.vertices[i2 + 2] ?? 0) - az;
      const gx = by * cz - bz * cy;
      const gy = bz * cx - bx * cz;
      const gz = bx * cy - by * cx;
      const crossLen = Math.hypot(gx, gy, gz);
      expect(crossLen).toBeGreaterThan(1e-6);
      for (const cornerOffset of [i0, i1, i2]) {
        const nx = a.vertices[cornerOffset + 4] ?? 0;
        const ny = a.vertices[cornerOffset + 5] ?? 0;
        const nz = a.vertices[cornerOffset + 6] ?? 0;
        expect((gx * nx + gy * ny + gz * nz) / crossLen).toBeGreaterThan(0.5);
      }
    }

    expect(minX).toBeLessThanOrEqual(-0.55);
    expect(maxX).toBeGreaterThanOrEqual(0.55);
    expect(maxY).toBeGreaterThanOrEqual(0.95);
    expect(maxZ).toBeGreaterThanOrEqual(1.0);
    expect(hasWall).toBe(true);
    expect(hasCollar).toBe(true);
    expect(hasTalus).toBe(true);
    expect(hasCrag).toBe(true);
    expect(hasCloudShelf).toBe(true);
  });

  it('fast-skips O’Neill capped cylinders & underground, wraps across s=0, suppresses clouds in vacuum, and scales to 1,600 km Great Ring', () => {
    const ring = debugRing();
    const cyl = cylinderRing();
    const great = greatScaleRing();

    expect(rimSpiresSkipReason(ring, 50, 20)).toBe('none');
    expect(rimSpiresSkipReason(cyl, 50, 20)).toBe('cylinder-capped');
    expect(rimSpiresSkipReason({ ...ring, rimWallHeightM: 0 }, 50, 20)).toBe('no-rim-wall');
    expect(rimSpiresSkipReason(null, 50, 20)).toBe('no-rim-wall');
    expect(rimSpiresSkipReason(ring, 2, 20)).toBe('underground');

    const scratch = createRimSpiresPackScratch();
    const res: RimSpiresPackResult = { totalCount: 0, spinwardCount: 0, antispinwardCount: 0 };

    // Closed O'Neill cylinder -> strictly 0 instances.
    expect(packRimSpiresInto(cyl, { ts0: 0, s: 100, u: 0, h: 60 }, 0, 1.2, scratch, res)).toBe(0);

    // Open ring facing spinward (+u, yaw = PI/2) places spinward sectors with sideSign = -1.
    const countSpin = packRimSpiresInto(
      ring,
      { ts0: 0, s: 120, u: 0, h: 60 },
      Math.PI / 2,
      1.2,
      scratch,
      res,
    );
    expect(countSpin).toBeGreaterThanOrEqual(10);
    expect(res.spinwardCount).toBeGreaterThanOrEqual(10);
    for (let i = 0; i < countSpin; i++) {
      const o = i * RIM_SPIRE_INSTANCE_FLOATS;
      const du = scratch.instances[o + 1] ?? 0;
      const sideSign = scratch.instances[o + 7] ?? 0;
      // +W/2 wall (du > 0) uses sideSign = -1; -W/2 wall (du < 0) uses sideSign = +1.
      expect(sideSign).toBe(du > 0 ? -1 : 1);
      expect(scratch.instances[o + 12]).toBeGreaterThan(0.1);
    }

    // Airless open ring (`atmosphere.density = 0`) still renders rim walls/spires with cloudShelfFrac = 0.
    const airless: RingSpec = {
      ...ring,
      atmosphere: { density: 0, tintRGB: [0.5, 0.7, 1], haze: 0 },
    };
    const airlessCount = packRimSpiresInto(
      airless,
      { ts0: 0, s: 120, u: 0, h: 60 },
      Math.PI / 2,
      1.2,
      scratch,
      res,
    );
    expect(airlessCount).toBeGreaterThanOrEqual(10);
    for (let i = 0; i < airlessCount; i++) {
      const o = i * RIM_SPIRE_INSTANCE_FLOATS;
      expect(scratch.instances[o + 12]).toBe(0);
      expect(scratch.instances[o + 13]).toBe(0);
    }

    // Wrap-safety across s = 0 / C seam.
    const sA = createRimSpiresPackScratch();
    const sB = createRimSpiresPackScratch();
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const cA = packRimSpiresInto(ring, { ts0: 0, s: 80, u: 4_000, h: 90 }, 0.4, 1.2, sA);
    const cB = packRimSpiresInto(ring, { ts0: tilesAround, s: 80, u: 4_000, h: 90 }, 0.4, 1.2, sB);
    expect(cA).toBe(cB);
    expect(cA).toBeGreaterThanOrEqual(10);
    for (let i = 0; i < cA * RIM_SPIRE_INSTANCE_FLOATS; i++) {
      expect(sA.instances[i]).toBeCloseTo(sB.instances[i] ?? 0, 3);
    }

    // Overflow-safe huge `ts0` wrap parity (no `ts0 * TILE_BASE_M` float64 precision loss) & non-bigint seed safety.
    const hugeCycles = 1_000_000_000;
    expect(wrapRimSpiresAbsS(tilesAround * hugeCycles, 80, ring.circumferenceM)).toBeCloseTo(
      wrapRimSpiresAbsS(0, 80, ring.circumferenceM),
      6,
    );
    const sHuge = createRimSpiresPackScratch();
    const cHuge = packRimSpiresInto(
      { ...ring, seed: undefined as unknown as bigint },
      { ts0: tilesAround * hugeCycles, s: 80, u: 4_000, h: 90 },
      0.4,
      1.2,
      sHuge,
    );
    expect(cHuge).toBe(cA);
    for (let i = 0; i < cHuge * RIM_SPIRE_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(sHuge.instances[i])).toBe(true);
    }

    // Full Great Ring 1,600 km scale sanity (`widthM = 1.6e9`, `rimWallHeightM = 1.6e6`).
    const gridGreat = computeRimSpireSectorGrid(great);
    expect(gridGreat.rimH).toBe(1_600_000);
    expect(gridGreat.cellsAround).toBeGreaterThan(100);
    const greatCount = packRimSpiresInto(
      great,
      { ts0: 0, s: 120, u: 7.92e8, h: 500 },
      Math.PI / 2,
      1.2,
      scratch,
      res,
    );
    expect(greatCount).toBeGreaterThanOrEqual(10);
    expect(res.spinwardCount).toBeGreaterThanOrEqual(10);
    for (let i = 0; i < greatCount * RIM_SPIRE_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(scratch.instances[i])).toBe(true);
    }
  });

  it('enforces WGSL invariants: conditional f16/f32 parity, CYLINDER_MATH_WGSL, Metal-3-safe HDR clamp, zero pow/derivatives/barriers, reducedMotion freeze', () => {
    const f32Wgsl = RIM_SPIRES_SHADER_WGSL;
    const f16Wgsl = RIM_SPIRES_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildRimSpiresShaderWgsl(true));

    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias rs_f16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias rs_f16 = f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).toContain('fn vsRimSpire');
      expect(codeOnly).toContain('fn fsRimSpire');
      expect(codeOnly).toContain('fn clampRimSpiresHdr');
      expect(codeOnly).toContain('RS_MAX_HDR');
      expect(codeOnly).toContain('sincSafe');
      expect(codeOnly).toContain('motionScale');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
    }
  });

  it('handles #initToken preemption, OOM catch cleanup, safe coalescing, O’Neill/underground skips & Rule-9 CPU budget', async () => {
    const ring = debugRing();

    // 1. Preempted async init leaks 0 buffers.
    const deferred = { resolve: () => {} };
    const gpu1 = mockGpuDevice({ deferredPipeline: deferred });
    const pass1 = new RimSpiresPass();
    const pInit = pass1.init(gpu1.device, ring);
    pass1.destroy();
    deferred.resolve();
    await pInit;
    expect(gpu1.counts().bufferCount).toBe(0);

    // 2. Mid-init OOM destroys every partially allocated buffer.
    const gpuOom = mockGpuDevice({ failOnBufferIndex: 3 });
    const passOom = new RimSpiresPass();
    await expect(passOom.init(gpuOom.device, ring)).rejects.toThrow('simulated OOM');
    expect(gpuOom.counts().bufferCount).toBe(3);
    expect(gpuOom.counts().destroyedBuffers).toBe(2);

    // 2b. shader-f16 pipeline compilation failure falls back cleanly to f32 without leaking buffers.
    const gpuFallback = mockGpuDevice({ hasF16: true, failF16Pipeline: true });
    const passFallback = new RimSpiresPass();
    await passFallback.init(gpuFallback.device, ring);
    expect(passFallback.usesShaderF16).toBe(false);
    expect(passFallback.stats.lastUsedF16).toBe(false);
    passFallback.destroy();
    expect(gpuFallback.counts().destroyedBuffers).toBe(gpuFallback.counts().bufferCount);

    // 3. Coalesced draw, read-only depth fallback, upload deduplication, throwing groundSampler, missing target guard, cylinder-capped & underground skips, idempotent destroy.
    const gpu = mockGpuDevice({ hasF16: true });
    const pass = new RimSpiresPass();
    pass.setGroundSampler(() => 24.0);
    await pass.init(gpu.device, ring);
    expect(pass.usesShaderF16).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);

    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 120;
    view.u = 0;
    view.h = 80;
    view.yaw = Math.PI / 2;
    view.fovRad = 1.2;

    const baseCtx: HifiFrameContext = {
      device: gpu.device,
      encoder: gpu.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 120, u: 0, h: 0 },
      ring,
      timeS: 4.5,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: {
        encoder: gpu.sharedEncoder,
        hasDepth: true,
        hasReadOnlyDepth: false,
      },
    };

    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.stats.lastUsedF16).toBe(true);
    expect(gpu.counts().sharedDraws).toBe(1);
    expect(gpu.counts().viewportCalls).toBe(1);

    // Steady-state reducedMotion frame deduplicates both params & instances -> 0 uploaded bytes!
    pass.setReducedMotion(true);
    pass.encode(baseCtx);
    const writesAfterFreeze = gpu.counts().writeBufferCalls;
    pass.encode({ ...baseCtx, timeS: 99.5 });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(gpu.counts().writeBufferCalls).toBe(writesAfterFreeze);
    pass.setReducedMotion(false);

    // Missing standalone targets / non-callable beginRenderPass skips BEFORE writeBuffer!
    const writesBeforeMissing = gpu.counts().writeBufferCalls;
    const missingCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: undefined,
      colorView: undefined as unknown as GPUTextureView,
      timeS: 12.3,
    };
    pass.encode(missingCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(gpu.counts().writeBufferCalls).toBe(writesBeforeMissing);

    // Throwing groundSampler is isolated and does not abort encode().
    pass.setGroundSampler(() => {
      throw new Error('boom');
    });
    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    pass.setGroundSampler(() => 24.0);

    // Read-only depth sharedColorPass -> safe standalone fallback (also applies viewport!).
    const viewportBeforeRo = gpu.counts().viewportCalls;
    const roCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: {
        encoder: gpu.sharedEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    };
    pass.encode(roCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(gpu.counts().standalonePassCalls).toBe(1);
    expect(gpu.counts().viewportCalls).toBe(viewportBeforeRo + 1);

    // Underground camera (h = 5 < 24 - 12 = 12) -> strict 0-draw fast-skip.
    view.h = 5;
    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('underground');

    // Closed O'Neill cylinder -> strict 0-draw fast-skip.
    view.h = 80;
    pass.setRing(cylinderRing());
    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('cylinder-capped');

    // Disabled -> strict 0-draw fast-skip.
    pass.setRing(ring);
    pass.setEnabled(false);
    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('disabled');

    pass.destroy();
    pass.destroy(); // Idempotent destroy
    expect(gpu.counts().destroyedBuffers).toBe(4);

    // 4. Rule-9 CPU packing budget (real budget <= 0.20 ms -> 10x CI cap = 2.0 ms).
    const scratch = createRimSpiresPackScratch();
    const out: RimSpiresPackResult = { totalCount: 0, spinwardCount: 0, antispinwardCount: 0 };
    const camPos = { ts0: 0, s: 120, u: 0, h: 80 };
    const res = await measureBudget(() => {
      packRimSpiresInto(ring, camPos, Math.PI / 2, 1.2, scratch, out);
    });
    console.log(
      `[rim-spires] CPU pack: ms=${res.ms.toFixed(4)} normalised=${res.normalisedMs.toFixed(4)} (factor=${res.runnerFactor.toFixed(2)})`,
    );
    expect(res.normalisedMs).toBeLessThan(2.0);
  });
});
