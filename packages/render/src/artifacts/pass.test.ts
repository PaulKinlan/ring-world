import { type FrameContext, PASS_ORDER, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import createArtifactsPass, {
  ARTIFACTS_HDR_CAP,
  ARTIFACTS_PASS_ORDER,
  ARTIFACTS_SHADER_F16_WGSL,
  ARTIFACTS_SHADER_WGSL,
  ArtifactsPass,
  buildArtifactsShaderWgsl,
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

    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'artifacts');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(PHYSICAL_ARTIFACTS_FLAG);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'artifacts')).toBe(false);
    expect(
      enabledPasses(all, new Set([PHYSICAL_ARTIFACTS_FLAG])).some((p) => p.id === 'artifacts'),
    ).toBe(true);

    const instance = createArtifactsPass();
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

  it('builds a clean CW-wound 3D procedural artifact mesh containing all 3 semantic part tags', () => {
    const mesh = buildArtifactMesh();
    expect(mesh.vertexCount).toBeGreaterThan(60);
    expect(mesh.indexCount).toBeGreaterThan(100);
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

  it('guards non-callable beginRenderPass, zero-width viewport, and missing sharedColorPass.encoder before writeBuffer', async () => {
    const ring = debugRing();
    const { device, writeCalls } = makeFakeDevice({ hasF16: false });
    const pass = new ArtifactsPass();
    await pass.init(device, ring);
    pass.setArtifacts([
      {
        kind: 'chime',
        pos: { ts0: 0, s: 12, u: 0, h: 1 },
        material: 'brass',
      },
    ]);
    const writesBefore = writeCalls.length;
    const baseCtx = {
      encoder: { beginRenderPass: vi.fn() },
      colorView: { label: 'c' },
      depthView: { label: 'd' },
      frameUniforms: { label: 'fu' },
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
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
    } as unknown as FrameContext;

    pass.encode({ ...baseCtx, width: 0 });
    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
    pass.encode({
      ...baseCtx,
      encoder: {} as unknown as GPUCommandEncoder,
      sharedColorPass: { hasDepth: true },
    } as unknown as FrameContext);
    expect(writeCalls.length).toBe(writesBefore);
    expect(pass.stats.lastDrawCalls).toBe(0);
    pass.destroy();
  });
});
