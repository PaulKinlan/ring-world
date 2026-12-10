// Unit tests for CraftSonicConePass (`?flags=craft-sonic-cone`, order 347, Refs #736):
// auto-discovery, deterministic mesh geometry, Mach half-angle physics, wrap-safe packing,
// conditional shader-f16 WGSL hygiene, lifecycle/coalescing guards, and Rule-9 measureBudget.
import { PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { buildSonicConeMesh, SONIC_CONE_VERTEX_FLOATS } from './mesh.ts';
import {
  CRAFT_SONIC_CONE_FLAG,
  CRAFT_SONIC_CONE_MAX_HDR,
  CRAFT_SONIC_CONE_PASS_ORDER,
  computeMachSinAlpha,
  packSonicConeUniformsInto,
  SONIC_CONE_SIN_ALPHA_MAX,
  SONIC_CONE_SIN_ALPHA_MIN,
  SONIC_CONE_UNIFORM_BYTES,
  SONIC_CONE_UNIFORM_FLOATS,
  type SonicConeCraftState,
  safeSonicConeDeltaS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createCraftSonicConePass, {
  buildSonicConeShaderWgsl,
  CRAFT_SONIC_CONE_SHADER_F16_WGSL,
  CRAFT_SONIC_CONE_SHADER_WGSL,
  type CraftSonicConePass,
  flag,
} from './pass.ts';

function makeBoostingShip(s = 40): SonicConeCraftState {
  return {
    tier: 'ship',
    pos: { ts0: 0, s, u: 0, h: 60 },
    velS: 420,
    velU: 12,
    velH: 4,
    rollRad: 0.15,
    boostIntensity: 1.0,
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

describe('CraftSonicConePass (CPU mesh, physics, packing, WGSL & lifecycle)', () => {
  it('auto-discovers via passes.ts behind ?flags=craft-sonic-cone and emits clean f32/f16 WGSL', () => {
    const all = [{ id: 'craft-sonic-cone', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'craft-sonic-cone');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(CRAFT_SONIC_CONE_FLAG);
    expect(flag).toBe('craft-sonic-cone');
    expect(CRAFT_SONIC_CONE_PASS_ORDER).toBe(PASS_ORDER.clouds + 37);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-sonic-cone')).toBe(false);
    const enabled = enabledPasses(all, new Set([flag])).find((p) => p.id === 'craft-sonic-cone');
    expect(enabled).toBeDefined();
    expect(enabled?.module.default().order).toBe(CRAFT_SONIC_CONE_PASS_ORDER);

    const f32Wgsl = buildSonicConeShaderWgsl(false);
    const f16Wgsl = buildSonicConeShaderWgsl(true);
    expect(f32Wgsl).toBe(CRAFT_SONIC_CONE_SHADER_WGSL);
    expect(f16Wgsl).toBe(CRAFT_SONIC_CONE_SHADER_F16_WGSL);
    expect(CRAFT_SONIC_CONE_MAX_HDR).toBe(2.8);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias scf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias scf16 = f16;');

    for (const wgsl of [f32Wgsl, f16Wgsl]) {
      expect(wgsl).toContain('cylinderCamRelPos(');
      expect(wgsl).toContain('cylinderRotateNormal(');
      expect(wgsl).toContain('const SC_MAX_HDR: f32 = 2.8;');
      expect(wgsl).toContain('clampSonicConeHdr(');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(wgsl).not.toMatch(/\b(workgroupBarrier|storageBarrier)\b/);
      expect(wgsl).not.toMatch(/\bwhile\s*\(\s*true\s*\)/);
      expect(wgsl).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }
  });

  it('builds a deterministic, closed, finite, 4-byte-aligned concentric cone + shock-diamond mesh', () => {
    const a = buildSonicConeMesh();
    const b = buildSonicConeMesh();
    expect(a.vertexCount).toBeGreaterThan(500);
    expect(a.triangleCount).toBeGreaterThan(1000);
    expect(a.indices.byteLength % 4).toBe(0);
    expect(a.vertices).toEqual(b.vertices);
    expect(a.indices).toEqual(b.indices);

    const seenParts = new Set<number>();
    for (let i = 0; i < a.vertexCount; i++) {
      const o = i * SONIC_CONE_VERTEX_FLOATS;
      for (let k = 0; k < SONIC_CONE_VERTEX_FLOATS; k++) {
        expect(Number.isFinite(a.vertices[o + k])).toBe(true);
      }
      seenParts.add(a.vertices[o + 6] as number);
      // Radial unit vector (cosT, sinT) stays unit length everywhere.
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

  it('narrows Mach half-angle monotonically with speed, gates vacuum/low-speed/tier, wraps seams, and freezes under reducedMotion', () => {
    expect(SONIC_CONE_UNIFORM_BYTES).toBe(112);
    expect(SONIC_CONE_UNIFORM_BYTES % 16).toBe(0);

    // Physical sin(alpha) = clamp(340 / speed, 0.22, 0.82).
    const s120 = computeMachSinAlpha(120);
    const s450 = computeMachSinAlpha(450);
    const s900 = computeMachSinAlpha(900);
    const s2000 = computeMachSinAlpha(2000);
    expect(s120).toBe(SONIC_CONE_SIN_ALPHA_MAX);
    expect(s450).toBeLessThan(s120);
    expect(s900).toBeLessThan(s450);
    expect(s2000).toBe(SONIC_CONE_SIN_ALPHA_MIN);
    expect(computeMachSinAlpha(Number.NaN)).toBe(SONIC_CONE_SIN_ALPHA_MAX);

    const out = new Float32Array(SONIC_CONE_UNIFORM_FLOATS);
    const ring = debugRing();
    const view = { ts0: 0, s: 0, u: 0, h: 60 };

    // Ineligible tiers skip.
    expect(
      packSonicConeUniformsInto(out, { ...makeBoostingShip(), tier: 'suit' }, ring, view, 1, false)
        .reason,
    ).toBe('ineligible-tier');
    expect(
      packSonicConeUniformsInto(out, { ...makeBoostingShip(), tier: 'none' }, ring, view, 1, false)
        .reason,
    ).toBe('ineligible-tier');

    // Low speed without boost skips.
    expect(
      packSonicConeUniformsInto(
        out,
        {
          tier: 'flycycle',
          pos: { ts0: 0, s: 30, u: 0, h: 60 },
          velS: 60,
          velU: 0,
          velH: 0,
          boostIntensity: 0,
        },
        ring,
        view,
        1,
        false,
      ).reason,
    ).toBe('low-speed');

    // Vacuum skips even at Mach boost.
    const vacRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    expect(packSonicConeUniformsInto(out, makeBoostingShip(), vacRing, view, 1, false).reason).toBe(
      'vacuum',
    );

    // Atmospheric density scales vapor condensation monotonically.
    const thinRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.25 } };
    const denseRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 1.1 } };
    const rThin = packSonicConeUniformsInto(out, makeBoostingShip(), thinRing, view, 5, false);
    const rDense = packSonicConeUniformsInto(out, makeBoostingShip(), denseRing, view, 5, false);
    expect(rThin.active).toBe(true);
    expect(rDense.active).toBe(true);
    expect(rDense.vaporIntensity).toBeGreaterThan(rThin.vaporIntensity);

    // Wrap-safe deltaPosS across s = 0 seam on open ring & O'Neill cylinder presets.
    for (const spec of [
      ringSpecFromName('sc-great', presets.great).spec,
      ringSpecFromName('sc-cyl', cylinderPresets.islandThree).spec,
    ]) {
      const tiles = spec.circumferenceM / TILE_BASE_M;
      const craftSeam: SonicConeCraftState = {
        tier: 'flycycle',
        pos: { ts0: 0, s: 12, u: 5, h: 40 },
        velS: 280,
        velU: 0,
        velH: 0,
        boostIntensity: 0.8,
      };
      const res = packSonicConeUniformsInto(
        out,
        craftSeam,
        spec,
        { ts0: tiles - 1, s: 52, u: 0, h: 40 },
        10,
        false,
      );
      expect(res.active).toBe(true);
      expect(out[0]).toBeCloseTo(24, 3); // (64 - 52) + 12 = 24 m across seam
    }

    // Non-quantised circumference & extreme ts0 stay overflow-safe without throwing.
    expect(safeSonicConeDeltaS({ ts0: 0, s: 10 }, { ts0: 0, s: 34 }, 10_000.37)).toBeCloseTo(24, 3);
    expect(safeSonicConeDeltaS({ ts0: 1e305, s: 10 }, { ts0: 1e305, s: 25 }, 64_000)).toBeCloseTo(
      15,
      3,
    );
    expect(
      Number.isNaN(safeSonicConeDeltaS({ ts0: Number.NaN, s: 0 }, { ts0: 0, s: 0 }, 6400)),
    ).toBe(true);
    expect(
      packSonicConeUniformsInto(
        out,
        makeBoostingShip(),
        { ...ring, circumferenceM: 10_000.37 },
        { ts0: 0, s: 10, u: 0, h: 60 },
        -5,
        false,
      ).active,
    ).toBe(true);
    expect(out[0]).toBeCloseTo(30, 3);
    expect(out[20]).toBeCloseTo(1019, 3);

    // reducedMotion produces bit-identical uniform bytes across advancing timeS.
    const uA = new Float32Array(SONIC_CONE_UNIFORM_FLOATS);
    const uB = new Float32Array(SONIC_CONE_UNIFORM_FLOATS);
    packSonicConeUniformsInto(uA, makeBoostingShip(), ring, view, 2.5, true);
    packSonicConeUniformsInto(uB, makeBoostingShip(), ring, view, 99.75, true);
    expect(uA[20]).toBe(0);
    expect(uA[21]).toBe(0);
    expect(uA).toEqual(uB);
  });

  it('guards shader-f16 detection, #initToken preemption, OOM cleanup, coalescing, try/finally, and idempotent destroy', async () => {
    const ring = debugRing();

    // 1. shader-f16 enabled only when device.features.has('shader-f16').
    const f16Dev = makeFakeDevice({ hasF16: true });
    const pass = createCraftSonicConePass() as CraftSonicConePass;
    await pass.init(f16Dev.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(f16Dev.shaderCodes[0]).toContain('enable f16;');
    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);

    // 1b. shader-f16 pipeline failure falls back cleanly to f32 without throwing.
    const f16FallbackDev = makeFakeDevice({ hasF16: true });
    let fbCalls = 0;
    (
      f16FallbackDev.device.createRenderPipelineAsync as ReturnType<typeof vi.fn>
    ).mockImplementation(async () => {
      fbCalls++;
      if (fbCalls === 1) throw new Error('simulated f16 compile error');
      return { label: 'pipe-f32-fallback' };
    });
    await pass.init(f16FallbackDev.device, ring);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(f16FallbackDev.shaderCodes.length).toBe(2);
    expect(f16FallbackDev.shaderCodes[0]).toContain('enable f16;');
    expect(f16FallbackDev.shaderCodes[1]).not.toContain('enable f16;');
    pass.destroy();

    // 2. OOM during buffer allocation cleans up earlier buffers cleanly.
    const oomDev = makeFakeDevice({ failBufferIndex: 3 });
    await expect(pass.init(oomDev.device, ring)).rejects.toThrow('simulated OOM');
    expect(oomDev.createdBuffers.length).toBe(2);
    expect(oomDev.createdBuffers[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(oomDev.createdBuffers[1]?.destroy).toHaveBeenCalledTimes(1);
    expect(pass.isInitialized).toBe(false);

    // 3. #initToken overlap: stale init aborts cleanly and does not leak buffers.
    const dev = makeFakeDevice({ hasF16: false });
    let resolveFirst!: (v: unknown) => void;
    const firstPending = new Promise((r) => {
      resolveFirst = r;
    });
    let pipeCall = 0;
    (dev.device.createRenderPipelineAsync as ReturnType<typeof vi.fn>).mockImplementation(() => {
      pipeCall++;
      return pipeCall === 1 ? firstPending : Promise.resolve({ label: 'pipe-2' });
    });
    const p1 = pass.init(dev.device, ring);
    const p2 = pass.init(dev.device, ring);
    await p2;
    resolveFirst({ label: 'pipe-1' });
    await p1;
    expect(pass.usingF16).toBe(false);
    expect(dev.createdBuffers.length).toBe(3);

    // 4. Encode skip paths & safe depth coalescing vs standalone depthReadOnly fallback.
    const cmds: string[] = [];
    const sharedRp = {
      setViewport: vi.fn((_x: number, _y: number, w: number) => cmds.push(`vp:${w}`)),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(() => cmds.push('pipe')),
      setBindGroup: vi.fn(() => cmds.push('bg')),
      setVertexBuffer: vi.fn(() => cmds.push('vb')),
      setIndexBuffer: vi.fn(() => cmds.push('ib')),
      drawIndexed: vi.fn(() => cmds.push('draw')),
    } as unknown as GPURenderPassEncoder;

    const baseCtx = {
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0 },
      width: 128,
      height: 72,
      timeS: 4,
      dtS: 1 / 60,
      frameIndex: 1,
      targets: { internalWidth: 96, internalHeight: 54 },
      sharedColorPass: { encoder: sharedRp, hasDepth: true, hasReadOnlyDepth: true },
    };

    // Default state has tier='none' -> ineligible-tier.
    pass.encode(baseCtx as unknown as Parameters<CraftSonicConePass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ineligible-tier');
    expect(pass.lastDrawCalls).toBe(0);

    // Active boost coalesces into sharedColorPass with depth attached.
    pass.setCraftState(makeBoostingShip());
    pass.encode(baseCtx as unknown as Parameters<CraftSonicConePass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(SONIC_CONE_UNIFORM_BYTES);
    expect(cmds).toEqual(['vp:96', 'pipe', 'bg', 'vb', 'ib', 'draw']);

    // Steady-state reducedMotion skips redundant uniform writes (0 uploaded bytes) and coalesces
    // into hasReadOnlyDepth even when standalone colorView/depthView/encoder are omitted.
    pass.setReducedMotion(true);
    pass.encode({
      ...baseCtx,
      colorView: undefined,
      depthView: undefined,
      encoder: undefined,
      timeS: 4,
      sharedColorPass: { encoder: sharedRp, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as Parameters<CraftSonicConePass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(SONIC_CONE_UNIFORM_BYTES);
    pass.encode({
      ...baseCtx,
      colorView: undefined,
      depthView: undefined,
      encoder: undefined,
      timeS: 88,
      sharedColorPass: { encoder: sharedRp, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as Parameters<CraftSonicConePass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // setCraftState(null) resets cleanly to inactive tier='none'.
    pass.setCraftState(null);
    pass.encode(baseCtx as unknown as Parameters<CraftSonicConePass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ineligible-tier');

    // Depthless sharedColorPass cannot coalesce -> opens standalone depthReadOnly pass, applies
    // HiFi internal viewport/scissor, & calls end() even on throw.
    pass.setCraftState(makeBoostingShip());
    let standaloneEnds = 0;
    let passedDepthReadOnly = false;
    const standaloneViewport = vi.fn();
    const standaloneScissor = vi.fn();
    const throwCtx = {
      ...baseCtx,
      sharedColorPass: { encoder: sharedRp, hasDepth: false },
      encoder: {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          passedDepthReadOnly = Boolean(desc.depthStencilAttachment?.depthReadOnly);
          return {
            setViewport: standaloneViewport,
            setScissorRect: standaloneScissor,
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            setVertexBuffer: vi.fn(),
            setIndexBuffer: vi.fn(),
            drawIndexed: vi.fn(() => {
              throw new Error('draw boom');
            }),
            end: vi.fn(() => {
              standaloneEnds++;
            }),
          };
        }),
      } as unknown as GPUCommandEncoder,
    };
    expect(() =>
      pass.encode(throwCtx as unknown as Parameters<CraftSonicConePass['encode']>[0]),
    ).toThrow('draw boom');
    expect(passedDepthReadOnly).toBe(true);
    expect(standaloneViewport).toHaveBeenCalledWith(0, 0, 96, 54, 0, 1);
    expect(standaloneScissor).toHaveBeenCalledWith(0, 0, 96, 54);
    expect(standaloneEnds).toBe(1);

    // Idempotent destroy destroys each buffer exactly once.
    pass.destroy();
    pass.destroy();
    expect(pass.isInitialized).toBe(false);
    for (const b of dev.createdBuffers) {
      expect(b.destroy).toHaveBeenCalledTimes(1);
    }
  });

  it('meets Rule-9 measureBudget CPU ceiling for 64 frames of uniform packing', async () => {
    const ring = ringSpecFromName('sc-bench', presets.great).spec;
    const craft = makeBoostingShip(120);
    const view = { ts0: 0, s: 0, u: 0, h: 60 };
    const out = new Float32Array(SONIC_CONE_UNIFORM_FLOATS);
    const resultScratch = {
      active: false,
      reason: 'ok' as const,
      sinAlpha: 0.82,
      vaporIntensity: 0,
      diamondIntensity: 0,
    };
    let sink = 0;

    const m = await measureBudget(
      () => {
        for (let f = 0; f < 64; f++) {
          const r = packSonicConeUniformsInto(
            out,
            craft,
            ring,
            view,
            f * 0.016,
            false,
            resultScratch,
          );
          sink += r.sinAlpha + (out[0] as number);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    console.info(
      `[craft-sonic-cone] packUniforms(64f): norm=${m.normalisedMs.toFixed(4)} ms (raw=${m.ms.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, real budget=0.20 ms)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: <= 0.20 ms for 64 frames (CI 10x cap = 2.0 ms per AGENTS.md rule 9).
    expect(m.normalisedMs).toBeLessThan(2.0);
  });

  it('guards non-coalesced missing beginRenderPass before uniform buffer writes', async () => {
    const dev = makeFakeDevice({ hasF16: true });
    const pass = createCraftSonicConePass() as CraftSonicConePass;
    await pass.init(dev.device, debugRing());
    vi.mocked(dev.device.queue.writeBuffer).mockClear();
    pass.setCraftState(makeBoostingShip());

    pass.encode({
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0 },
      width: 1280,
      height: 720,
      timeS: 4,
      sharedColorPass: { encoder: undefined as unknown as GPURenderPassEncoder, hasDepth: true },
    } as unknown as Parameters<CraftSonicConePass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(dev.device.queue.writeBuffer).not.toHaveBeenCalled();
    expect(pass.lastUniformUploads).toBe(0);

    pass.destroy();
  });
});
