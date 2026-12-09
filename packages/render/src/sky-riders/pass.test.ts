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
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import { buildSkyRiderMesh } from './mesh.ts';
import createSkyRidersPass, {
  buildSkyRidersShaderWgsl,
  flag,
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
  SKY_RIDERS_PASS_ORDER,
  type SkyRidersPackResult,
  skyRidersSkipReason,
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
  const draws: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const pipelines: string[] = [];
  let beginPassCount = 0;
  let createdBuffers = 0;
  let destroyedBuffers = 0;

  const makePassEncoder = () => ({
    setPipeline(p: { label?: string }) {
      pipelines.push(p?.label ?? '');
    },
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setViewport(x: number, y: number, w: number, h: number, minD: number, maxD: number) {
      viewports.push([x, y, w, h, minD, maxD]);
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      scissors.push([x, y, w, h]);
    },
    drawIndexed(
      indexCount: number,
      instanceCount: number,
      _firstIndex = 0,
      _baseVertex = 0,
      firstInstance = 0,
    ) {
      draws.push({ indexCount, instanceCount, firstInstance });
    },
    end() {},
  });

  const device = {
    features: { has: (f: string) => Boolean(opts?.hasF16 && f === 'shader-f16') },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ label: desc?.label }),
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => ({
      label: desc?.label,
    }),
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
    viewports,
    scissors,
    pipelines,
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

    const all = discoverPasses();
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

  it('builds a valid outward-CW cat-folk flycycle mesh with ears, cloak ribbons & plasma chevrons within VRAM budget', () => {
    const mesh = buildSkyRiderMesh();
    expect(mesh.indices.length).toBeGreaterThanOrEqual(240);
    expect(mesh.indices.length % 3).toBe(0);

    const totalVram =
      mesh.vertices.byteLength +
      mesh.indices.byteLength +
      SKY_RIDERS_MAX_CRAFT * SKY_RIDER_INSTANCE_BYTES;
    expect(totalVram).toBeLessThan(64 * 1024);

    let maxRiderZ = 0;
    let hasCloakVerts = false;
    let hasPlasmaChevrons = false;
    let minTrailingX = 0;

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

      for (const off of [o0, o1, o2]) {
        const px = mesh.vertices[off] ?? 0;
        const pz = mesh.vertices[off + 2] ?? 0;
        const part = mesh.vertices[off + 3] ?? 0;
        const band = mesh.vertices[off + 7] ?? 0;
        if (Math.abs(part - 0.22) < 0.02) {
          maxRiderZ = Math.max(maxRiderZ, pz);
        }
        if (part >= 0.4 && part <= 0.78) hasCloakVerts = true;
        if (band > 0.75 && px < -0.5) {
          hasPlasmaChevrons = true;
          minTrailingX = Math.min(minTrailingX, px);
        }
      }

      const nx = mesh.vertices[o0 + 4] ?? 0;
      const ny = mesh.vertices[o0 + 5] ?? 0;
      const nz = mesh.vertices[o0 + 6] ?? 0;
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);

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
      expect((fnx * nx + fny * ny + fnz * nz) / fLen).toBeGreaterThan(0.99);
    }

    // Pointed cat ears reach z > 0.43; twin cloak ribbons & trailing chevrons past x < -1.0 exist.
    expect(maxRiderZ).toBeGreaterThan(0.43);
    expect(hasCloakVerts).toBe(true);
    expect(hasPlasmaChevrons).toBe(true);
    expect(minTrailingX).toBeLessThan(-1.0);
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

    // O'Neill Option B cylinder: altitude cap & zero craft inside glass window strips!
    const cyl = cylinderRing();
    const sCyl = createSkyRidersPackScratch();
    const camCyl: RingPos = { ts0: 10, s: 40, u: 0, h: 110 };
    const cylCount = packSkyRidersInto(
      cyl,
      camCyl,
      0,
      Math.PI * 0.99,
      2_400,
      8.0,
      sCyl,
      () => 25.0,
    );
    expect(cylCount).toBeGreaterThanOrEqual(3);
    const maxCap = Math.min(340, Math.max(75, cyl.radiusM * 0.36)) + 0.01;
    const camCylAbsS = floorMod(camCyl.ts0 * TILE_BASE_M + camCyl.s, cyl.circumferenceM);
    for (let i = 0; i < cylCount; i++) {
      const o = i * SKY_RIDER_INSTANCE_FLOATS;
      const craftDs = sCyl.instances[o] ?? 0;
      const craftH = sCyl.instances[o + 2] ?? 0;
      const craftAbsS = floorMod(camCylAbsS + craftDs, cyl.circumferenceM);
      expect(isOneillWindowStrip(cyl, craftAbsS / cyl.circumferenceM)).toBe(false);
      expect(craftH).toBeGreaterThanOrEqual(40);
      expect(craftH).toBeLessThanOrEqual(maxCap);
    }
  });

  it('enforces WGSL invariants: f16/f32 parity, zero scale shrinking, zero pow/derivatives/barriers, reducedMotion freeze', () => {
    const f32Wgsl = SKY_RIDERS_SHADER_WGSL;
    const f16Wgsl = buildSkyRidersShaderWgsl(true);

    expect(f32Wgsl).toContain('alias sr_f16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias sr_f16 = f16;');
    expect(f32Wgsl).not.toMatch(/scaleM\s*\*\s*distFade/);
    expect(f32Wgsl).toContain('srIgnDither(in.clipPos.xy) > distFade');
    expect(f32Wgsl).toContain('fn fsSkyRiderOpaque(');
    expect(f32Wgsl).toContain('fn fsSkyRider(');
    expect(f32Wgsl).toContain('motionScale');

    // Hardware Early-Z opaque entry point must have zero `discard;` in its AST.
    const opaqueStart = f32Wgsl.indexOf('fn fsSkyRiderOpaque(');
    const ditherStart = f32Wgsl.indexOf('fn fsSkyRider(');
    expect(opaqueStart).toBeGreaterThan(0);
    expect(ditherStart).toBeGreaterThan(opaqueStart);
    expect(f32Wgsl.slice(opaqueStart, ditherStart)).not.toMatch(/\bdiscard\b/);

    const bodyStart = f32Wgsl.indexOf('fn srIgnDither');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
  });

  it('handles #initToken preemption, catch buffer cleanup, safe coalescing, and meets CPU packing budget', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    try {
      const ring = debugRing();

      // 1. OOM during init cleans up already-created buffers cleanly.
      const oomFake = makeFakeDevice({ throwOnBufferIndex: 3 });
      const oomPass = new SkyRidersPass();
      await expect(oomPass.init(oomFake.device, ring)).rejects.toThrow('mock OOM');
      expect(oomFake.destroyedBuffers).toBe(2);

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

      // 3. Coalesced writable depth vs read-only depth fallback & airless fast-skip.
      const fake = makeFakeDevice({ hasF16: true });
      const pass = new SkyRidersPass();
      pass.setGroundSampler(() => 25.0);
      await pass.init(fake.device, ring);
      expect(pass.usesShaderF16).toBe(true);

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
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
        prepassRan: false,
      };

      // Coalesces into writable sharedColorPass (1..2 partitioned Early-Z/dither draws, 0 beginRenderPass).
      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
      expect(pass.stats.lastPatrolCount).toBeGreaterThanOrEqual(1);
      expect(pass.stats.lastDrawCalls).toBeGreaterThanOrEqual(1);
      expect(pass.stats.lastDrawCalls).toBeLessThanOrEqual(2);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(fake.beginPassCount).toBe(0);
      expect(pass.stats.lastBindGroupRebuilds).toBe(1);
      const coalescedInstances = fake.draws.reduce((sum, d) => sum + d.instanceCount, 0);
      expect(coalescedInstances).toBe(pass.stats.lastVisibleCount);

      // Opaque-range craft (distFade >= 0.995) dispatch on the zero-discard Early-Z pipeline (`sky-riders-opaque`).
      fake.pipelines.length = 0;
      pass.setDrawDistanceM(3_500);
      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
      expect(fake.pipelines).toContain('sky-riders-opaque');
      pass.setDrawDistanceM(SKY_RIDERS_DEFAULT_DRAW_DIST_M);

      // Refuses read-only sharedColorPass (falls back to standalone pass with 5-arg HiFi viewport).
      fake.viewports.length = 0;
      fake.scissors.length = 0;
      const roCtx: HifiFrameContext = {
        ...hifiCtx,
        targets: { internalWidth: 640, internalHeight: 360 } as HifiFrameContext['targets'],
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
      };
      pass.encode(roCtx);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(fake.beginPassCount).toBe(1);
      expect(pass.stats.lastBindGroupRebuilds).toBe(1);
      expect(fake.viewports).toContainEqual([0, 0, 640, 360, 0, 1]);
      expect(fake.scissors).toContainEqual([0, 0, 640, 360]);

      // Missing frameUniforms -> strict 0-draw skip.
      pass.encode({ ...hifiCtx, frameUniforms: undefined as unknown as GPUBuffer });
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('empty');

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
      expect(fake.destroyedBuffers).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }

    // Rule-9 CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const ring = debugRing();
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
