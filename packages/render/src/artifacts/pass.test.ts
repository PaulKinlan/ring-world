import { type FrameContext, PASS_ORDER, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import createArtifactsPassDefault, {
  ARTIFACTS_HDR_CAP,
  ARTIFACTS_PASS_ORDER,
  ARTIFACTS_SHADER_F16_WGSL,
  ARTIFACTS_SHADER_WGSL,
  ArtifactsPass,
  buildArtifactsShaderWgsl,
  createArtifactsPass,
  flag,
} from './pass.ts';
import {
  ARTIFACT_DRAW_DISTANCE_M,
  ARTIFACT_INSTANCE_FLOATS,
  ARTIFACT_MATERIAL_RENDER_SPECS,
  ARTIFACT_MATERIALS,
  ARTIFACT_SCALE_PULSE_HZ,
  ARTIFACT_SCALES,
  ARTIFACT_VERTEX_FLOATS,
  ARTIFACT_VISUAL_KINDS,
  type ArtifactRenderItem,
  artifactsOneillBandPairCount,
  buildArtifactLodBuffers,
  buildArtifactMesh,
  createArtifactPackResult,
  createArtifactPackScratch,
  isArtifactInOneillWindow,
  MAX_VISIBLE_ARTIFACTS,
  PHYSICAL_ARTIFACTS_FLAG,
  packVisibleArtifactsInto,
} from './types.ts';

function makeFakeDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  const writeCalls: Array<{ label?: string; data: Float32Array | ArrayBuffer }> = [];
  let resolvePipeline: ((p: GPURenderPipeline) => void) | null = null;
  const fakePipe = { label: 'fake-artifacts-pipe' } as unknown as GPURenderPipeline;
  const fakeTexView = { label: 'fake-tex-view' } as unknown as GPUTextureView;

  const device = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn((d: GPUShaderModuleDescriptor) => ({ label: d.label })),
    createBindGroupLayout: vi.fn((d: GPUBindGroupLayoutDescriptor) => ({ label: d.label })),
    createPipelineLayout: vi.fn((d: GPUPipelineLayoutDescriptor) => ({ label: d.label })),
    createRenderPipeline: vi.fn(() => fakePipe),
    createRenderPipelineAsync: vi.fn(() => {
      if (!opts.deferPipeline) return Promise.resolve(fakePipe);
      return new Promise<GPURenderPipeline>((res) => {
        resolvePipeline = res;
      });
    }),
    createBuffer: vi.fn((d: GPUBufferDescriptor) => ({
      label: d.label,
      size: d.size,
      destroy: vi.fn(),
    })),
    createTexture: vi.fn((d: GPUTextureDescriptor) => ({
      label: d.label,
      createView: vi.fn(() => fakeTexView),
      destroy: vi.fn(),
    })),
    createSampler: vi.fn(() => ({ label: 'fake-sampler' })),
    createBindGroup: vi.fn((d: GPUBindGroupDescriptor) => ({ label: d.label })),
    queue: {
      writeBuffer: vi.fn(
        (buf: { label?: string }, _offset: number, data: ArrayBuffer | ArrayBufferView) => {
          const copy =
            data instanceof Float32Array
              ? new Float32Array(data)
              : ArrayBuffer.isView(data)
                ? new Float32Array(
                    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
                  )
                : data.slice(0);
          writeCalls.push({ label: buf.label, data: copy });
        },
      ),
      writeTexture: vi.fn(),
    },
  } as unknown as GPUDevice;

  return {
    device,
    writeCalls,
    resolvePipeline: () => resolvePipeline?.(fakePipe),
  };
}

describe('ArtifactsPass (M4 ?flags=physical-artifacts, Refs #194)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 0x1,
      MAP_WRITE: 0x2,
      COPY_SRC: 0x4,
      COPY_DST: 0x8,
      INDEX: 0x10,
      VERTEX: 0x20,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      INDIRECT: 0x100,
      QUERY_RESOLVE: 0x200,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 0x1,
      COPY_DST: 0x2,
      TEXTURE_BINDING: 0x4,
      STORAGE_BINDING: 0x8,
      RENDER_ATTACHMENT: 0x10,
    });
    vi.stubGlobal('GPUShaderStage', {
      VERTEX: 0x1,
      FRAGMENT: 0x2,
      COMPUTE: 0x4,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('auto-discovers behind ?flags=physical-artifacts at unused order 252 (PASS_ORDER.groundcover + 12)', () => {
    expect(flag).toBe(PHYSICAL_ARTIFACTS_FLAG);
    expect(ARTIFACTS_PASS_ORDER).toBe(PASS_ORDER.groundcover + 12);
    expect(ARTIFACTS_PASS_ORDER).toBe(252);
    expect(ARTIFACTS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.groundcover);
    expect(ARTIFACTS_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);

    const all = [{ id: 'artifacts', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'artifacts');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(PHYSICAL_ARTIFACTS_FLAG);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'artifacts')).toBe(false);
    expect(
      enabledPasses(all, new Set([PHYSICAL_ARTIFACTS_FLAG])).some((p) => p.id === 'artifacts'),
    ).toBe(true);

    const instance = createArtifactsPassDefault();
    expect(instance).toBeInstanceOf(ArtifactsPass);
    expect(instance.order).toBe(252);
  });

  it('enforces power-free WGSL (zero pow(), zero derivatives, strictly ordered smoothstep, HDR cap 2.4) in both f32 & f16', () => {
    expect(ARTIFACTS_HDR_CAP).toBe(2.4);
    expect(buildArtifactsShaderWgsl(false)).toBe(ARTIFACTS_SHADER_WGSL);
    expect(buildArtifactsShaderWgsl(true)).toBe(ARTIFACTS_SHADER_F16_WGSL);
    expect(ARTIFACTS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(ARTIFACTS_SHADER_WGSL).not.toContain('enable f16;');

    for (const src of [ARTIFACTS_SHADER_WGSL, ARTIFACTS_SHADER_F16_WGSL]) {
      // Strip comments so JSDoc notes like "Zero pow()" do not trigger false positives.
      const bodyOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(bodyOnly).not.toMatch(/\bpow\s*\(/);
      expect(bodyOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(bodyOnly).toContain('ARTIFACT_HDR_CAP');
      expect(bodyOnly).toContain('clampArtifactHdr');
      expect(bodyOnly).toContain('let ggxScalar =');
      expect(bodyOnly).toContain('let visDenom =');
      expect(bodyOnly).toContain('let specFresnel =');
      expect(bodyOnly).toContain('let reflZ = reflect(-V, N).z;');
      expect(bodyOnly).toContain('let envSpecTerm =');

      for (const m of bodyOnly.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }

    for (const scale of ARTIFACT_SCALES) {
      expect(ARTIFACT_SCALE_PULSE_HZ[scale]).toBeGreaterThan(0);
      expect(ARTIFACT_SCALE_PULSE_HZ[scale]).toBeLessThan(0.5);
    }
    for (const mat of ARTIFACT_MATERIALS) {
      expect(ARTIFACT_MATERIAL_RENDER_SPECS[mat].baseRgb).toHaveLength(3);
      expect(ARTIFACT_MATERIAL_RENDER_SPECS[mat].glowRgb).toHaveLength(3);
    }
  });

  it('builds a welded outward-CW smooth-lathed 3D procedural artifact mesh containing all 3 semantic part tags', () => {
    const mesh = buildArtifactMesh();
    expect(mesh.vertexCount).toBeGreaterThan(1400);
    expect(mesh.vertexCount).toBeLessThan(65_535);
    expect(mesh.indexCount).toBeGreaterThan(4000);
    expect(mesh.indexCount).toBeGreaterThan(mesh.vertexCount * 2);
    expect(mesh.indexCount % 3).toBe(0);
    expect(mesh.vertices.length).toBe(mesh.vertexCount * ARTIFACT_VERTEX_FLOATS);

    const seenParts = new Set<number>();
    for (let i = 0; i < mesh.vertexCount; i++) {
      const b = i * ARTIFACT_VERTEX_FLOATS;
      const part = mesh.vertices[b + 3] ?? -1;
      seenParts.add(part);
      const nx = mesh.vertices[b + 4] ?? 0;
      const ny = mesh.vertices[b + 5] ?? 0;
      const nz = mesh.vertices[b + 6] ?? 0;
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);
    }
    expect([...seenParts].sort()).toEqual([0, 1, 2]);

    for (let i = 0; i < mesh.indexCount; i += 3) {
      const o0 = (mesh.indices[i] ?? 0) * ARTIFACT_VERTEX_FLOATS;
      const o1 = (mesh.indices[i + 1] ?? 0) * ARTIFACT_VERTEX_FLOATS;
      const o2 = (mesh.indices[i + 2] ?? 0) * ARTIFACT_VERTEX_FLOATS;
      const ax = mesh.vertices[o0] ?? 0;
      const ay = mesh.vertices[o0 + 1] ?? 0;
      const az = mesh.vertices[o0 + 2] ?? 0;
      const abx = (mesh.vertices[o1] ?? 0) - ax;
      const aby = (mesh.vertices[o1 + 1] ?? 0) - ay;
      const abz = (mesh.vertices[o1 + 2] ?? 0) - az;
      const acx = (mesh.vertices[o2] ?? 0) - ax;
      const acy = (mesh.vertices[o2 + 1] ?? 0) - ay;
      const acz = (mesh.vertices[o2 + 2] ?? 0) - az;
      const fnx = aby * acz - abz * acy;
      const fny = abz * acx - abx * acz;
      const fnz = abx * acy - aby * acx;
      const fLen = Math.hypot(fnx, fny, fnz);
      expect(fLen).toBeGreaterThan(1e-8);
      for (const off of [o0, o1, o2]) {
        const nx = mesh.vertices[off + 4] ?? 0;
        const ny = mesh.vertices[off + 5] ?? 0;
        const nz = mesh.vertices[off + 6] ?? 0;
        expect((fnx * nx + fny * ny + fnz * nz) / fLen).toBeGreaterThan(0.65);
      }
    }
  });

  it('wraps toroidal seams, filters O’Neill Option B even 6 & odd 3 glass strips, sorts nearest-64, and meets CPU budget', async () => {
    const ring = debugRing();
    const circ = ring.circumferenceM;
    const viewPos: RingPos = { ts0: 0, s: 10, u: 0, h: 2 };
    const scratch = createArtifactPackScratch(MAX_VISIBLE_ARTIFACTS);
    const result = createArtifactPackResult();

    // Item across toroidal seam (s = circ - 15 -> ds = -25 m).
    const seamItems: ArtifactRenderItem[] = [
      { kind: 'bottle', pos: { ts0: 0, s: circ - 15, u: 4, h: 1 }, state: 'drifting' },
      {
        kind: 'chime',
        pos: { ts0: 0, s: 18, u: -2, h: 2 },
        material: 'brass',
        scaleMode: 'lydian',
      },
      { kind: 'relic', pos: { ts0: 0, s: 500, u: 0, h: 2 }, material: 'stone' }, // beyond 240 m
    ];
    const vis = packVisibleArtifactsInto(
      seamItems,
      viewPos,
      circ,
      scratch,
      ARTIFACT_DRAW_DISTANCE_M,
      ring,
      result,
    );
    expect(vis).toBe(2);
    expect(result.visibleCount).toBe(2);
    expect(result.filteredOptionBCount).toBe(0);
    // Nearest first (chime at ds = 8 m), then seam bottle (ds = -25 m).
    expect(scratch.instanceData[0]).toBeCloseTo(8, 3);
    expect(scratch.instanceData[ARTIFACT_INSTANCE_FLOATS]).toBeCloseTo(-25, 3);

    // O'Neill Option B even 6 & odd 3 glass-strip exclusion (3L + 3W, 1.5% seam margin).
    const oneillEven = buildOneillCylinderRingSpec(ring, 'island-three-banded', { bands: 6 });
    const oneillOdd = buildOneillCylinderRingSpec(ring, 'island-three-banded', { bands: 3 });
    for (const cyl of [oneillEven, oneillOdd]) {
      const c = cyl.circumferenceM;
      // 3 pairs -> band pitch = 1/3; [0, 1/6) is Land Strip, [1/6, 1/3) is Window Strip.
      const landPos: RingPos = { ts0: 0, s: c * 0.08, u: 0, h: 0 };
      const glassPos: RingPos = { ts0: 0, s: c * 0.25, u: 0, h: 0 };
      const seamPos: RingPos = { ts0: 0, s: c * (1 / 6 - 0.005), u: 0, h: 0 };
      // Multi-tile ts0 > 0 glass strip where bare `pos.s` alone would falsely look like Land Strip!
      const glassAbsS = c * 0.25;
      const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
      const multiTileGlassPos: RingPos = {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 10,
      };
      expect(glassTs0).toBeGreaterThan(0);
      expect(isArtifactInOneillWindow(cyl, landPos)).toBe(false);
      expect(isArtifactInOneillWindow(cyl, glassPos)).toBe(true);
      expect(isArtifactInOneillWindow(cyl, seamPos)).toBe(true);
      expect(isArtifactInOneillWindow(cyl, multiTileGlassPos)).toBe(true);

      const out = createArtifactPackResult();
      const kept = packVisibleArtifactsInto(
        [
          { kind: 'bottle', pos: landPos },
          { kind: 'chime', pos: glassPos },
          { kind: 'relic', pos: seamPos },
          { kind: 'chime', pos: multiTileGlassPos },
        ],
        landPos,
        c,
        scratch,
        c,
        cyl,
        out,
      );
      expect(kept).toBe(1);
      expect(out.filteredOptionBCount).toBe(3);
    }

    // Zero-alloc CPU budget measurement for 96 items -> top 64 packed.
    const bulk: ArtifactRenderItem[] = [];
    for (let i = 0; i < 96; i++) {
      bulk.push({
        kind: ARTIFACT_VISUAL_KINDS[i % 3] ?? 'chime',
        pos: { ts0: 0, s: 10 + (i % 16) * 4, u: (i - 48) * 1.5, h: 1 },
        material: ARTIFACT_MATERIALS[i % 4],
        scaleMode: ARTIFACT_SCALES[i % 4],
        patina: (i % 10) / 10,
        resonance: ((i * 7) % 10) / 10,
      });
    }
    const m = await measureBudget(() => {
      for (let k = 0; k < 50; k++) {
        packVisibleArtifactsInto(
          bulk,
          viewPos,
          circ,
          scratch,
          ARTIFACT_DRAW_DISTANCE_M,
          ring,
          result,
        );
      }
    });
    const normPerCall = m.normalisedMs / 50;
    console.log(
      `packVisibleArtifactsInto(96 -> 64) normalised = ${normPerCall.toFixed(5)} ms/frame`,
    );
    // Real target < 0.05 ms/call; 10x CI threshold = 0.50 ms/call.
    expect(normPerCall).toBeLessThan(0.5);
  });

  it('tracks usingF16, waitForPendingPipelines(), reducedMotion, coalesced & standalone viewport, and exception-safe teardown', async () => {
    const ring = debugRing();
    const { device, writeCalls, resolvePipeline } = makeFakeDevice({
      hasF16: true,
      deferPipeline: true,
    });
    const pass = new ArtifactsPass({ reducedMotion: true });
    const initPromise = pass.init(device, ring);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);

    let settled = false;
    const waitP = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    expect(settled).toBe(false);
    resolvePipeline();
    await initPromise;
    await waitP;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(true);

    pass.setArtifacts([
      {
        kind: 'chime',
        pos: { ts0: 0, s: 12, u: 0, h: 1 },
        material: 'brass',
        scaleMode: 'harmonic',
      },
    ]);

    const rpMock = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
      end: vi.fn(),
    };
    const encoderMock = {
      beginRenderPass: vi.fn(() => rpMock),
    };
    const frameUniforms = { label: 'frame-u' } as unknown as GPUBuffer;
    const baseCtx = {
      encoder: encoderMock,
      colorView: { label: 'color' },
      depthView: { label: 'depth' },
      frameUniforms,
      width: 1280,
      height: 720,
      timeS: 42.5,
      ring,
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 42.5,
        tileBaseM: TILE_BASE_M,
      },
    } as unknown as FrameContext;

    // 1. Standalone pass uses applySharedColorViewport and calls rp.end().
    pass.encode(baseCtx);
    expect(pass.stats.lastVisibleCount).toBe(1);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(rpMock.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(rpMock.setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(rpMock.drawIndexed).toHaveBeenCalledTimes(1);
    expect(rpMock.end).toHaveBeenCalledTimes(1);

    // Verify reducedMotion = true wrote motionScale = 0 into params buffer.
    const paramsWrite = [...writeCalls].reverse().find((w) => w.label === 'artifacts-params');
    expect(paramsWrite).toBeDefined();
    if (!paramsWrite) return;
    expect((paramsWrite.data as Float32Array)[3]).toBe(0);

    // 2. Coalesced pass uses sharedColorPass without calling rp.end().
    rpMock.end.mockClear();
    pass.setReducedMotion(false);
    pass.encode({
      ...baseCtx,
      sharedColorPass: { encoder: rpMock, hasDepth: true },
      targets: { internalWidth: 960, internalHeight: 540 },
    } as unknown as FrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(rpMock.setViewport).toHaveBeenLastCalledWith(0, 0, 960, 540, 0, 1);
    expect(rpMock.end).not.toHaveBeenCalled();

    // 3. Throwing drawIndexed still executes rp.end() and clears attachment views cleanly.
    rpMock.drawIndexed.mockImplementationOnce(() => {
      throw new Error('simulated artifact draw failure');
    });
    expect(() => pass.encode(baseCtx)).toThrow(/simulated artifact draw failure/);
    expect(rpMock.end).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('wakes waitForPendingPipelines() cleanly if destroy() runs mid-init', async () => {
    const ring = debugRing();
    const { device, resolvePipeline } = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass = new ArtifactsPass();
    const initP = pass.init(device, ring);
    const waitP = pass.waitForPendingPipelines();
    pass.destroy();
    await waitP;
    resolvePipeline();
    await initP;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(false);
  });

  it('normalizes defaulted Option B oneill-banded-v1, promotes f32 NaN-safe HDR cap & f16 clamps, guards hasReadOnlyDepth coalescing, and uploads 0 bytes on steady-state reducedMotion', async () => {
    for (const src of [ARTIFACTS_SHADER_WGSL, ARTIFACTS_SHADER_F16_WGSL]) {
      expect(src).toContain('const ARTIFACT_HDR_CAP: f32 = 2.4;');
      expect(src).toContain('fn clampArtifactHdr(rgb: vec3<f32>) -> vec3<f32>');
      expect(src).toContain('vec3<f32>(1e20)');
      expect(src).toContain('vec3<f32>(64.0)');
      expect(src).toContain('frame.sunDir.w >= 0.0');
      expect(src).toContain('frame.sunColor.rgb >= vec3<f32>(0.0)');
    }

    const base = debugRing();
    const defaultedOptionB = {
      ...buildOneillCylinderRingSpec(base, 'island-three-banded', { bands: 6 }),
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const nanOptionB = { ...defaultedOptionB, bands: Number.NaN } as unknown as typeof base;
    const optionA = { ...defaultedOptionB, bands: 1 };

    expect(artifactsOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(artifactsOneillBandPairCount(nanOptionB)).toBe(3);
    expect(artifactsOneillBandPairCount(optionA)).toBe(0);
    expect(artifactsOneillBandPairCount(base)).toBe(0);

    const c = defaultedOptionB.circumferenceM;
    const landPos: RingPos = { ts0: 0, s: c * 0.08, u: 0, h: 0 };
    const glassAbsS = c * 0.25;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    const wrappedGlassPos: RingPos = {
      ts0: glassTs0,
      s: glassAbsS - glassTs0 * TILE_BASE_M,
      u: 0,
      h: 2,
    };
    expect(isArtifactInOneillWindow(defaultedOptionB, landPos)).toBe(false);
    expect(isArtifactInOneillWindow(defaultedOptionB, wrappedGlassPos)).toBe(true);
    expect(isArtifactInOneillWindow(nanOptionB, wrappedGlassPos)).toBe(true);
    expect(isArtifactInOneillWindow(optionA, wrappedGlassPos)).toBe(false);

    const scratch = createArtifactPackScratch(MAX_VISIBLE_ARTIFACTS);
    const out = createArtifactPackResult();
    const kept = packVisibleArtifactsInto(
      [
        { kind: 'bottle', pos: landPos },
        { kind: 'relic', pos: wrappedGlassPos },
      ],
      landPos,
      c,
      scratch,
      c,
      defaultedOptionB,
      out,
    );
    expect(kept).toBe(1);
    expect(out.filteredOptionBCount).toBe(1);

    // Named options factory + hasReadOnlyDepth coalescing guard + 0-byte reducedMotion upload skip.
    const { device, writeCalls } = makeFakeDevice({ hasF16: true });
    const pass = createArtifactsPass({ reducedMotion: true, drawDistanceM: 180 });
    expect(pass.reducedMotion).toBe(true);
    await pass.init(device, base);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    pass.setArtifacts([
      { kind: 'chime', pos: { ts0: 0, s: 12, u: 0, h: 1 }, material: 'brass', scaleMode: 'dorian' },
    ]);

    const rpMock = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
      end: vi.fn(),
    };
    const roSharedMock = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    };
    const ctx = {
      encoder: { beginRenderPass: vi.fn(() => rpMock) },
      colorView: { label: 'color' },
      depthView: { label: 'depth' },
      frameUniforms: { label: 'frame-u' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      ring: base,
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 10,
        tileBaseM: TILE_BASE_M,
      },
      // Read-only depth sharedColorPass must NOT be coalesced because ArtifactsPass writes depth!
      sharedColorPass: { encoder: roSharedMock, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.encode(ctx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(roSharedMock.drawIndexed).not.toHaveBeenCalled();
    expect(rpMock.drawIndexed).toHaveBeenCalledTimes(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.stats.lastUploadedBytes).toBe(pass.lastUploadedBytes);
    const writesAfterFirst = writeCalls.length;

    // Second frame with advancing timeS under reducedMotion === true uploads 0 bytes!
    pass.encode({ ...ctx, timeS: 80 } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeCalls.length).toBe(writesAfterFirst);

    // Turning reducedMotion off immediately resumes params upload.
    pass.setReducedMotion(false);
    pass.encode({ ...ctx, timeS: 81 } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeCalls.length).toBe(writesAfterFirst + 1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('builds a 24-side Low-tier artifact lathe LOD with <= 0.35x tris of 56-side High geometry and selects per ctx.quality (#6298, #6366)', async () => {
    const high = buildArtifactMesh('high');
    const low = buildArtifactMesh('low');
    expect(high.indexCount / 3).toBe(10_960);
    const lowTris = low.indexCount / 3;
    expect(lowTris).toBeGreaterThanOrEqual(2_000);
    expect(lowTris).toBeLessThanOrEqual(3_800);
    expect(lowTris).toBeLessThanOrEqual((high.indexCount / 3) * 0.35);
    expect(low.indexCount % 3).toBe(0);
    expect(low.vertices.length).toBe(low.vertexCount * ARTIFACT_VERTEX_FLOATS);

    const lowParts = new Set<number>();
    for (let i = 0; i < low.vertexCount; i++) {
      const b = i * ARTIFACT_VERTEX_FLOATS;
      lowParts.add(low.vertices[b + 3] ?? -1);
      const nx = low.vertices[b + 4] ?? 0;
      const ny = low.vertices[b + 5] ?? 0;
      const nz = low.vertices[b + 6] ?? 0;
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);
    }
    expect([...lowParts].sort()).toEqual([0, 1, 2]);

    const lod = buildArtifactLodBuffers();
    expect(lod.low.indexOffset).toBe(0);
    expect(lod.low.indexCount).toBe(low.indexCount);
    expect(lod.high.indexOffset).toBe(low.indexCount);
    expect(lod.high.indexCount).toBe(high.indexCount);
    const totalVerts = lod.vertices.length / ARTIFACT_VERTEX_FLOATS;
    expect(totalVerts).toBe(low.vertexCount + high.vertexCount);
    expect(totalVerts).toBeLessThan(65_535);
    for (const idx of lod.indices) {
      expect(idx).toBeLessThan(totalVerts);
    }

    const { device } = makeFakeDevice({ hasF16: false });
    const pass = createArtifactsPass({ reducedMotion: true });
    const ring = debugRing();
    await pass.init(device, ring);
    pass.setArtifacts([
      {
        id: 'lod-test',
        kind: 'chime',
        material: 'brass',
        pos: { ts0: 0, s: 10, u: 0, h: 2 },
        scale: 1,
        seed: 7,
      },
    ]);

    const drawCalls: Array<[number, number, number, number, number]> = [];
    const rpMock = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn((ic: number, inst: number, fi: number, bv: number, finst: number) => {
        drawCalls.push([ic, inst, fi, bv, finst]);
      }),
      end: vi.fn(),
    };
    const makeCtx = (quality: 'low' | 'high') =>
      ({
        encoder: { beginRenderPass: () => rpMock },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        width: 1280,
        height: 720,
        timeS: 1,
        quality,
        ring,
        view: {
          ts0: 0,
          s: 0,
          u: 0,
          h: 2,
          yaw: 0,
          pitch: 0,
          fovRad: 1.1,
          timeS: 1,
          tileBaseM: TILE_BASE_M,
        },
      }) as unknown as FrameContext;

    pass.encode(makeCtx('low'));
    pass.encode(makeCtx('high'));
    expect(drawCalls[0]).toEqual([lod.low.indexCount, 1, lod.low.indexOffset, 0, 0]);
    expect(drawCalls[1]).toEqual([lod.high.indexCount, 1, lod.high.indexOffset, 0, 0]);
    pass.destroy();
  });
});
