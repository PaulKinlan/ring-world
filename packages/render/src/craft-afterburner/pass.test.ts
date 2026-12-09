// Unit tests for `CraftAfterburnerPass` (`?flags=craft-afterburner`, order 359):
// auto-discovery, deterministic nested cone + shock-node mesh, single (`flycycle`) vs twin
// (`ship`) nozzle layouts, cobalt -> cyan -> white-gold regime progression, wrap-safe packing,
// conditional shader-f16 WGSL hygiene, #initToken preemption, and Rule-9 measureBudget.
import { PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { AFTERBURNER_VERTEX_FLOATS, buildAfterburnerMesh } from './mesh.ts';
import {
  AFTERBURNER_UNIFORM_BYTES,
  AFTERBURNER_UNIFORM_FLOATS,
  type AfterburnerCraftState,
  CRAFT_AFTERBURNER_FLAG,
  CRAFT_AFTERBURNER_PASS_ORDER,
  packAfterburnerUniformsInto,
  resolveAfterburnerNozzleLayout,
} from './model.ts';
import createCraftAfterburnerPass, {
  buildAfterburnerShaderWgsl,
  CRAFT_AFTERBURNER_SHADER_WGSL,
  type CraftAfterburnerPass,
  flag,
} from './pass.ts';

function makeBoostingShip(s = 40, overdriveIntensity = 0): AfterburnerCraftState {
  return {
    tier: 'ship',
    mounted: true,
    pos: { ts0: 0, s, u: 0, h: 60 },
    velS: 380,
    velU: 10,
    velH: 2,
    rollRad: 0.14,
    boostIntensity: 1.0,
    overdriveIntensity,
  };
}

function makeFakeDevice(opts: { hasF16?: boolean; failBufferIndex?: number } = {}) {
  const createdBuffers: Array<{ destroy: ReturnType<typeof vi.fn>; label?: string; size: number }> =
    [];
  const shaderCodes: string[] = [];
  let bufCalls = 0;

  const device = {
    features: {
      has: vi.fn((feat: string) => Boolean(opts.hasF16 && feat === 'shader-f16')),
    },
    queue: {
      writeBuffer: vi.fn(),
    },
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return { label: 'shader' };
    }),
    createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ label: 'layout' })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      bufCalls++;
      if (opts.failBufferIndex !== undefined && bufCalls === opts.failBufferIndex) {
        throw new Error('simulated OOM');
      }
      const b = { destroy: vi.fn(), label: desc.label, size: desc.size };
      createdBuffers.push(b);
      return b;
    }),
    createRenderPipelineAsync: vi.fn(async () => ({ label: 'pipe' })),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
  } as unknown as GPUDevice;

  return { device, createdBuffers, shaderCodes };
}

describe('CraftAfterburnerPass (CPU mesh, regimes, packing, WGSL & lifecycle)', () => {
  it('auto-discovers via passes.ts behind ?flags=craft-afterburner at unused order 359 and emits clean f32/f16 WGSL', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'craft-afterburner');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(CRAFT_AFTERBURNER_FLAG);
    expect(flag).toBe('craft-afterburner');
    expect(CRAFT_AFTERBURNER_PASS_ORDER).toBe(PASS_ORDER.clouds + 49);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-afterburner')).toBe(false);
    const enabled = enabledPasses(all, new Set([flag])).find((p) => p.id === 'craft-afterburner');
    expect(enabled).toBeDefined();
    expect(enabled?.module.default().order).toBe(CRAFT_AFTERBURNER_PASS_ORDER);

    const f32Wgsl = buildAfterburnerShaderWgsl(false);
    const f16Wgsl = buildAfterburnerShaderWgsl(true);
    expect(f32Wgsl).toBe(CRAFT_AFTERBURNER_SHADER_WGSL);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias abf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias abf16 = f16;');

    for (const wgsl of [f32Wgsl, f16Wgsl]) {
      expect(wgsl).toContain('cylinderCamRelPos(');
      expect(wgsl).toContain('cylinderRotateNormal(');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(wgsl).not.toMatch(/\b(workgroupBarrier|storageBarrier)\b/);
      expect(wgsl).not.toMatch(/\bwhile\s*\(\s*true\s*\)/);
      expect(wgsl).not.toMatch(/\bdiscard\b/);
    }
  });

  it('builds a deterministic, finite, 4-byte-aligned nested cone + shock-node ring mesh', () => {
    const a = buildAfterburnerMesh();
    const b = buildAfterburnerMesh();
    expect(a.vertexCount).toBeGreaterThan(400);
    expect(a.triangleCount).toBeGreaterThan(700);
    expect(a.indices.byteLength % 4).toBe(0);
    expect(a.vertices).toEqual(b.vertices);
    expect(a.indices).toEqual(b.indices);

    const seenParts = new Set<number>();
    for (let i = 0; i < a.vertexCount; i++) {
      const o = i * AFTERBURNER_VERTEX_FLOATS;
      for (let k = 0; k < AFTERBURNER_VERTEX_FLOATS; k++) {
        expect(Number.isFinite(a.vertices[o + k])).toBe(true);
      }
      seenParts.add(a.vertices[o + 6] as number);
      const c = a.vertices[o + 1] as number;
      const s = a.vertices[o + 2] as number;
      expect(Math.abs(c * c + s * s - 1)).toBeLessThan(1e-5);
    }
    expect(seenParts).toEqual(new Set([0, 1, 2]));

    for (let i = 0; i < a.indexCount; i++) {
      expect(a.indices[i]).toBeGreaterThanOrEqual(0);
      expect(a.indices[i]).toBeLessThan(a.vertexCount);
    }
  });

  it('distinguishes single flycycle vs twin ship drives, transitions cruise -> boost -> overdrive, wraps seams, and freezes reducedMotion', () => {
    expect(AFTERBURNER_UNIFORM_BYTES).toBe(112);
    expect(AFTERBURNER_UNIFORM_BYTES % 16).toBe(0);

    expect(resolveAfterburnerNozzleLayout('flycycle')).toEqual({
      instanceCount: 1,
      wingHalfSpanM: 0,
    });
    const shipLayout = resolveAfterburnerNozzleLayout('ship', 1.75);
    expect(shipLayout.instanceCount).toBe(2);
    expect(shipLayout.wingHalfSpanM).toBeGreaterThan(2.5);

    const { spec: ring } = ringSpecFromName('amber-reach');
    const out = new Float32Array(AFTERBURNER_UNIFORM_FLOATS);
    const scratch = {
      active: false,
      reason: 'uninitialized' as const,
      instanceCount: 0,
      plumeLengthM: 0,
      boostFactor: 0,
      overdriveFactor: 0,
      plumeIntensity: 0,
    };

    // Unmounted / suit / idle skip cleanly.
    expect(
      packAfterburnerUniformsInto(
        out,
        { ...makeBoostingShip(), mounted: false },
        ring,
        { ts0: 0, s: 0, u: 0, h: 60 },
        1,
        false,
        scratch,
      ).reason,
    ).toBe('unmounted');
    expect(
      packAfterburnerUniformsInto(
        out,
        { ...makeBoostingShip(), tier: 'suit' },
        ring,
        { ts0: 0, s: 0, u: 0, h: 60 },
        1,
        false,
        scratch,
      ).reason,
    ).toBe('ineligible-tier');
    expect(
      packAfterburnerUniformsInto(
        out,
        {
          tier: 'flycycle',
          mounted: true,
          pos: { ts0: 0, s: 10, u: 0, h: 60 },
          velS: 1,
          velU: 0,
          velH: 0,
          boostIntensity: 0,
        },
        ring,
        { ts0: 0, s: 0, u: 0, h: 60 },
        1,
        false,
        scratch,
      ).reason,
    ).toBe('idle');

    // Works in vacuum worlds too (ion thruster plumes operate in airless orbit).
    const vacRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const cruise = packAfterburnerUniformsInto(
      out,
      {
        tier: 'flycycle',
        mounted: true,
        pos: { ts0: 0, s: 40, u: 0, h: 60 },
        velS: 60,
        velU: 0,
        velH: 0,
        boostIntensity: 0,
        overdriveIntensity: 0,
      },
      vacRing,
      { ts0: 0, s: 0, u: 0, h: 60 },
      5,
      false,
      scratch,
    );
    expect(cruise.active).toBe(true);
    expect(cruise.instanceCount).toBe(1);
    const cruiseLen = cruise.plumeLengthM;

    const boost = packAfterburnerUniformsInto(
      out,
      {
        tier: 'ship',
        mounted: true,
        pos: { ts0: 0, s: 40, u: 0, h: 60 },
        velS: 260,
        velU: 0,
        velH: 0,
        boostIntensity: 1.0,
        overdriveIntensity: 0,
      },
      ring,
      { ts0: 0, s: 0, u: 0, h: 60 },
      5,
      false,
      scratch,
    );
    expect(boost.active).toBe(true);
    expect(boost.instanceCount).toBe(2);
    expect(boost.overdriveFactor).toBe(0);
    const boostLen = boost.plumeLengthM;
    expect(boostLen).toBeGreaterThan(cruiseLen);

    const overdrive = packAfterburnerUniformsInto(
      out,
      makeBoostingShip(40, 1.25),
      ring,
      { ts0: 0, s: 0, u: 0, h: 60 },
      5,
      false,
      scratch,
    );
    expect(overdrive.active).toBe(true);
    expect(overdrive.overdriveFactor).toBeGreaterThan(0.8);
    expect(overdrive.plumeLengthM).toBeGreaterThan(boostLen);

    // Wrap-safe across s = 0 / C boundary.
    const tilesAround0 = Math.floor(ring.circumferenceM / TILE_BASE_M);
    const wrapRes = packAfterburnerUniformsInto(
      out,
      makeBoostingShip(18, 0.5),
      ring,
      { ts0: tilesAround0 - 1, s: TILE_BASE_M - 12, u: 0, h: 60 },
      7.5,
      true,
      scratch,
    );
    expect(wrapRes.active).toBe(true);
    expect(Math.abs(out[0] ?? 999)).toBeLessThan(100);
    // reducedMotion freezes animTime and motionScale cleanly to 0.
    expect(out[20]).toBe(0);
    expect(out[21]).toBe(0);
  });

  it('handles #initToken preemption, OOM cleanup, coalesced encode, and zero-alloc uniform deduplication', async () => {
    const { device: failDev, createdBuffers: failBufs } = makeFakeDevice({ failBufferIndex: 2 });
    const passFail = createCraftAfterburnerPass() as CraftAfterburnerPass;
    await expect(passFail.init(failDev, debugRing())).rejects.toThrow(/OOM/);
    expect(failBufs[0]?.destroy).toHaveBeenCalledTimes(1);

    // Concurrent init()+destroy() mid-flight preempts safely.
    const { device } = makeFakeDevice({ hasF16: true });
    const passPreempt = createCraftAfterburnerPass() as CraftAfterburnerPass;
    const pInit = passPreempt.init(device, debugRing());
    passPreempt.destroy();
    await pInit;
    expect(passPreempt.isInitialized).toBe(false);

    // Live init + encode on coalesced depth-attached sharedColorPass.
    const pass = createCraftAfterburnerPass() as CraftAfterburnerPass;
    const ring = debugRing();
    await pass.init(device, ring);
    expect(pass.isInitialized).toBe(true);
    expect(pass.usingF16).toBe(true);

    pass.setCraftState(makeBoostingShip(50, 0.8));
    pass.setReducedMotion(true);

    const sharedEncoder = {
      setViewport: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const ctx = {
      device,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 },
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high' as const,
      width: 1280,
      height: 720,
      timeS: 10,
      targets: { internalWidth: 960, internalHeight: 540 },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as Parameters<CraftAfterburnerPass['encode']>[0];

    pass.encode(ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUniformUploads).toBe(1);
    expect(sharedEncoder.drawIndexed).toHaveBeenCalledTimes(1);

    // Static reducedMotion frame deduplicates GPU queue.writeBuffer upload.
    pass.encode({ ...ctx, timeS: 33.5 });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUniformUploads).toBe(1);

    pass.destroy();
  });

  it('meets Rule-9 normalisedMs CPU uniform-packing budget via @arcward/perfkit (0 raw performance.now())', async () => {
    const { spec: ring } = ringSpecFromName('amber-reach');
    const out = new Float32Array(AFTERBURNER_UNIFORM_FLOATS);
    const scratch = {
      active: false,
      reason: 'uninitialized' as const,
      instanceCount: 0,
      plumeLengthM: 0,
      boostFactor: 0,
      overdriveFactor: 0,
      plumeIntensity: 0,
    };
    const ship = makeBoostingShip(45, 0.9);
    const viewPos = { ts0: 0, s: 0, u: 0, h: 62 };

    // Real CPU budget: <= 0.15 ms / 64 packs; Rule-9 10x CI cap: 1.50 ms.
    const m = await measureBudget(() => {
      let sum = 0;
      for (let i = 0; i < 64; i++) {
        const res = packAfterburnerUniformsInto(
          out,
          ship,
          ring,
          viewPos,
          10 + i * 0.016,
          false,
          scratch,
        );
        sum += res.plumeLengthM;
      }
      if (!Number.isFinite(sum)) throw new Error('non-finite sum');
    });

    console.info(
      `[craft-afterburner] packUniforms(64f): norm=${m.normalisedMs.toFixed(4)} ms (raw=${m.ms.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, real budget=0.15 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(1.5);
  });
});
