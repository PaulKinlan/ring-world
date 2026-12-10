import {
  absS,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import {
  buildSpaceTetherMeshData,
  SPACE_TETHER_PODS_PER_TETHER,
  SPACE_TETHER_RIBBON_SEGMENTS,
  SPACE_TETHER_VERTEX_FLOATS,
} from './mesh.ts';
import * as localPassModule from './pass.ts';
import {
  buildSpaceTethersShaderWgsl,
  createSpaceTethersPass,
  flag,
  SPACE_TETHERS_PASS_ORDER,
  SPACE_TETHERS_SHADER_F16_WGSL,
  SPACE_TETHERS_SHADER_WGSL,
  SpaceTethersPass,
} from './pass.ts';
import {
  createSpaceTethersPackScratch,
  isExcludedSpaceTetherWindow,
  isSpaceTetherPosInOneillWindow,
  packSpaceTethersInto,
  packSpaceTetherUniforms,
  SPACE_TETHER_INSTANCE_FLOATS,
  SPACE_TETHER_MIN_LAND_H_M,
  SPACE_TETHER_UNIFORM_FLOATS,
  SPACE_TETHER_WINDOW_MARGIN_M,
  SPACE_TETHERS_FLAG,
  spaceTethersOneillBandPairCount,
  spaceTethersSkipReason,
} from './placement.ts';

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = {
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
};

function makeMockGpuHarness(
  opts: { hasF16?: boolean; deferPipeline?: boolean; throwOnDraw?: boolean } = {},
) {
  let drawCalls = 0;
  let sharedDrawCalls = 0;
  let beginPassCalls = 0;
  let endPassCalls = 0;
  let buffersCreated = 0;
  let buffersDestroyed = 0;
  let lastUniforms: Float32Array | null = null;
  let lastInstancesDrawn = 0;
  let viewportArgs: number[] | null = null;
  let resolvePipeline: ((p: unknown) => void) | null = null;

  const features = new Set<string>(opts.hasF16 ? ['shader-f16'] : []);
  const fakeDevice = {
    features,
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: () => {
      if (opts.deferPipeline) {
        return new Promise((resolve) => {
          resolvePipeline = resolve;
        });
      }
      return Promise.resolve({});
    },
    createBuffer: (desc: { label?: string }) => {
      buffersCreated++;
      return {
        label: desc.label,
        destroy: () => {
          buffersDestroyed++;
        },
      };
    },
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (buf: { label?: string }, _off: number, data: Float32Array | ArrayBuffer) => {
        if (buf.label === 'space-tethers-uniforms' && data instanceof Float32Array) {
          lastUniforms = new Float32Array(data);
        }
      },
    },
  } as unknown as GPUDevice;

  const sharedFrameUniforms = {} as GPUBuffer;

  const makeCtx = (
    ring: RingSpec,
    timeS: number,
    overrides: {
      ts0?: number;
      s?: number;
      u?: number;
      h?: number;
      sharedHasDepth?: boolean;
      internalW?: number;
      internalH?: number;
    } = {},
  ): FrameContext => {
    const sharedPass = overrides.sharedHasDepth
      ? {
          hasDepth: true,
          encoder: {
            setViewport: (...args: number[]) => {
              viewportArgs = args;
            },
            setPipeline: () => {},
            setBindGroup: () => {},
            setVertexBuffer: () => {},
            setIndexBuffer: () => {},
            drawIndexed: (_idxCount: number, instCount = 1) => {
              sharedDrawCalls++;
              lastInstancesDrawn = instCount;
            },
          },
        }
      : undefined;

    return {
      device: fakeDevice,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            setVertexBuffer: () => {},
            setIndexBuffer: () => {},
            drawIndexed: (_idxCount: number, instCount = 1) => {
              drawCalls++;
              lastInstancesDrawn = instCount;
              if (opts.throwOnDraw) throw new Error('synthetic drawIndexed failure');
            },
            end: () => {
              endPassCalls++;
            },
          };
        },
      },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: sharedFrameUniforms,
      view: {
        ts0: overrides.ts0 ?? 0,
        s: overrides.s ?? 0,
        u: overrides.u ?? 0,
        h: overrides.h ?? 80,
        yaw: 0,
        pitch: 0.25,
        fovRad: 1.1,
        timeS,
      },
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS,
      quality: 'high',
      width: 1280,
      height: 720,
      targets:
        overrides.internalW && overrides.internalH
          ? ({
              internalWidth: overrides.internalW,
              internalHeight: overrides.internalH,
            } as FrameContext['targets'])
          : undefined,
      sharedColorPass: sharedPass,
    } as unknown as FrameContext;
  };

  return {
    fakeDevice,
    makeCtx,
    resolvePipeline: () => resolvePipeline?.({}),
    getCounts: () => ({
      drawCalls,
      sharedDrawCalls,
      beginPassCalls,
      endPassCalls,
      buffersCreated,
      buffersDestroyed,
      lastUniforms,
      lastInstancesDrawn,
      viewportArgs,
    }),
  };
}

describe('SpaceTethersPass (unit, placement, Option B & lifecycle)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('auto-discovers strictly behind ?flags=space-tethers at order 352 with clean f16/f32 WGSL & mesh', () => {
    expect(flag).toBe(SPACE_TETHERS_FLAG);
    expect(SPACE_TETHERS_PASS_ORDER).toBe(PASS_ORDER.clouds + 42);
    expect(SPACE_TETHERS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(SPACE_TETHERS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const discovered = [{ id: 'space-tethers', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((e) => e.id === 'space-tethers');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SPACE_TETHERS_FLAG);
    expect(enabledPasses(discovered, new Set()).some((e) => e.id === 'space-tethers')).toBe(false);
    expect(
      enabledPasses(discovered, new Set([SPACE_TETHERS_FLAG])).some(
        (e) => e.id === 'space-tethers',
      ),
    ).toBe(true);

    const f32Code = buildSpaceTethersShaderWgsl(false);
    const f32NoComments = f32Code.replace(/\/\/[^\n]*/g, '');
    const f16Code = buildSpaceTethersShaderWgsl(true);
    expect(f32Code).toBe(SPACE_TETHERS_SHADER_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f32Code).toContain('fn cylinderCamRelPos');
    expect(f32NoComments).not.toMatch(/\bpow\s*\(/);
    expect(f32NoComments).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
    expect(f16Code.startsWith('enable f16;\n')).toBe(true);
    expect(f16Code).toContain('alias stf16 = f16;');
    expect(f16Code).toContain('alias stvec2 = vec2<f16>;');
    expect(f16Code).toContain('alias stvec3 = vec3<f16>;');

    const mesh = buildSpaceTetherMeshData();
    const expectedVerts =
      (SPACE_TETHER_RIBBON_SEGMENTS + 1) * 2 + 4 + SPACE_TETHER_PODS_PER_TETHER * 4;
    expect(mesh.vertexCount).toBe(expectedVerts);
    expect(mesh.vertices.length).toBe(expectedVerts * SPACE_TETHER_VERTEX_FLOATS);
    for (let i = 0; i < mesh.vertices.length; i++) {
      expect(Number.isFinite(mesh.vertices[i])).toBe(true);
    }
    for (let i = 0; i < mesh.indices.length; i++) {
      expect(mesh.indices[i]).toBeLessThan(mesh.vertexCount);
    }
  });

  it('uses syntheticHeightRaw dry-land (> 2 m) placement, rejects oceans/cliffs/NaN, and wraps seamlessly across s = 0 / C', () => {
    const ring = debugRing();
    const scratch = createSpaceTethersPackScratch();
    const viewNearZero = { ts0: 0, s: 24, u: 0, h: 120 };

    const count = packSpaceTethersInto(scratch, ring, viewNearZero);
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const b = i * SPACE_TETHER_INSTANCE_FLOATS;
      const baseH = scratch.instances[b + 2] ?? 0;
      const spanH = scratch.instances[b + 3] ?? 0;
      const isAxisHub = scratch.instances[b + 7] ?? -1;
      expect(baseH).toBeGreaterThan(SPACE_TETHER_MIN_LAND_H_M);
      expect(spanH).toBeGreaterThanOrEqual(1400);
      expect(isAxisHub).toBe(0);
    }

    // Wrap continuity: stepping across s = 0 / C produces smooth ds shift matching the camera delta.
    const C = ring.circumferenceM;
    const viewJustBeforeSeam = { ts0: Math.floor(C / 64) - 1, s: 44, u: 0, h: 120 };
    const scratchWrap = createSpaceTethersPackScratch();
    const countWrap = packSpaceTethersInto(scratchWrap, ring, viewJustBeforeSeam);
    expect(countWrap).toBeGreaterThan(0);
    const ds0A = scratch.instances[0] ?? 0;
    const du0A = scratch.instances[1] ?? 0;
    let matched = false;
    for (let i = 0; i < countWrap; i++) {
      const b = i * SPACE_TETHER_INSTANCE_FLOATS;
      const dsB = scratchWrap.instances[b] ?? 0;
      const duB = scratchWrap.instances[b + 1] ?? 0;
      if (Math.abs(duB - du0A) < 1e-2 && Math.abs(dsB - (ds0A + 44)) < 1.0) {
        matched = true;
        break;
      }
    }
    expect(matched).toBe(true);

    // Submerged ocean / shallow wet shore / NaN / wet cardinal cliff all reject cleanly (0 tethers).
    expect(packSpaceTethersInto(scratch, ring, viewNearZero, 16_000, () => -12)).toBe(0);
    expect(packSpaceTethersInto(scratch, ring, viewNearZero, 16_000, () => 1.8)).toBe(0);
    expect(packSpaceTethersInto(scratch, ring, viewNearZero, 16_000, () => Number.NaN)).toBe(0);
    // Center is high (+40 m), but one cardinal point (+s) drops into water (-5 m) -> rejected!
    let calls = 0;
    const cliffSampler = () => {
      calls++;
      return calls % 2 === 1 ? 40 : -5;
    };
    expect(packSpaceTethersInto(scratch, ring, viewNearZero, 16_000, cliffSampler)).toBe(0);
  });

  it('strictly excludes Option B O’Neill glass window strips (+60 m margin) and docks cleanly at the zero-G central axis hub', () => {
    const banded: RingSpec = {
      ...ringSpecFromName('tether-oneill', cylinderPresets.islandThreeBanded).spec,
      condition: 'pristine',
    };
    const scratch = createSpaceTethersPackScratch();
    const viewPos = { ts0: 0, s: 0, u: 0, h: 80 };

    // Use a uniformly dry sampler so every candidate tests Option B window-strip exclusion directly.
    const count = packSpaceTethersInto(scratch, banded, viewPos, 24_000, () => 45);
    expect(count).toBeGreaterThan(0);

    const C = banded.circumferenceM;
    const camAbsS = floorMod(absS(viewPos), C);
    const seen = new Set<string>();

    for (let i = 0; i < count; i++) {
      const b = i * SPACE_TETHER_INSTANCE_FLOATS;
      const ds = scratch.instances[b] ?? 0;
      const du = scratch.instances[b + 1] ?? 0;
      const baseH = scratch.instances[b + 2] ?? 0;
      const spanH = scratch.instances[b + 3] ?? 0;
      const isAxisHub = scratch.instances[b + 7] ?? 0;

      const worldS = floorMod(camAbsS + ds, C);
      const sNorm = worldS / C;
      expect(isOneillWindowStrip(banded, sNorm)).toBe(false);
      expect(isExcludedSpaceTetherWindow(banded, worldS, SPACE_TETHER_WINDOW_MARGIN_M)).toBe(false);
      expect(isAxisHub).toBe(1);
      expect(baseH + spanH).toBeLessThanOrEqual(banded.radiusM * 0.96 + 1e-2);

      // Compact-ring dedup: no duplicate anchors on small cylinders.
      const key = `${Math.round(worldS)}:${Math.round(du)}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it('fast-skips with strict 0 draws on disabled, wrecked, underground, and empty regions; resets sampler on null', async () => {
    const ring = debugRing();
    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };

    expect(spaceTethersSkipReason(ring, false, 80, false, null, 0, 1)).toBe('disabled');
    expect(spaceTethersSkipReason(ring, true, 80, false, null, 0, 0)).toBe('disabled');
    expect(spaceTethersSkipReason(wrecked, true, 80, false, null, 0, 1)).toBe('wrecked');
    expect(spaceTethersSkipReason(ring, true, -35, false, null, 0, 1)).toBe('underground');
    expect(spaceTethersSkipReason(ring, true, 80, true, null, 0, 1)).toBe('underground');
    expect(spaceTethersSkipReason(ring, true, 80, false, 100, 0, 1)).toBe('underground');
    expect(spaceTethersSkipReason(ring, true, 80, false, null, 0.9, 1)).toBe('underground');

    const h = makeMockGpuHarness();
    const pass = createSpaceTethersPass();
    await pass.init(h.fakeDevice, ring);

    // 1. Disabled -> 0 draws
    pass.setEnabled(false);
    pass.encode(h.makeCtx(ring, 10));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkippedReason).toBe('disabled');

    // 2. Wrecked -> 0 draws
    pass.setEnabled(true);
    pass.setRing(wrecked);
    pass.encode(h.makeCtx(wrecked, 10));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkippedReason).toBe('wrecked');

    // 3. Underground (h = -40 & explicit) -> 0 draws
    pass.setRing(ring);
    pass.encode(h.makeCtx(ring, 10, { h: -40 }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkippedReason).toBe('underground');

    pass.setUnderground(true);
    pass.encode(h.makeCtx(ring, 10, { h: 120 }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkippedReason).toBe('underground');
    pass.setUnderground(false);

    // 4. Empty ocean sampler -> 0 draws; setGroundSampler(null) restores syntheticHeightRaw (> 0 draws)
    pass.setGroundSampler(() => -20);
    pass.encode(h.makeCtx(ring, 10, { h: 120 }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkippedReason).toBe('empty');

    pass.setGroundSampler(null);
    pass.encode(h.makeCtx(ring, 10, { h: 120 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastVisibleCount).toBeGreaterThan(0);
    expect(h.getCounts().drawCalls).toBe(1);
    pass.destroy();
  });

  it('sanitizes NaN/±Infinity uniforms, freezes bit-for-bit on reducedMotion, and hardens lifecycle & coalescing', async () => {
    const uniforms = new Float32Array(SPACE_TETHER_UNIFORM_FLOATS);
    packSpaceTetherUniforms(
      uniforms,
      Number.NaN,
      false,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      -10,
      Number.NaN,
      [Number.NaN, Number.POSITIVE_INFINITY, -0],
    );
    for (let i = 0; i < uniforms.length; i++) {
      expect(Number.isFinite(uniforms[i])).toBe(true);
    }

    const ring = debugRing();
    const h = makeMockGpuHarness({ hasF16: true });
    const pass = new SpaceTethersPass({ reducedMotion: true });
    await pass.init(h.fakeDevice, ring);
    expect(pass.useF16).toBe(true);

    // Reduced-motion freezes uniforms bit-for-bit across timeS = 0 vs 5,000 s.
    pass.encode(h.makeCtx(ring, 0, { sharedHasDepth: true, internalW: 1920, internalH: 1080 }));
    expect(pass.lastCoalesced).toBe(true);
    expect(h.getCounts().viewportArgs).toEqual([0, 0, 1920, 1080, 0, 1]);
    const u0 = h.getCounts().lastUniforms;
    pass.encode(h.makeCtx(ring, 5000, { sharedHasDepth: true, internalW: 1920, internalH: 1080 }));
    const u1 = h.getCounts().lastUniforms;
    expect(u0).not.toBeNull();
    expect(Array.from(u0 ?? [])).toEqual(Array.from(u1 ?? []));

    pass.destroy();
    pass.destroy(); // idempotent
    expect(h.getCounts().buffersDestroyed).toBe(4);
    pass.encode(h.makeCtx(ring, 20));
    expect(pass.lastDrawCalls).toBe(0);

    // destroy() mid-init cancels zombie activation and allocates 0 dangling buffers.
    const hDefer = makeMockGpuHarness({ deferPipeline: true });
    const passDefer = createSpaceTethersPass();
    const initP = passDefer.init(hDefer.fakeDevice, ring);
    passDefer.destroy();
    hDefer.resolvePipeline();
    await initP;
    expect(hDefer.getCounts().buffersCreated).toBe(0);

    // Standalone pass guarantees rp.end() even when drawIndexed() throws.
    const hThrow = makeMockGpuHarness({ throwOnDraw: true });
    const passThrow = createSpaceTethersPass();
    await passThrow.init(hThrow.fakeDevice, ring);
    expect(passThrow.useF16).toBe(false);
    expect(() => passThrow.encode(hThrow.makeCtx(ring, 10))).toThrow(
      'synthetic drawIndexed failure',
    );
    expect(hThrow.getCounts().beginPassCalls).toBe(1);
    expect(hThrow.getCounts().endPassCalls).toBe(1);
    passThrow.destroy();
  });

  it('meets Rule-9 perfkit CPU budget for 200x zero-alloc encode rounds', async () => {
    const ring = ringSpecFromName('tether-perf', presets.great).spec;
    const h = makeMockGpuHarness({ hasF16: true });
    const pass = createSpaceTethersPass();
    await pass.init(h.fakeDevice, ring);
    const ctx = h.makeCtx(ring, 42, { sharedHasDepth: true });

    const m = await measureBudget(
      () => {
        let total = 0;
        for (let i = 0; i < 200; i++) {
          pass.encode(ctx);
          total += pass.lastVisibleCount;
        }
        return total;
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    console.info(
      `[space-tethers cpu perf] 200x encode(): ms=${m.ms.toFixed(4)}ms (norm=${m.normalisedMs.toFixed(4)}ms, perFrame=${(m.ms / 200).toFixed(4)}ms, visible=${pass.lastVisibleCount}, factor=${m.runnerFactor.toFixed(2)})`,
    );

    // Rule-9: real budget is 5.0 ms per 200x encode batch (0.025 ms/frame); CI asserts at 10x (50.0 ms).
    expect(m.normalisedMs).toBeLessThan(50.0);
    pass.destroy();
  });

  it('applies 5-arg viewport/scissor on standalone fallback and clears attachment views even if end() throws', async () => {
    const viewports: Array<[number, number, number, number, number, number]> = [];
    const scissors: Array<[number, number, number, number]> = [];
    const capturedDescs: GPURenderPassDescriptor[] = [];
    const mockBuf = { destroy: () => {} } as unknown as GPUBuffer;
    const mockDevice = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createBuffer: () => mockBuf,
      createRenderPipelineAsync: async () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createSpaceTethersPass();
    await pass.init(mockDevice, ring);

    let throwEnd = true;
    const fakeEncoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        capturedDescs.push(desc);
        return {
          setViewport: (x: number, y: number, w: number, h: number, minD: number, maxD: number) =>
            viewports.push([x, y, w, h, minD, maxD]),
          setScissorRect: (x: number, y: number, w: number, h: number) =>
            scissors.push([x, y, w, h]),
          setPipeline: () => {},
          setBindGroup: () => {},
          setVertexBuffer: () => {},
          setIndexBuffer: () => {},
          drawIndexed: () => {},
          end: () => {
            if (throwEnd) throw new Error('end fail');
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    const standaloneCtx = {
      device: mockDevice,
      encoder: fakeEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: mockBuf,
      view: { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 0.4, fovRad: 1.1, timeS: 0 },
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 0,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
      targets: { internalWidth: 800, internalHeight: 450 },
    } as unknown as HifiFrameContext;

    expect(() => pass.encode(standaloneCtx)).toThrow('end fail');
    const ca = [...(capturedDescs[0]?.colorAttachments ?? [])][0] as GPURenderPassColorAttachment;
    const da = capturedDescs[0]?.depthStencilAttachment as GPURenderPassDepthStencilAttachment;
    expect(ca.view).toBeUndefined();
    expect(da.view).toBeUndefined();
    expect(viewports[0]).toEqual([0, 0, 800, 450, 0, 1]);
    expect(scissors[0]).toEqual([0, 0, 800, 450]);

    throwEnd = false;
    delete (standaloneCtx as { targets?: unknown }).targets;
    pass.encode(standaloneCtx);
    expect(viewports[1]).toEqual([0, 0, 1280, 720, 0, 1]);
    expect(scissors[1]).toEqual([0, 0, 1280, 720]);
    pass.destroy();
  });

  it('enforces hue-preserving HDR cap, defaulted Option B oneill-banded-v1 exclusion, usingF16 alias & safe bitflags without globals', async () => {
    // 1. Hue-preserving HDR clamp, prebuilt F16 export & f16 pre-cast clamps.
    expect(SPACE_TETHERS_SHADER_F16_WGSL).toBe(buildSpaceTethersShaderWgsl(true));
    expect(SPACE_TETHERS_SHADER_WGSL).toContain('fn clampSpaceTetherHdr(');
    expect(SPACE_TETHERS_SHADER_WGSL).toContain('vec3<f32>(64.0)');
    const wgslNoComments = SPACE_TETHERS_SHADER_WGSL.replace(/\/\/.*$/gm, '');
    expect(wgslNoComments).not.toMatch(/\b(pow|dpdx|dpdy|fwidth)\s*\(/);

    // 2. Defaulted oneill-banded-v1 (omitted bands) -> 3 pairs & multi-tile Option B exclusion.
    const baseCyl = ringSpecFromName('island-three-tethers', cylinderPresets.islandThree).spec;
    const defaultedOptionB: RingSpec = {
      ...baseCyl,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionA: RingSpec = { ...baseCyl, ends: 'caps', bands: 1 };
    expect(spaceTethersOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(spaceTethersOneillBandPairCount(optionA)).toBe(0);
    expect(spaceTethersOneillBandPairCount(debugRing())).toBe(0);

    const pairM = defaultedOptionB.circumferenceM / 3;
    const landS = pairM * 0.25;
    const winS = pairM * 0.75;
    expect(
      isSpaceTetherPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(landS / TILE_BASE_M),
        s: landS % TILE_BASE_M,
      }),
    ).toBe(false);
    expect(
      isSpaceTetherPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(winS / TILE_BASE_M),
        s: winS % TILE_BASE_M,
      }),
    ).toBe(true);

    // 3. Works cleanly without stubbed GPUShaderStage / GPUBufferUsage globals and resets usingF16 on destroy().
    vi.unstubAllGlobals();
    const h = makeMockGpuHarness({ hasF16: true });
    const pass = createSpaceTethersPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    await pass.init(h.fakeDevice, debugRing());
    expect(pass.usingF16).toBe(true);
    expect(pass.useF16).toBe(true);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.useF16).toBe(false);
  });
});
