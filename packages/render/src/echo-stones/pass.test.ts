import { PASS_ORDER, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { ShadowResources } from '../shadows/resources.ts';
import echoStonesBodyWgsl from './echo-stones.wgsl?raw';
import * as localPassModule from './pass.ts';
import {
  buildEchoStonesShaderWgsl,
  createEchoStonesPass,
  ECHO_STONES_HDR_CAP,
  ECHO_STONES_SHADER_F16_WGSL,
  ECHO_STONES_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  buildEchoStoneMesh,
  createEchoStonePackScratch,
  ECHO_CADENCES,
  ECHO_STONE_INSTANCE_FLOATS,
  ECHO_STONE_VERTEX_FLOATS,
  ECHO_STONES_FLAG,
  ECHO_STONES_PASS_ORDER,
  ECHO_TIMBRES,
  type EchoStoneRenderItem,
  echoStoneOneillBandPairCount,
  isEchoStoneInOneillWindow,
  MAX_VISIBLE_ECHO_STONES,
  packVisibleEchoStonesInto,
  safeEchoStoneDeltaS,
  wrapEchoStoneAbsS,
} from './types.ts';

beforeAll(() => {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    UNIFORM: 64,
    STORAGE: 128,
    VERTEX: 32,
    INDEX: 16,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    RENDER_ATTACHMENT: 16,
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function fakeRing(circumferenceM = 1_000_000): RingSpec {
  return {
    seed: 193n,
    circumferenceM,
    radiusM: circumferenceM / (2 * Math.PI),
    widthM: 100_000,
    rimWallHeightM: 20_000,
  } as unknown as RingSpec;
}

function fakeView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 2,
    yaw: 0,
    pitch: 0,
    fovRad: 1.1,
    timeS: 12.5,
    ...overrides,
  } as ViewState;
}

interface FakeDeviceOpts {
  failOnLabel?: string;
  throwOnDraw?: boolean;
  deferPipeline?: () => Promise<unknown>;
}

function makeFakeDevice(opts: FakeDeviceOpts = {}) {
  let buffersCreated = 0;
  let echoBuffersCreated = 0;
  let writeBufferCalls = 0;
  let beginPassCalls = 0;
  let endPassCalls = 0;
  let drawIndexedCalls = 0;
  let drawCalls = 0;
  let lastViewport: number[] | null = null;
  const destroyedLabels: string[] = [];
  const writtenBuffers = new Map<unknown, Float32Array>();

  const device = {
    queue: {
      writeBuffer: (buf: unknown, _offset: number, data: ArrayBufferLike | ArrayBufferView) => {
        writeBufferCalls++;
        if (data instanceof Float32Array) {
          writtenBuffers.set(buf, new Float32Array(data));
        }
      },
      writeTexture: () => {},
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => (opts.deferPipeline ? await opts.deferPipeline() : {}),
    createBuffer: (desc: GPUBufferDescriptor) => {
      buffersCreated++;
      const label = desc.label ?? `buf-${buffersCreated}`;
      if (label.startsWith('echo-stones-')) echoBuffersCreated++;
      if (opts.failOnLabel && label === opts.failOnLabel) {
        throw new Error(`oom on ${label}`);
      }
      return {
        label,
        destroyed: false,
        destroy() {
          destroyedLabels.push(label);
        },
      };
    },
    createTexture: (desc: GPUTextureDescriptor) => ({
      label: desc.label ?? 'tex',
      createView: () => ({}),
      destroy() {},
    }),
  } as unknown as GPUDevice;

  const makePassMock = () => ({
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    setViewport: (x: number, y: number, w: number, h: number, minD: number, maxD: number) => {
      lastViewport = [x, y, w, h, minD, maxD];
    },
    setScissorRect: vi.fn(),
    drawIndexed: () => {
      drawIndexedCalls++;
      if (opts.throwOnDraw) throw new Error('simulated draw error');
    },
    draw: () => {
      drawCalls++;
    },
    end: () => {
      endPassCalls++;
    },
  });

  let capturedDesc: GPURenderPassDescriptor | null = null;
  const makeCtx = (extra: Partial<HifiFrameContext> = {}): HifiFrameContext => {
    const colorView = { id: 'color' } as unknown as GPUTextureView;
    const depthView = { id: 'depth' } as unknown as GPUTextureView;
    const encoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        beginPassCalls++;
        capturedDesc = desc;
        return makePassMock();
      },
    } as unknown as GPUCommandEncoder;

    return {
      device,
      encoder,
      frameUniforms: { id: 'frame' } as unknown as GPUBuffer,
      colorView,
      depthView,
      width: 1280,
      height: 720,
      quality: 'high',
      timeS: 12.5,
      view: fakeView(),
      ...extra,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makePassMock,
    makeCtx,
    metrics: () => ({
      buffersCreated,
      echoBuffersCreated,
      writeBufferCalls,
      beginPassCalls,
      endPassCalls,
      drawIndexedCalls,
      drawCalls,
      lastViewport,
      destroyedLabels,
      capturedDesc,
      writtenBuffers,
    }),
  };
}

describe('EchoStonesPass unit & lifecycle contracts (#193)', () => {
  it('auto-discovers strictly behind ?flags=echo-stones between groundcover and sceneCopy', () => {
    const all = [{ id: 'echo-stones', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'echo-stones');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(ECHO_STONES_FLAG);
    expect(flag).toBe('echo-stones');
    expect(ECHO_STONES_PASS_ORDER).toBe(PASS_ORDER.groundcover + 8);
    expect(ECHO_STONES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.groundcover);
    expect(ECHO_STONES_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'echo-stones')).toBe(false);
    expect(enabledPasses(all, new Set(['echo-stones'])).some((p) => p.id === 'echo-stones')).toBe(
      true,
    );
  });

  it('builds a valid welded smooth outward CW-wound monolith mesh within Float32/Uint16 and VRAM bounds (#6577)', () => {
    const mesh = buildEchoStoneMesh();
    const vertexCount = mesh.vertices.length / ECHO_STONE_VERTEX_FLOATS;
    const triCount = mesh.indexCount / 3;
    expect(Number.isInteger(vertexCount)).toBe(true);
    expect(vertexCount).toBeGreaterThan(400);
    expect(vertexCount).toBeLessThan(65_535);
    expect(mesh.indexCount).toBe(mesh.indices.length);
    expect(mesh.indexCount % 3).toBe(0);
    // WebGPU queue.writeBuffer requires a 4-byte-aligned byteLength for Uint16Array indices.
    expect(mesh.indices.byteLength % 4).toBe(0);
    expect(triCount).toBeGreaterThanOrEqual(800);
    expect(triCount).toBeLessThanOrEqual(1_600);
    // Welded smooth vertices stay well below v/t = 0.9 (old flat hex prism was 1.91).
    expect(vertexCount / triCount).toBeLessThanOrEqual(0.9);
    // Static vertex + index VRAM stays strictly under 64 KiB.
    expect(mesh.vertices.byteLength + mesh.indices.byteLength).toBeLessThan(65_536);

    for (let i = 0; i < mesh.vertices.length; i++) {
      expect(Number.isFinite(mesh.vertices[i])).toBe(true);
    }
    for (let i = 0; i < mesh.indices.length; i++) {
      expect(mesh.indices[i]).toBeGreaterThanOrEqual(0);
      expect(mesh.indices[i]).toBeLessThan(vertexCount);
    }

    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    let maxR = 0;
    const accents = new Set<number>();
    for (let v = 0; v < vertexCount; v++) {
      const b = v * ECHO_STONE_VERTEX_FLOATS;
      const x = mesh.vertices[b] ?? 0;
      const y = mesh.vertices[b + 1] ?? 0;
      const z = mesh.vertices[b + 2] ?? 0;
      const accent = Math.round((mesh.vertices[b + 3] ?? -1) * 100) / 100;
      const nx = mesh.vertices[b + 4] ?? 0;
      const ny = mesh.vertices[b + 5] ?? 0;
      const nz = mesh.vertices[b + 6] ?? 0;
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      maxR = Math.max(maxR, Math.hypot(x, y));
      accents.add(accent);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
    }
    expect(minZ).toBeCloseTo(0.0, 5);
    expect(maxZ).toBeCloseTo(1.88, 5);
    expect(maxR).toBeLessThanOrEqual(0.36);
    expect([...accents].sort((a, b) => a - b)).toEqual([0, 0.2, 0.55, 1]);

    // Zero degenerate triangles, uniform @interpolate(flat, either) accent per triangle, and outward-CW winding
    // aligned with vertex normals (`dot(cross(B - A, C - A), n) > 0` for frontFace: 'cw').
    for (let i = 0; i < mesh.indexCount; i += 3) {
      const o0 = (mesh.indices[i] ?? 0) * ECHO_STONE_VERTEX_FLOATS;
      const o1 = (mesh.indices[i + 1] ?? 0) * ECHO_STONE_VERTEX_FLOATS;
      const o2 = (mesh.indices[i + 2] ?? 0) * ECHO_STONE_VERTEX_FLOATS;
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
      expect(fLen).toBeGreaterThan(1e-7);
      expect(mesh.vertices[o1 + 3]).toBe(mesh.vertices[o0 + 3]);
      expect(mesh.vertices[o2 + 3]).toBe(mesh.vertices[o0 + 3]);
      for (const off of [o0, o1, o2]) {
        const nx = mesh.vertices[off + 4] ?? 0;
        const ny = mesh.vertices[off + 5] ?? 0;
        const nz = mesh.vertices[off + 6] ?? 0;
        expect((fnx * nx + fny * ny + fnz * nz) / fLen).toBeGreaterThan(0.65);
      }
    }
  });

  it('wraps across ring seam via deltaPosS, caps MAX_VISIBLE_ECHO_STONES, and guards bad inputs', () => {
    const circ = 1_000_000;
    const scratch = createEchoStonePackScratch(MAX_VISIBLE_ECHO_STONES);
    const items: EchoStoneRenderItem[] = [];
    for (let i = 0; i < 60; i++) {
      items.push({
        pos: { ts0: 0, s: 10 + i * 2.5, u: 0, h: 1.5 },
        timbre: ECHO_TIMBRES[i % ECHO_TIMBRES.length] ?? 'crystal',
        cadence: ECHO_CADENCES[i % ECHO_CADENCES.length] ?? 'beacon',
        patina: i * 0.02,
        activation: 0.4,
      });
    }
    // Near negative wrap across s = 0 seam: distance 15 m behind camera at s = 5.
    const wrapTile = Math.floor(999_990 / TILE_BASE_M);
    items.push({
      pos: { ts0: wrapTile, s: 999_990 - wrapTile * TILE_BASE_M, u: 3, h: 1.5 },
      timbre: 'brass',
      cadence: 'welcome',
      patina: Number.NaN,
      activation: 2.5,
      scale: 0.1,
    });
    // Out-of-range and non-finite entries must be skipped safely.
    items.push({
      pos: { ts0: 0, s: 900, u: 0, h: 1 },
      timbre: 'basalt',
      cadence: 'warning',
    });
    items.push({
      pos: { ts0: 0, s: Number.NaN, u: 0, h: 1 },
      timbre: 'reed',
      cadence: 'wonder',
    });

    const cam: { ts0: number; s: number; u: number; h: number } = { ts0: 0, s: 5, u: 0, h: 1.5 };
    const n = packVisibleEchoStonesInto(
      items,
      cam,
      circ,
      scratch.instanceData,
      scratch.selIdx,
      scratch.selDistSq,
      160,
      MAX_VISIBLE_ECHO_STONES,
    );
    expect(n).toBe(MAX_VISIBLE_ECHO_STONES);

    let foundWrapped = false;
    for (let k = 0; k < n; k++) {
      const base = k * ECHO_STONE_INSTANCE_FLOATS;
      const ds = scratch.instanceData[base] ?? 0;
      const du = scratch.instanceData[base + 1] ?? 0;
      const scale = scratch.instanceData[base + 3] ?? 0;
      const patina = scratch.instanceData[base + 7] ?? -1;
      const act = scratch.instanceData[base + 15] ?? -1;
      if (Math.abs(ds + 15) < 0.01 && Math.abs(du - 3) < 0.01) {
        foundWrapped = true;
        expect(scale).toBeCloseTo(0.5, 5);
        expect(patina).toBe(0);
        expect(act).toBe(1);
      }
    }
    expect(foundWrapped).toBe(true);
    expect(
      packVisibleEchoStonesInto(
        items,
        { ts0: 0, s: 0, u: 0, h: Number.NaN },
        circ,
        scratch.instanceData,
        scratch.selIdx,
        scratch.selDistSq,
      ),
    ).toBe(0);
  });

  it('fast-skips with zero writes and zero render passes when empty or out of range', async () => {
    const fake = makeFakeDevice();
    const pass = createEchoStonesPass();
    await pass.init(fake.device, fakeRing());
    const writesAfterInit = fake.metrics().writeBufferCalls;

    // 1. Empty stone list: zero GPU work.
    pass.encode(fake.makeCtx());
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(fake.metrics().writeBufferCalls).toBe(writesAfterInit);
    expect(fake.metrics().beginPassCalls).toBe(0);

    // 2. Stones all beyond draw distance: zero GPU work.
    pass.setEchoStones([
      {
        pos: { ts0: 0, s: 600, u: 0, h: 0 },
        timbre: 'crystal',
        cadence: 'beacon',
      },
    ]);
    pass.encode(fake.makeCtx());
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(fake.metrics().writeBufferCalls).toBe(writesAfterInit);
    expect(fake.metrics().beginPassCalls).toBe(0);

    pass.destroy();
  });

  it('coalesces into writable sharedColorPass and falls back cleanly with try/finally cleanup', async () => {
    const fake = makeFakeDevice();
    const pass = createEchoStonesPass();
    await pass.init(fake.device, fakeRing());
    pass.setEchoStones([
      {
        pos: { ts0: 0, s: 12, u: -2, h: 1 },
        timbre: 'crystal',
        cadence: 'beacon',
        activation: 0.9,
      },
    ]);

    // 1. Writable depth sharedColorPass (!prepassRan): coalesces without beginRenderPass.
    const sharedEnc = fake.makePassMock();
    pass.encode(
      fake.makeCtx({
        prepassRan: false,
        sharedColorPass: { encoder: sharedEnc as unknown as GPURenderPassEncoder, hasDepth: true },
        targets: { internalWidth: 960, internalHeight: 540 } as never,
      }),
    );
    expect(pass.stats.lastVisibleCount).toBe(1);
    expect(pass.stats.lastDrawCalls).toBe(2);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(fake.metrics().beginPassCalls).toBe(0);
    expect(fake.metrics().drawIndexedCalls).toBe(1);
    expect(fake.metrics().drawCalls).toBe(1);
    expect(fake.metrics().lastViewport).toEqual([0, 0, 960, 540, 0, 1]);

    // 2. When prepassRan is true (depthReadOnly shared pass), falls back to standalone depth+color load/store.
    pass.setReducedMotion(true);
    pass.encode(
      fake.makeCtx({
        prepassRan: true,
        sharedColorPass: { encoder: sharedEnc as unknown as GPURenderPassEncoder, hasDepth: true },
      }),
    );
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(2);
    expect(fake.metrics().beginPassCalls).toBe(1);
    expect(fake.metrics().endPassCalls).toBe(1);
    const paramsArr = Array.from(fake.metrics().writtenBuffers.values()).find(
      (v) => v.length === 8,
    );
    expect(paramsArr?.[3]).toBe(0);
    const desc = fake.metrics().capturedDesc;
    const cAtt = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : null;
    expect(cAtt?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('closes standalone pass and clears views in finally even when drawing throws', async () => {
    const fake = makeFakeDevice({ throwOnDraw: true });
    const pass = createEchoStonesPass();
    await pass.init(fake.device, fakeRing());
    pass.setEchoStones([
      {
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        timbre: 'brass',
        cadence: 'wonder',
      },
    ]);
    expect(() => pass.encode(fake.makeCtx())).toThrow('simulated draw error');
    expect(fake.metrics().beginPassCalls).toBe(1);
    expect(fake.metrics().endPassCalls).toBe(1);
    const desc = fake.metrics().capturedDesc;
    const cAtt = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : null;
    expect(cAtt?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('cleans up partial buffers/resources on OOM and cancels stale init() via #initToken', async () => {
    const oomFake = makeFakeDevice({ failOnLabel: 'echo-stones-instances' });
    const oomPass = createEchoStonesPass();
    const shadowsHold = ShadowResources.acquire(oomFake.device);
    await expect(oomPass.init(oomFake.device, fakeRing())).rejects.toThrow(
      'oom on echo-stones-instances',
    );
    expect(oomFake.metrics().destroyedLabels).toEqual([
      'echo-stones-vertices',
      'echo-stones-indices',
      'ambient sample params',
    ]);
    expect(shadowsHold.destroyed).toBe(false);
    shadowsHold.release();

    const resolvers: Array<(v: unknown) => void> = [];
    const staleFake = makeFakeDevice({
      deferPipeline: () =>
        new Promise((res) => {
          resolvers.push(res);
        }),
    });
    const stalePass = createEchoStonesPass();
    const initPromise = stalePass.init(staleFake.device, fakeRing());
    stalePass.destroy();
    for (const resolve of resolvers) resolve({});
    await initPromise;
    expect(staleFake.metrics().echoBuffersCreated).toBe(0);
  });

  it('avoids pow(0) and unguarded normalize(0) UB in composed echo-stones WGSL', () => {
    expect(echoStonesBodyWgsl).not.toMatch(/\bnormalize\s*\(/);
    expect(echoStonesBodyWgsl).not.toMatch(/\bpow\s*\(/);
    expect(echoStonesBodyWgsl).toContain('mix(ndh8, ndh32, specTight)');
    expect(ECHO_STONES_SHADER_WGSL).toContain('cylinderCamRelPos');
    expect(ECHO_STONES_SHADER_WGSL).toContain('shadowAt');
    expect(ECHO_STONES_SHADER_WGSL).toContain('ambientAt');
  });

  it('culls fully faded instances in the vertex stage instead of discarding fragments (Apple TBDR HSR)', () => {
    // A `discard` anywhere in fsMonolith disables hidden-surface removal for the whole depth-writing pipeline.
    const code = echoStonesBodyWgsl.replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\bdiscard\b/);
    expect(code).not.toContain('fadeData');
    const culls = echoStonesBodyWgsl.match(
      /if \(distFade <= 0\.01\) \{[\s\S]*?clipPos = ECHO_CULLED_CLIP;/g,
    );
    // Both vsMonolith and vsPulseRing cull before doing any per-vertex work.
    expect(culls).toHaveLength(2);
    expect(echoStonesBodyWgsl).toContain(
      'const ECHO_CULLED_CLIP: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);',
    );
  });

  it('guards WGSL smoothstep & back-facing shadowAt/spec, non-finite scratch/pack bounds, and pass.end() view clearing (#2026)', async () => {
    // 1. WGSL invariants: fadeStart < drawDist in both vertex stages + back-facing shadowAt/spec gate.
    const fadeGuardMatches = echoStonesBodyWgsl.match(
      /let fadeStart = min\(max\(20\.0, echoParams\.config\.y\), drawDist - 1\.0\);/g,
    );
    expect(fadeGuardMatches).toHaveLength(2);
    expect(echoStonesBodyWgsl).toContain('if (ndotl > 0.0 && sunVis > 1e-5)');

    // 2. Non-finite maxVisible / maxDistM / nullish item.pos guards in scratch & packer.
    const nanScratch = createEchoStonePackScratch(Number.NaN);
    expect(nanScratch.selIdx.length).toBe(MAX_VISIBLE_ECHO_STONES);
    const infScratch = createEchoStonePackScratch(Number.POSITIVE_INFINITY);
    expect(infScratch.selIdx.length).toBe(MAX_VISIBLE_ECHO_STONES);

    const sampleItems: EchoStoneRenderItem[] = [
      {
        pos: undefined as unknown as EchoStoneRenderItem['pos'],
        timbre: 'crystal',
        cadence: 'beacon',
      },
      { pos: { ts0: 0, s: 10, u: 0, h: 1 }, timbre: 'brass', cadence: 'welcome' },
    ];
    const cam = { ts0: 0, s: 0, u: 0, h: 1 };
    expect(
      packVisibleEchoStonesInto(
        sampleItems,
        cam,
        1_000_000,
        nanScratch.instanceData,
        nanScratch.selIdx,
        nanScratch.selDistSq,
        160,
        Number.NaN,
      ),
    ).toBe(0);
    expect(
      packVisibleEchoStonesInto(
        sampleItems,
        cam,
        1_000_000,
        nanScratch.instanceData,
        nanScratch.selIdx,
        nanScratch.selDistSq,
        Number.POSITIVE_INFINITY,
        16,
      ),
    ).toBe(0);
    expect(
      packVisibleEchoStonesInto(
        sampleItems,
        cam,
        1_000_000,
        nanScratch.instanceData,
        nanScratch.selIdx,
        nanScratch.selDistSq,
        160,
        16,
      ),
    ).toBe(1);

    // 3. Throwing pass.end() must still clear color & depth attachment views in nested finally.
    const fake = makeFakeDevice();
    const pass = createEchoStonesPass();
    await pass.init(fake.device, fakeRing());
    pass.setEchoStones([
      { pos: { ts0: 0, s: 10, u: 0, h: 0 }, timbre: 'crystal', cadence: 'beacon' },
    ]);
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const endThrowCtx = fake.makeCtx({
      encoder: {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          return {
            ...fake.makePassMock(),
            end() {
              throw new Error('echo-stones pass.end() boom');
            },
          };
        },
      } as unknown as GPUCommandEncoder,
    });
    expect(() => pass.encode(endThrowCtx)).toThrow('echo-stones pass.end() boom');
    const cAtt = Array.from(capturedDesc?.colorAttachments ?? [])[0];
    expect(cAtt?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('specializes ECHO_AMBIENT_SAMPLE / ECHO_REDUCED_MOTION pipelines asynchronously with deduplication and #initToken guards (#736)', async () => {
    expect(echoStonesBodyWgsl).toContain('override ECHO_AMBIENT_SAMPLE: bool = true;');
    expect(echoStonesBodyWgsl).toContain('override ECHO_REDUCED_MOTION: bool = false;');
    expect(echoStonesBodyWgsl).toContain('@interpolate(flat, either) albedo: vec3<f32>');
    expect(echoStonesBodyWgsl).toContain('@interpolate(flat, either) preGlow: vec3<f32>');
    expect(echoStonesBodyWgsl).toContain('if (r2 >= 1.0)');

    const fake = makeFakeDevice();
    const pipeCalls: Array<{ label?: string; vsConsts?: unknown; fsConsts?: unknown }> = [];
    const origAsync = fake.device.createRenderPipelineAsync;
    (fake.device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync =
      vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        pipeCalls.push({
          label: desc.label,
          vsConsts: desc.vertex?.constants,
          fsConsts: desc.fragment?.constants,
        });
        return await origAsync(desc);
      });

    const pass = createEchoStonesPass();
    await pass.init(fake.device, fakeRing());
    expect(pipeCalls).toHaveLength(2);

    pass.setEchoStones([
      { pos: { ts0: 0, s: 10, u: 0, h: 0 }, timbre: 'crystal', cadence: 'beacon' },
    ]);

    // Default high + animated uses prewarmed slot 0 without new pipeline compiles.
    pass.encode(fake.makeCtx({ quality: 'high' }));
    expect(pipeCalls).toHaveLength(2);

    // Switching to laptop (`low`) + reducedMotion triggers async specialization once per slot.
    pass.setReducedMotion(true);
    pass.encode(fake.makeCtx({ quality: 'low' }));
    await Promise.resolve();
    await Promise.resolve();
    const callsAfterFirstSpecialize = pipeCalls.length;
    expect(callsAfterFirstSpecialize).toBe(4);
    expect(pipeCalls.some((c) => c.label === 'echo-stones-monolith-0-1')).toBe(true);
    expect(pipeCalls.some((c) => c.label === 'echo-stones-pulse-ring-1')).toBe(true);

    // Subsequent frames reuse cached pipelines cleanly.
    pass.encode(fake.makeCtx({ quality: 'low' }));
    expect(pipeCalls).toHaveLength(callsAfterFirstSpecialize);
    pass.destroy();
  });

  it('uses power-free shader-f16, excludes O’Neill Option B glass strips (even 6 & odd 3), sets standalone viewport & settles waitForPendingPipelines()', async () => {
    expect(ECHO_STONES_HDR_CAP).toBe(2.4);
    expect(buildEchoStonesShaderWgsl(true)).toBe(ECHO_STONES_SHADER_F16_WGSL);
    expect(ECHO_STONES_SHADER_F16_WGSL).toContain('enable f16;');
    // Power-free WGSL hygiene on echo-stones body (zero pow(), zero derivatives, smoothstep lo < hi).
    expect(echoStonesBodyWgsl).not.toMatch(/\bpow\s*\(/);
    expect(echoStonesBodyWgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
    for (const m of echoStonesBodyWgsl.matchAll(
      /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g,
    )) {
      expect(Number(m[1])).toBeLessThan(Number(m[2]));
    }
    expect(echoStonesBodyWgsl).toContain('ECHO_HDR_CAP');
    expect(echoStonesBodyWgsl).toContain('rimAmt');

    // O'Neill Option B even 6 & odd 3 glass-strip exclusion (open rings & Option A unaffected).
    const base = fakeRing();
    const circM = Math.round(2 * Math.PI * 3_200);
    const optB6: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      circumferenceM: circM,
      widthM: 32_000,
    };
    const optB3: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      widthM: 32_000,
    };
    const optA: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 1,
      circumferenceM: circM,
      widthM: 32_000,
    };
    const landPos = { ts0: 0, s: circM * 0.08, u: 0, h: 0 };
    const glassPos = { ts0: 0, s: circM * 0.25, u: 0, h: 0 };

    expect(isEchoStoneInOneillWindow(base, glassPos)).toBe(false);
    expect(isEchoStoneInOneillWindow(optA, glassPos)).toBe(false);
    expect(isEchoStoneInOneillWindow(optB6, landPos)).toBe(false);
    expect(isEchoStoneInOneillWindow(optB6, glassPos)).toBe(true);
    expect(isEchoStoneInOneillWindow(optB3, landPos)).toBe(false);
    expect(isEchoStoneInOneillWindow(optB3, glassPos)).toBe(true);

    const scratch = createEchoStonePackScratch(8);
    const packedCount = packVisibleEchoStonesInto(
      [
        { pos: { ts0: 0, s: circM * 0.08 + 15, u: 0, h: 0 }, timbre: 'crystal', cadence: 'beacon' },
        { pos: glassPos, timbre: 'brass', cadence: 'welcome' },
      ],
      landPos,
      circM,
      scratch.instanceData,
      scratch.selIdx,
      scratch.selDistSq,
      160,
      8,
      optB6,
    );
    expect(packedCount).toBe(1);

    // Hardware shader-f16, standalone applySharedColorViewport, and waitForPendingPipelines().
    const fake = makeFakeDevice();
    (fake.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const releaseSpecs: Array<() => void> = [];
    const origAsync = fake.device.createRenderPipelineAsync;
    (fake.device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync =
      vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        if (desc.label?.includes('-0-1') || desc.label?.includes('ring-1')) {
          await new Promise<void>((resolve) => {
            releaseSpecs.push(resolve);
          });
        }
        return await origAsync(desc);
      });

    const pass = createEchoStonesPass();
    await pass.init(fake.device, base);
    expect(pass.usingF16).toBe(true);
    pass.setEchoStones([
      { pos: { ts0: 0, s: 12, u: 0, h: 0 }, timbre: 'crystal', cadence: 'beacon' },
    ]);
    pass.setReducedMotion(true);

    const standalonePassMock = {
      ...fake.makePassMock(),
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
    };
    const ctx = fake.makeCtx({
      quality: 'low',
      width: 960,
      height: 540,
      encoder: {
        beginRenderPass: vi.fn(() => standalonePassMock),
      } as unknown as GPUCommandEncoder,
    });
    pass.encode(ctx);
    expect(standalonePassMock.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(standalonePassMock.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(pass.pendingSpecializedPipelineCount).toBe(2);

    let settled = false;
    const waiter = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    while (releaseSpecs.length > 0) releaseSpecs.shift()?.();
    await waiter;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('runs without WebGPU globals, falls back shader-f16 -> f32, guards targets pre-write, deduplicates uploads, and stays finite at extreme ts0', async () => {
    // 1. Metal-3 ordered finite WGSL guards across f32 & f16 shaders (zero self-equality).
    for (const [label, code] of [
      ['f32', ECHO_STONES_SHADER_WGSL],
      ['f16', ECHO_STONES_SHADER_F16_WGSL],
    ] as const) {
      expect(code, `${label} must not use self-equality NaN check`).not.toMatch(
        /\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/,
      );
      expect(code, `${label} must include clampEchoHdr`).toContain('fn clampEchoHdr(');
      expect(code, `${label} must include echoSafeF16Vec3`).toContain('fn echoSafeF16Vec3(');
    }

    // 2. Overflow-safe wrapEchoStoneAbsS / safeEchoStoneDeltaS + trimmed lowercase defaulted Option B at extreme ts0.
    const circ = 320 * TILE_BASE_M;
    const hugeTs0 = 5 * 2 ** 1018;
    const optBDefaultTrimmed: RingSpec = {
      ...fakeRing(circ),
      ends: 'caps',
      bands: undefined,
      generator: '  ONEILL-BANDED-V1  ',
    };
    const optBExplicitZero: RingSpec = {
      ...fakeRing(circ),
      ends: 'caps',
      bands: 0,
      generator: '  ONEILL-BANDED-V1  ',
    };
    expect(echoStoneOneillBandPairCount(optBDefaultTrimmed)).toBe(3);
    expect(echoStoneOneillBandPairCount(optBExplicitZero)).toBe(0);

    const hugeLand = { ts0: hugeTs0, s: 1200, u: 0, h: 0 };
    const hugeWindow = { ts0: hugeTs0, s: 5000, u: 0, h: 0 };
    expect(wrapEchoStoneAbsS(hugeLand, circ)).toBeCloseTo(1200, 6);
    expect(wrapEchoStoneAbsS(hugeWindow, circ)).toBeCloseTo(5000, 6);
    expect(safeEchoStoneDeltaS(hugeLand, { ts0: hugeTs0, s: 1218 }, circ)).toBeCloseTo(18, 6);
    expect(isEchoStoneInOneillWindow(optBDefaultTrimmed, hugeLand)).toBe(false);
    expect(isEchoStoneInOneillWindow(optBDefaultTrimmed, hugeWindow)).toBe(true);
    expect(isEchoStoneInOneillWindow(optBExplicitZero, hugeWindow)).toBe(false);

    const scratch = createEchoStonePackScratch(8);
    const items: EchoStoneRenderItem[] = [
      { pos: { ts0: hugeTs0, s: 1210, u: 0, h: 0 }, timbre: 'crystal', cadence: 'beacon' },
      { pos: { ts0: hugeTs0, s: 5010, u: 0, h: 0 }, timbre: 'brass', cadence: 'welcome' },
    ];
    expect(
      packVisibleEchoStonesInto(
        items,
        hugeLand,
        circ,
        scratch.instanceData,
        scratch.selIdx,
        scratch.selDistSq,
        160,
        8,
        optBDefaultTrimmed,
      ),
    ).toBe(1);
    expect(
      packVisibleEchoStonesInto(
        items,
        hugeWindow,
        circ,
        scratch.instanceData,
        scratch.selIdx,
        scratch.selDistSq,
        160,
        8,
        optBDefaultTrimmed,
      ),
    ).toBe(0);

    // 3. Headless init without GPUShaderStage/GPUBufferUsage globals + shader-f16 -> f32 fallback.
    const fake = makeFakeDevice();
    (fake.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const shaderLabels: string[] = [];
    const origShader = fake.device.createShaderModule.bind(fake.device);
    (fake.device as unknown as { createShaderModule: unknown }).createShaderModule = vi.fn(
      (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        const mod = origShader(desc);
        return Object.assign(mod, { label: desc.label });
      },
    );
    (fake.device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync =
      vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        const modLabel = (desc.vertex.module as unknown as { label?: string }).label;
        if (modLabel === 'echo-stones-f16') {
          throw new Error('simulated f16 compile failure');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      });
    const writeSpy = vi.spyOn(fake.device.queue, 'writeBuffer');
    const pass = createEchoStonesPass();
    await pass.init(fake.device, optBDefaultTrimmed);
    expect(pass.usingF16).toBe(false);
    expect(shaderLabels).toEqual(['echo-stones-f16', 'echo-stones']);

    pass.setEchoStones(items);
    pass.setReducedMotion(true);

    // 4. Guards missing colorView / depthView / invalid encoder BEFORE writeBuffer.
    const writesAfterInit = writeSpy.mock.calls.length;
    const baseCtx = fake.makeCtx({
      ring: optBDefaultTrimmed,
      view: { ts0: hugeTs0, s: 1200, u: 0, h: 0, yaw: 0, pitch: 0, fovRad: 1.1 } as ViewState,
      timeS: 10,
    });
    pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
    expect(writeSpy.mock.calls.length).toBe(writesAfterInit);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // 5. Steady-state bit-exact Uint32Array dedup for both instance and params buffers under reducedMotion.
    pass.encode(baseCtx);
    const expectedInstanceBytes = ECHO_STONE_INSTANCE_FLOATS * 4;
    expect(pass.stats.lastUploadedBytes).toBe(expectedInstanceBytes + 32);
    const writesAfterFirst = writeSpy.mock.calls.length;

    pass.encode({ ...baseCtx, timeS: 500 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeSpy.mock.calls.length).toBe(writesAfterFirst);

    // Disabling reducedMotion uploads only the 32-byte params buffer (instances stay cached).
    pass.setReducedMotion(false);
    pass.encode({ ...baseCtx, timeS: 500 });
    expect(pass.stats.lastUploadedBytes).toBe(32);
    expect(writeSpy.mock.calls.length).toBe(writesAfterFirst + 1);

    pass.destroy();
    expect(pass.stats.lastUploadedBytes).toBe(0);
  });

  it('expands shader-f16 varyings, Blinn-Phong/Fresnel, and exp2 pulse rings with IEEE binary16/FTZ parity and < 65504 bounds (#736)', () => {
    const f16MinNormal = 6.103515625e-5;
    const f16Max = 65504;
    const f32ToF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const ax = Math.abs(x);
      if (ax < f16MinNormal) return 0;
      if (ax > f16Max) return Math.sign(x) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return Math.round(x * scale) / scale;
    };

    expect(ECHO_STONES_SHADER_WGSL).toContain('alias es_v2 = vec2<f32>;');
    expect(ECHO_STONES_SHADER_WGSL).toContain('alias es_v4 = vec4<f32>;');
    expect(ECHO_STONES_SHADER_F16_WGSL).toContain('alias es_v2 = vec2<f16>;');
    expect(ECHO_STONES_SHADER_F16_WGSL).toContain('alias es_v4 = vec4<f16>;');
    expect(echoStonesBodyWgsl).toContain('worldNormal: es_v3');
    expect(echoStonesBodyWgsl).toContain('emissive: es_v3');
    expect(echoStonesBodyWgsl).toContain('specParams: es_v2');
    expect(echoStonesBodyWgsl).toContain('ringParams: es_v4');
    expect(echoStonesBodyWgsl).toContain('exp2(-min(d1 * d1 * es_f(1.44269504), es_f(40.0)))');
    expect(echoStonesBodyWgsl).not.toMatch(/\bexp\s*\(/);
    expect(ECHO_STONES_SHADER_WGSL).not.toMatch(/\b\d+\.\d+h\b/);
    expect(ECHO_STONES_SHADER_F16_WGSL).not.toMatch(/\b\d+\.\d+h\b/);

    // Worst-case intermediates under hue-preserving <= 64 clamp stay strictly << 65504.
    const maxDirect = 64 * 64 * 1.85;
    const maxHemi = 64 * (64 * 0.28) * 2.0;
    const maxSpecRim = 64 * (0.35 + 0.22);
    const maxPulseArg = (1.0 * 18.0) ** 2 * Math.LOG2E;
    const maxPulseGlow = 64 * 64;
    expect(maxDirect + maxHemi + maxSpecRim + 64).toBeLessThan(f16Max);
    expect(maxPulseArg).toBeLessThan(f16Max);
    expect(maxPulseGlow).toBeLessThan(f16Max);

    // IEEE binary16 + FTZ parity for Blinn-Phong specular + Fresnel rim + exp2 harmonic ring bands.
    let maxSpecRimDiff = 0;
    let maxPulseDiff = 0;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const ndoth = t;
      const ndh8_32 = ndoth ** 8;
      const ndh32_32 = ndoth ** 32;
      const spec32 = (ndh8_32 * 0.4 + ndh32_32 * 0.6) * 0.3;
      const rim32 = (1 - t) ** 3 * 0.22;

      const nh = f32ToF16(ndoth);
      const nh2 = f32ToF16(nh * nh);
      const nh4 = f32ToF16(nh2 * nh2);
      const nh8 = f32ToF16(nh4 * nh4);
      const nh16 = f32ToF16(nh8 * nh8);
      const nh32 = f32ToF16(nh16 * nh16);
      const spec16 = f32ToF16(
        f32ToF16(f32ToF16(nh8 * f32ToF16(0.4)) + f32ToF16(nh32 * f32ToF16(0.6))) * f32ToF16(0.3),
      );
      const f1 = f32ToF16(1 - f32ToF16(t));
      const rim16 = f32ToF16(f32ToF16(f32ToF16(f1 * f1) * f1) * f32ToF16(0.22));
      maxSpecRimDiff = Math.max(maxSpecRimDiff, Math.abs(spec32 + rim32 - (spec16 + rim16)));

      const r = t * 0.99;
      const d1_32 = (r - 0.52) * 18.0;
      const b1_32 = Math.exp(-(d1_32 * d1_32)) * 0.85;
      const rH = f32ToF16(r);
      const d1H = f32ToF16(f32ToF16(rH - f32ToF16(0.52)) * f32ToF16(18.0));
      const argH = Math.min(f32ToF16(f32ToF16(d1H * d1H) * f32ToF16(Math.LOG2E)), 40);
      const b1_16 = f32ToF16(f32ToF16(2 ** -argH) * f32ToF16(0.85));
      maxPulseDiff = Math.max(maxPulseDiff, Math.abs(b1_32 - b1_16));
    }
    expect(maxSpecRimDiff).toBeLessThan(0.005);
    expect(maxPulseDiff).toBeLessThan(0.005);
  });
});
