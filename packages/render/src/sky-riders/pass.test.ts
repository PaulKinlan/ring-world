// Node unit, geometry, determinism, lifecycle & budget tests for `SkyRidersPass`
// (`?flags=sky-riders`, order 236).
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
import { buildSkyRiderMesh } from './mesh.ts';
import * as localPassModule from './pass.ts';
import createSkyRidersPass, {
  buildSkyRidersShaderWgsl,
  flag,
  SKY_RIDERS_SHADER_F16_WGSL,
  SKY_RIDERS_SHADER_WGSL,
  SkyRidersPass,
} from './pass.ts';
import {
  createSkyRidersPackScratch,
  packSkyRidersInto,
  SKY_RIDER_INSTANCE_BYTES,
  SKY_RIDER_INSTANCE_FLOATS,
  SKY_RIDER_VERTEX_FLOATS,
  SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  SKY_RIDERS_FLAG,
  SKY_RIDERS_MAX_CRAFT,
  SKY_RIDERS_MAX_HDR,
  SKY_RIDERS_PASS_ORDER,
  type SkyRidersPackResult,
  safeSkyRidersDeltaS,
  skyRidersSkipReason,
  wrapSkyRidersAbsS,
} from './placement.ts';

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-riders',
    seed: 0x4b5a494e524944n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeDevice(opts?: { hasF16?: boolean; throwOnBufferIndex?: number }) {
  const draws: Array<{ indexCount: number; instanceCount: number }> = [];
  let beginPassCount = 0;
  let createdBuffers = 0;
  let destroyedBuffers = 0;

  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setViewport() {},
    setScissorRect() {},
    drawIndexed(indexCount: number, instanceCount: number) {
      draws.push({ indexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: (f: string) => Boolean(opts?.hasF16 && f === 'shader-f16') },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => {
      createdBuffers++;
      if (opts?.throwOnBufferIndex !== undefined && createdBuffers === opts.throwOnBufferIndex) {
        throw new Error('mock OOM createBuffer');
      }
      return {
        size: desc.size,
        destroy() {
          destroyedBuffers++;
        },
      };
    },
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
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
    get createdBuffers() {
      return createdBuffers;
    },
    get destroyedBuffers() {
      return destroyedBuffers;
    },
  };
}

describe('SkyRidersPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=sky-riders at order 236 (between trees and groundcover)', () => {
    expect(flag).toBe(SKY_RIDERS_FLAG);
    expect(SKY_RIDERS_PASS_ORDER).toBe(PASS_ORDER.trees + 16);
    expect(SKY_RIDERS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.trees);
    expect(SKY_RIDERS_PASS_ORDER).toBeLessThan(PASS_ORDER.groundcover);

    const all = [{ id: 'sky-riders', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'sky-riders');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('sky-riders');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'sky-riders')).toBe(false);
    expect(enabledPasses(all, new Set([SKY_RIDERS_FLAG])).some((e) => e.id === 'sky-riders')).toBe(
      true,
    );

    const pass = createSkyRidersPass();
    expect(pass).toBeInstanceOf(SkyRidersPass);
    expect(pass.order).toBe(SKY_RIDERS_PASS_ORDER);
  });

  it('builds a deterministic, smooth-welded outward-CW crested flycycle mesh with helm fins, cloak ribbons & plasma chevrons within VRAM budget', () => {
    const mesh = buildSkyRiderMesh();
    const meshB = buildSkyRiderMesh();
    expect(mesh.vertices).toEqual(meshB.vertices);
    expect(mesh.indices).toEqual(meshB.indices);

    const triCount = mesh.indices.length / 3;
    const vertCount = mesh.vertices.length / SKY_RIDER_VERTEX_FLOATS;
    expect(mesh.indices.length % 3).toBe(0);
    expect(triCount).toBeGreaterThanOrEqual(300);
    expect(triCount).toBeLessThanOrEqual(900);
    expect(vertCount / triCount).toBeLessThan(1.15);

    const totalVram =
      mesh.vertices.byteLength +
      mesh.indices.byteLength +
      SKY_RIDERS_MAX_CRAFT * SKY_RIDER_INSTANCE_BYTES;
    expect(totalVram).toBeLessThan(48 * 1024);

    let maxRiderZ = 0;
    let hasCloakVerts = false;
    let hasPlasmaChevrons = false;
    let minTrailingX = 0;
    let minDot = 1;
    let minArea = Number.POSITIVE_INFINITY;

    for (let i = 0; i < mesh.indices.length; i += 3) {
      const i0 = mesh.indices[i] ?? 0;
      const i1 = mesh.indices[i + 1] ?? 0;
      const i2 = mesh.indices[i + 2] ?? 0;
      const o0 = i0 * SKY_RIDER_VERTEX_FLOATS;
      const o1 = i1 * SKY_RIDER_VERTEX_FLOATS;
      const o2 = i2 * SKY_RIDER_VERTEX_FLOATS;

      const ax = mesh.vertices[o0] ?? 0;
      const ay = mesh.vertices[o0 + 1] ?? 0;
      const az = mesh.vertices[o0 + 2] ?? 0;
      const bx = mesh.vertices[o1] ?? 0;
      const by = mesh.vertices[o1 + 1] ?? 0;
      const bz = mesh.vertices[o1 + 2] ?? 0;
      const cx = mesh.vertices[o2] ?? 0;
      const cy = mesh.vertices[o2 + 1] ?? 0;
      const cz = mesh.vertices[o2 + 2] ?? 0;

      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;
      const fnx = aby * acz - abz * acy;
      const fny = abz * acx - abx * acz;
      const fnz = abx * acy - aby * acx;
      const fLen = Math.hypot(fnx, fny, fnz);
      expect(fLen).toBeGreaterThan(1e-6);
      minArea = Math.min(minArea, 0.5 * fLen);

      for (const off of [o0, o1, o2]) {
        const px = mesh.vertices[off] ?? 0;
        const pz = mesh.vertices[off + 2] ?? 0;
        const part = mesh.vertices[off + 3] ?? 0;
        const nx = mesh.vertices[off + 4] ?? 0;
        const ny = mesh.vertices[off + 5] ?? 0;
        const nz = mesh.vertices[off + 6] ?? 0;
        const band = mesh.vertices[off + 7] ?? 0;

        expect(Number.isFinite(px)).toBe(true);
        expect(Number.isFinite(pz)).toBe(true);
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
        const dot = (fnx * nx + fny * ny + fnz * nz) / fLen;
        minDot = Math.min(minDot, dot);
        expect(dot).toBeGreaterThan(0.5);

        if (Math.abs(part - 0.22) < 0.02) {
          maxRiderZ = Math.max(maxRiderZ, pz);
        }
        if (part >= 0.4 && part <= 0.78) hasCloakVerts = true;
        if (band > 0.75 && px < -0.5) {
          hasPlasmaChevrons = true;
          minTrailingX = Math.min(minTrailingX, px);
        }
      }
    }

    // Pointed cat ears reach z > 0.43; twin cloak ribbons & trailing chevrons past x < -1.0 exist.
    expect(maxRiderZ).toBeGreaterThan(0.43);
    expect(hasCloakVerts).toBe(true);
    expect(hasPlasmaChevrons).toBe(true);
    expect(minTrailingX).toBeLessThan(-1.0);
    expect(minDot).toBeGreaterThan(0.5);
    expect(minArea).toBeGreaterThan(1e-7);
    console.info(
      `[sky-riders] mesh: verts=${vertCount}, tris=${triCount}, v/t=${(vertCount / triCount).toFixed(3)}, meshBytes=${mesh.vertices.byteLength + mesh.indices.byteLength}, totalVram=${totalVram} (${(totalVram / 1024).toFixed(2)} KiB), minDot=${minDot.toFixed(4)}, minArea=${minArea.toExponential(3)}`,
    );
  });

  it('fast-skips airless/wrecked rings, packs wrap-safe 3-to-5-craft patrols, and enforces O’Neill Option B exclusion & ceiling', () => {
    const ring = debugRing();
    expect(skyRidersSkipReason(ring)).toBe('none');
    expect(skyRidersSkipReason(null)).toBe('uninhabitable');

    const airless: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } };
    expect(skyRidersSkipReason(airless)).toBe('uninhabitable');

    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    expect(skyRidersSkipReason(wrecked)).toBe('uninhabitable');

    const sA = createSkyRidersPackScratch();
    const sB = createSkyRidersPackScratch();
    const resA: SkyRidersPackResult = { craftCount: 0, patrolCount: 0 };
    const resB: SkyRidersPackResult = { craftCount: 0, patrolCount: 0 };
    const camPreWrap: RingPos = { ts0: 0, s: 180, u: 0, h: 120 };
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const camWrapped: RingPos = { ts0: tilesAround, s: 180, u: 0, h: 120 };

    const countA = packSkyRidersInto(
      ring,
      camPreWrap,
      0.25,
      1.2,
      SKY_RIDERS_DEFAULT_DRAW_DIST_M,
      14.5,
      sA,
      () => 30.0,
      resA,
    );
    const countB = packSkyRidersInto(
      ring,
      camWrapped,
      0.25,
      1.2,
      SKY_RIDERS_DEFAULT_DRAW_DIST_M,
      14.5,
      sB,
      () => 30.0,
      resB,
    );

    expect(countA).toBeGreaterThanOrEqual(6);
    expect(resA.patrolCount).toBeGreaterThanOrEqual(2);
    expect(countB).toBe(countA);
    expect(resB.patrolCount).toBe(resA.patrolCount);
    for (let i = 0; i < countA * SKY_RIDER_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // Non-finite camera inputs fail safely to 0 craft.
    expect(
      packSkyRidersInto(ring, { ts0: 0, s: Number.NaN, u: 0, h: 100 }, 0, 1.2, 2400, 0, sA),
    ).toBe(0);

    // Extreme ts0 = 1e305 wraps overflow-safely without NaN and still packs finite craft!
    const hugeWrapped = wrapSkyRidersAbsS({ ts0: 1e305, s: 120 }, ring.circumferenceM);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(ring.circumferenceM);
    expect(safeSkyRidersDeltaS(ring.circumferenceM - 20, 15, ring.circumferenceM)).toBeCloseTo(
      35,
      5,
    );
    expect(
      packSkyRidersInto(
        ring,
        { ts0: 1e305, s: 180, u: 0, h: 120 },
        0,
        Math.PI * 0.99,
        2_400,
        0,
        sA,
        () => 25.0,
      ),
    ).toBeGreaterThanOrEqual(3);

    // O'Neill Option B cylinder (both explicit bands=6 and defaulted oneill-banded-v1):
    // altitude cap & zero craft inside glass window strips!
    const cyl = cylinderRing();
    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    for (const spec of [cyl, defaultedCyl]) {
      const sCyl = createSkyRidersPackScratch();
      const camCyl: RingPos = { ts0: 10, s: 40, u: 0, h: 110 };
      const cylCount = packSkyRidersInto(
        spec,
        camCyl,
        0,
        Math.PI * 0.99,
        2_400,
        8.0,
        sCyl,
        () => 25.0,
      );
      expect(cylCount).toBeGreaterThanOrEqual(3);
      const maxCap = Math.min(340, Math.max(75, spec.radiusM * 0.36)) + 0.01;
      const camCylAbsS = wrapSkyRidersAbsS(camCyl, spec.circumferenceM);
      for (let i = 0; i < cylCount; i++) {
        const o = i * SKY_RIDER_INSTANCE_FLOATS;
        const craftDs = sCyl.instances[o] ?? 0;
        const craftH = sCyl.instances[o + 2] ?? 0;
        const craftAbsS = floorMod(camCylAbsS + craftDs, spec.circumferenceM);
        expect(isOneillWindowStrip(spec, craftAbsS / spec.circumferenceM)).toBe(false);
        expect(craftH).toBeGreaterThanOrEqual(40);
        expect(craftH).toBeLessThanOrEqual(maxCap);
      }
    }
  });

  it('enforces WGSL invariants: f16/f32 parity, zero scale shrinking, zero pow/derivatives/barriers, reducedMotion freeze', () => {
    const f32Wgsl = SKY_RIDERS_SHADER_WGSL;
    const f16Wgsl = buildSkyRidersShaderWgsl(true);

    expect(f16Wgsl).toBe(SKY_RIDERS_SHADER_F16_WGSL);
    expect(SKY_RIDERS_MAX_HDR).toBe(3.2);
    expect(f32Wgsl).toContain('alias sr_f16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias sr_f16 = f16;');
    expect(f32Wgsl).toContain('const SR_MAX_HDR: f32 = 3.2;');
    expect(f32Wgsl).toContain('clampSkyRidersHdr(');
    expect(f32Wgsl).not.toMatch(/scaleM\s*\*\s*distFade/);
    expect(f32Wgsl).toContain('srIgnDither(in.clipPos.xy) > distFade');
    expect(f32Wgsl).toContain('motionScale');

    const bodyStart = f32Wgsl.indexOf('fn clampSkyRidersHdr');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
    expect(bodyNoComments).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
  });

  it('handles headless init (zero WebGPU globals), f16 fallback, #initToken preemption, OOM cleanup, coalescing, 0-byte reducedMotion dedup, and CPU budget', async () => {
    const ring = debugRing();

    // 1. OOM during init cleans up already-created buffers cleanly (with zero WebGPU globals!).
    const oomFake = makeFakeDevice({ throwOnBufferIndex: 3 });
    const oomPass = new SkyRidersPass();
    await expect(oomPass.init(oomFake.device, ring)).rejects.toThrow('mock OOM');
    expect(oomFake.destroyedBuffers).toBe(2);

    // 1b. shader-f16 pipeline failure falls back cleanly to f32 without throwing.
    const fbFake = makeFakeDevice({ hasF16: true });
    let fbPipeCalls = 0;
    (
      fbFake.device as unknown as {
        createRenderPipelineAsync: () => Promise<GPURenderPipeline>;
      }
    ).createRenderPipelineAsync = async () => {
      fbPipeCalls++;
      if (fbPipeCalls === 1) throw new Error('simulated f16 compile error');
      return {} as GPURenderPipeline;
    };
    const fbPass = new SkyRidersPass();
    await fbPass.init(fbFake.device, ring);
    expect(fbPass.usesShaderF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    expect(fbPipeCalls).toBe(2);
    fbPass.destroy();

    // 2. #initToken preemption when destroy() runs while pipeline compiles.
    let resolvePipe!: (p: GPURenderPipeline) => void;
    const slowFake = makeFakeDevice();
    (
      slowFake.device as unknown as {
        createRenderPipelineAsync: () => Promise<GPURenderPipeline>;
      }
    ).createRenderPipelineAsync = () =>
      new Promise((r) => {
        resolvePipe = r;
      });
    const preemptPass = new SkyRidersPass();
    const initPromise = preemptPass.init(slowFake.device, ring);
    preemptPass.destroy();
    resolvePipe({} as GPURenderPipeline);
    await initPromise;
    expect(slowFake.createdBuffers).toBe(0);

    // 3. Coalesced writable depth vs read-only depth fallback, standalone viewport, & 0-byte dedup.
    const fake = makeFakeDevice({ hasF16: true });
    const writeSpy = vi.spyOn(fake.device.queue, 'writeBuffer');
    const pass = new SkyRidersPass();
    pass.setGroundSampler(() => 25.0);
    await pass.init(fake.device, ring);
    expect(pass.usesShaderF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    writeSpy.mockClear();

    const view = emptyViewState();
    view.h = 120;
    view.fovRad = 1.2;
    const sharedEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
    const hifiCtx: HifiFrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10.0,
      dtS: 1 / 60,
      quality: 'high',
      width: 1920,
      height: 1080,
      targets: { internalWidth: 1280, internalHeight: 720 } as HifiFrameContext['targets'],
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
      prepassRan: false,
    };

    // Coalesces into writable sharedColorPass even without standalone colorView/depthView/encoder.
    pass.encode({
      ...hifiCtx,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      encoder: undefined as unknown as GPUCommandEncoder,
    });
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
    expect(pass.stats.lastPatrolCount).toBeGreaterThanOrEqual(1);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(fake.beginPassCount).toBe(0);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // Steady-state reducedMotion uploads 0 bytes on consecutive frames with advancing timeS!
    pass.setReducedMotion(true);
    const rmCtx: HifiFrameContext = {
      ...hifiCtx,
      view: { ...view, fovRad: Math.PI * 0.99 },
      timeS: 10.0,
    };
    pass.encode(rmCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    writeSpy.mockClear();
    pass.encode({ ...rmCtx, timeS: 42.5 });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeSpy).not.toHaveBeenCalled();
    pass.setReducedMotion(false);

    // Missing standalone beginRenderPass skips BEFORE writeBuffer.
    writeSpy.mockClear();
    const badStandaloneCtx: HifiFrameContext = {
      ...hifiCtx,
      timeS: 12.0,
      sharedColorPass: undefined,
      encoder: {} as unknown as GPUCommandEncoder,
    };
    pass.encode(badStandaloneCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeSpy).not.toHaveBeenCalled();

    // Refuses read-only sharedColorPass (falls back to standalone pass & applies internal viewport).
    const standaloneVp = vi.fn();
    const standaloneSc = vi.fn();
    const roCtx: HifiFrameContext = {
      ...hifiCtx,
      encoder: {
        beginRenderPass: () => {
          const enc = fake.encoder.beginRenderPass({} as GPURenderPassDescriptor);
          enc.setViewport = standaloneVp;
          enc.setScissorRect = standaloneSc;
          return enc;
        },
      } as unknown as GPUCommandEncoder,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    };
    pass.encode(roCtx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(fake.beginPassCount).toBe(1);
    expect(standaloneVp).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(standaloneSc).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // Airless ring -> strict 0-draw fast-skip.
    pass.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.0 } });
    pass.encode(hifiCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('uninhabitable');

    // Disabled -> strict 0-draw fast-skip.
    pass.setRing(ring);
    pass.setEnabled(false);
    pass.encode(hifiCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('disabled');

    // Idempotent destroy().
    pass.destroy();
    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(fake.destroyedBuffers).toBe(4);

    // Rule-9 CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const scratch = createSkyRidersPackScratch();
    const res: SkyRidersPackResult = { craftCount: 0, patrolCount: 0 };
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 130 };
    const bench = await measureBudget(() => {
      packSkyRidersInto(
        ring,
        cam,
        0.3,
        1.2,
        SKY_RIDERS_DEFAULT_DRAW_DIST_M,
        15.0,
        scratch,
        undefined,
        res,
      );
    });
    console.log(
      `[sky-riders] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });
});
