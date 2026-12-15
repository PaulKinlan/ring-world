import {
  type FrameContext,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AmbientResources } from '../ambient/resources.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ShadowResources } from '../shadows/resources.ts';
import decalBodyWgsl from './decal.wgsl?raw';
import {
  buildWorldMarkingsShaderWgsl,
  createWorldMarkingsPass,
  flag,
  isWorldMarkingInOneillWindow,
  packVisibleMarkingsInto,
  safeWorldMarkingDeltaS,
  WORLD_MARKINGS_SHADER_F16_WGSL,
  WORLD_MARKINGS_SHADER_WGSL,
  wrapWorldMarkingAbsS,
} from './pass.ts';

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
});

import {
  DECAL_INSTANCE_FLOATS,
  MARKING_DRAW_DISTANCE_M,
  MAX_VISIBLE_DECALS,
  WORLD_MARKINGS_FLAG,
  WORLD_MARKINGS_PASS_ORDER,
  type WorldMarkingRenderItem,
} from './types.ts';
import { buildMarkingsGallery } from './workbench.ts';

function fakeRing(circumferenceM = 1_000_000): RingSpec {
  return {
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
    timeS: 10,
    ...overrides,
  } as ViewState;
}

function makeFakeDevice(
  opts: {
    failOnBuffer?: number;
    failOnTexture?: number;
    failOnTextureLabel?: string;
    deferAsyncPipeline?: boolean;
    failSpecPipeline?: boolean;
    syncOnly?: boolean;
    hasF16?: boolean;
  } = {},
) {
  let buffersCreated = 0;
  let texturesCreated = 0;
  const destroyed: string[] = [];
  const boundGroups: number[] = [];
  const layoutEntries: GPUBindGroupLayoutDescriptor['entries'][] = [];
  const pipelineCalls: { label?: string; async: boolean }[] = [];
  const shaderSources: string[] = [];
  const viewports: Array<[number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const setPipelines: unknown[] = [];
  const pendingResolvers: Array<{ resolve: (p: unknown) => void; reject: (e: unknown) => void }> =
    [];
  let writeBufferCalls = 0;
  let beginPassCalls = 0;
  let drawCalls = 0;
  let bindGroupCalls = 0;

  const device = {
    features: new Set<string>(opts.hasF16 ? ['shader-f16'] : []),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
      writeTexture: () => {},
    },
    createShaderModule: (desc: GPUShaderModuleDescriptor) => {
      shaderSources.push(desc.code);
      return {};
    },
    createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
      if (desc.label === 'world-markings') {
        layoutEntries.push(desc.entries);
      }
      return {};
    },
    createPipelineLayout: () => ({}),
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
      pipelineCalls.push({ label: desc.label, async: false });
      return { label: desc.label ?? 'sync' };
    },
    ...(opts.syncOnly
      ? {}
      : {
          createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
            pipelineCalls.push({ label: desc.label, async: true });
            const pipe = { label: desc.label ?? 'async' };
            if (opts.deferAsyncPipeline && desc.label !== 'world-markings') {
              return new Promise((resolve, reject) => {
                pendingResolvers.push({ resolve: () => resolve(pipe), reject });
              });
            }
            if (opts.failSpecPipeline && desc.label !== 'world-markings') {
              return Promise.reject(new Error(`spec fail ${desc.label}`));
            }
            return Promise.resolve(pipe);
          },
        }),
    createSampler: () => ({}),
    createBindGroup: () => {
      bindGroupCalls++;
      return { id: bindGroupCalls };
    },
    createBuffer: (desc: GPUBufferDescriptor) => {
      buffersCreated++;
      if (opts.failOnBuffer === buffersCreated) {
        throw new Error(`OOM buffer ${buffersCreated}`);
      }
      const label = desc.label ?? `buf-${buffersCreated}`;
      return {
        label,
        destroy: () => destroyed.push(label),
      };
    },
    createTexture: (desc: GPUTextureDescriptor) => {
      texturesCreated++;
      if (
        opts.failOnTexture === texturesCreated ||
        (opts.failOnTextureLabel && desc.label === opts.failOnTextureLabel)
      ) {
        throw new Error(`OOM texture ${desc.label ?? texturesCreated}`);
      }
      const label = desc.label ?? `tex-${texturesCreated}`;
      return {
        label,
        createView: () => ({ label: `${label}-view` }),
        destroy: () => destroyed.push(label),
      };
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      beginPassCalls++;
      return {
        setViewport: (x: number, y: number, w: number, h: number) => {
          viewports.push([x, y, w, h]);
        },
        setScissorRect: (x: number, y: number, w: number, h: number) => {
          scissors.push([x, y, w, h]);
        },
        setPipeline: (p: unknown) => {
          setPipelines.push(p);
        },
        setBindGroup: (index: number) => {
          boundGroups.push(index);
        },
        draw: () => {
          drawCalls++;
        },
        end: () => {},
      };
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    destroyed,
    boundGroups,
    layoutEntries,
    pipelineCalls,
    shaderSources,
    viewports,
    scissors,
    setPipelines,
    pendingResolvers,
    stats: () => ({ writeBufferCalls, beginPassCalls, drawCalls, bindGroupCalls }),
  };
}

describe('WorldMarkingsPass CPU & lifecycle invariants (#172)', () => {
  it('registers flag, pass order, and valid Metal 3 WGSL shader source', () => {
    expect(flag).toBe(WORLD_MARKINGS_FLAG);
    expect(WORLD_MARKINGS_PASS_ORDER).toBe(PASS_ORDER.groundcover + 5);
    expect(WORLD_MARKINGS_PASS_ORDER).toBe(245);
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('fn vs(');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('fn fs(');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('lightSampleAtVec4x4');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('octDecode');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('unprojectReversedZ');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('linearDepthFromReversedZ(');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('shadowAt(');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('ambientAt(');
    // TAA dynamic-resolution guard (#1216): must unproject via depthTex internal dims, not viewport.
    expect(decalBodyWgsl).not.toContain('frame.viewport.zw');
    expect(decalBodyWgsl).toContain('textureDimensions(depthTex, 0)');
    // Camera-invariant weathering guard (#1216): seedShift must never hash camera-relative centerRadius.xyz.
    const seedShiftExpr = /let seedShift[\s\S]*?;/.exec(decalBodyWgsl)?.[0] ?? '';
    expect(seedShiftExpr).toContain('d.normalWeather.x');
    expect(seedShiftExpr).not.toMatch(/d\.centerRadius\.[xyz]/);
    // Must never pass array<...> by value in decal.wgsl (Metal 3 compiler guard).
    expect(decalBodyWgsl).not.toMatch(/fn\s+\w+\([^)]*array</);
    expect(decalBodyWgsl).not.toContain('lightSampleAtVec4(');
    // Hardware Early-Z guard (#736): alpha-0 early returns replace `discard;` under src-alpha blend.
    expect(decalBodyWgsl).not.toMatch(/\bdiscard\s*;/);
    // Conditional shader-f16 + pure-f32 fallback builder (#736).
    expect(WORLD_MARKINGS_SHADER_WGSL).not.toContain('enable f16;');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('alias wmf16 = f32;');
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).toContain('alias wmf16 = f16;');
    expect(buildWorldMarkingsShaderWgsl(false)).toBe(WORLD_MARKINGS_SHADER_WGSL);
    expect(buildWorldMarkingsShaderWgsl(true)).toBe(WORLD_MARKINGS_SHADER_F16_WGSL);
  });

  it('culls to MAX_VISIBLE_DECALS nearest camera across the s = 0 seam and rejects non-finite items', () => {
    const circumferenceM = 100 * TILE_BASE_M; // 100 tiles
    const cam = { ts0: 0, s: 2, u: 0, h: 2 };
    const items: WorldMarkingRenderItem[] = [];

    // 1 marking right across the s = 0 wrap seam (distance = 5 m behind camera).
    items.push({
      id: 'seam-wrap',
      pos: { ts0: 99, s: TILE_BASE_M - 3, u: 0, h: 2 },
      normal: [1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 0.6,
      stampId: 'handprint',
      pigment: 'spore-ink',
      weathering: 0.2,
      sheltered: true,
    });

    // 80 valid markings at increasing distances inside draw distance + 1 beyond draw distance.
    for (let i = 0; i < 80; i++) {
      items.push({
        id: `m-${i}`,
        pos: { ts0: 0, s: 10 + i * 1.5, u: 0, h: 2 },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        radiusM: 0.5,
        stampId: 'arrow',
        pigment: 'ochre',
        weathering: 0,
      });
    }
    items.push({
      id: 'too-far',
      pos: { ts0: 0, s: MARKING_DRAW_DISTANCE_M + 20, u: 0, h: 2 },
      normal: [-1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 0.5,
      stampId: 'arrow',
      pigment: 'ochre',
      weathering: 0,
    });
    // Non-finite poison item must be skipped cleanly.
    items.push({
      id: 'nan-item',
      pos: { ts0: 0, s: Number.NaN, u: 0, h: 2 },
      normal: [-1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 0.5,
      stampId: 'arrow',
      pigment: 'ochre',
      weathering: 0,
    });

    const out = new Float32Array(MAX_VISIBLE_DECALS * DECAL_INSTANCE_FLOATS);
    const selIdx = new Int32Array(MAX_VISIBLE_DECALS);
    const selDistSq = new Float64Array(MAX_VISIBLE_DECALS);

    const packed = packVisibleMarkingsInto(items, cam, circumferenceM, out, selIdx, selDistSq);
    expect(packed).toBe(MAX_VISIBLE_DECALS);
    // Nearest item must be the seam-wrapped marking at ds = -5 m.
    expect(out[0]).toBeCloseTo(-5, 3);
    expect(out[1]).toBeCloseTo(0, 3);
    expect(out[2]).toBeCloseTo(0, 3);
    // Emissive lane for spore-ink is nonzero, sheltered = 1.
    expect(out[21]).toBeGreaterThan(0.5);
    expect(out[23]).toBe(1);
  });

  it('skips GPU writes and render passes completely when 0 markings are visible', async () => {
    const fake = makeFakeDevice();
    const pass = createWorldMarkingsPass();
    const ring = fakeRing();
    await pass.init(fake.device, ring);

    const ctx: FrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      view: fakeView(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high',
      timeS: 10,
    };

    // Empty list -> 0 draws, 0 writeBuffer during encode, 0 beginRenderPass.
    const writesAfterInit = fake.stats().writeBufferCalls;
    pass.encode(ctx);
    expect(pass.lastVisibleCount).toBe(0);
    expect(pass.lastDrawCalls).toBe(0);
    expect(fake.stats().beginPassCalls).toBe(0);
    expect(fake.stats().writeBufferCalls).toBe(writesAfterInit);

    // Out-of-range marking -> still 0 draws, 0 beginRenderPass.
    pass.setMarkings([
      {
        id: 'far',
        pos: { ts0: 0, s: 500, u: 0, h: 2 },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        radiusM: 0.5,
        stampId: 'arch-motif',
        pigment: 'chalk',
        weathering: 0,
      },
    ]);
    pass.encode(ctx);
    expect(pass.lastVisibleCount).toBe(0);
    expect(fake.stats().beginPassCalls).toBe(0);

    pass.destroy();
    pass.destroy(); // idempotent
  });

  it('rebuilds bind group when depthView or normalRoughness changes on resize/mode switch', async () => {
    const fake = makeFakeDevice();
    const pass = createWorldMarkingsPass();
    const ring = fakeRing();
    await pass.init(fake.device, ring);
    pass.setMarkings(buildMarkingsGallery());

    const frameUniforms = { id: 'fu' } as unknown as GPUBuffer;
    const depthA = { id: 'dA' } as unknown as GPUTextureView;
    const depthB = { id: 'dB' } as unknown as GPUTextureView;
    const nrA = { id: 'nrA' } as unknown as GPUTextureView;

    const baseCtx: HifiFrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: depthA,
      frameUniforms,
      width: 1280,
      height: 720,
      view: fakeView(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high',
      timeS: 10,
    };

    pass.encode(baseCtx);
    expect(pass.lastVisibleCount).toBe(16);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastBindGroupRebuilds).toBe(1);
    // Must bind @group(0) pass, @group(1) ShadowResources, and @group(2) AmbientResources (#1216).
    expect(fake.boundGroups.slice(0, 3)).toEqual([0, 1, 2]);

    // Steady state reuses cached bind group.
    pass.encode(baseCtx);
    expect(pass.lastBindGroupRebuilds).toBe(1);

    // Resize changes depthView -> rebuilds bind group.
    pass.encode({ ...baseCtx, depthView: depthB });
    expect(pass.lastBindGroupRebuilds).toBe(2);

    // Enabling M1.5 normalRoughness view -> rebuilds bind group.
    const hifiWithNr: HifiFrameContext = {
      ...baseCtx,
      depthView: depthB,
      targets: {
        views: { normalRoughness: nrA },
        textures: {},
        internalWidth: 1280,
        internalHeight: 720,
        outputWidth: 1280,
        outputHeight: 720,
        requestDepthCopy: () => {},
      },
    };
    pass.encode(hifiWithNr);
    expect(pass.lastBindGroupRebuilds).toBe(3);

    pass.destroy();
  });

  it('rolls back partial GPU allocations and releases Shadow/Ambient resources on init() OOM (#1216)', async () => {
    // Fail on fallbackNrTex after buffers, atlasTex, ShadowResources, and AmbientResources were acquired.
    const fake = makeFakeDevice({ failOnTextureLabel: 'world-markings-fallback-nr' });
    const pass = createWorldMarkingsPass();
    await expect(pass.init(fake.device, fakeRing())).rejects.toThrow(
      'OOM texture world-markings-fallback-nr',
    );
    expect(fake.destroyed).toEqual(
      expect.arrayContaining([
        'world-markings-decals',
        'world-markings-params',
        'world-markings-atlas',
        'shadow uniforms',
        'ambient sample params',
      ]),
    );
  });

  it('is a strict no-op after destroy() and replays markings cleanly after re-init()', async () => {
    const fake = makeFakeDevice();
    const pass = createWorldMarkingsPass();
    const ring = fakeRing();
    await pass.init(fake.device, ring);
    pass.setMarkings(buildMarkingsGallery());

    const ctx: FrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      view: fakeView(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high',
      timeS: 10,
    };

    pass.destroy();
    pass.encode(ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(fake.stats().beginPassCalls).toBe(0);

    // Re-init simulates WebGPU device loss recovery; stored markings remain intact.
    await pass.init(fake.device, ring);
    pass.authoredVisibility.onlyLocal = true;
    pass.encode(ctx);
    expect(pass.lastVisibleCount).toBe(0);
    pass.authoredVisibility.onlyLocal = false;
    pass.encode(ctx);
    expect(pass.lastVisibleCount).toBe(16);
    expect(pass.lastDrawCalls).toBe(1);
    pass.destroy();
  });

  it('flushes ShadowResources, skips stale normalRoughness when prepassRan is false, clears colorAttachment.view on beginRenderPass throw, and guards WGSL texture dims (#1493)', async () => {
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('if (nrDims.x > 0 && nrDims.y > 0)');

    const fake = makeFakeDevice();
    const pass = createWorldMarkingsPass();
    const ring = fakeRing();
    await pass.init(fake.device, ring);
    pass.setMarkings(buildMarkingsGallery());

    const flushSpy = vi.spyOn(ShadowResources.prototype, 'flush');
    try {
      const staleNr = { id: 'stale-nr' } as unknown as GPUTextureView;
      const depthView = { id: 'depth-view' } as unknown as GPUTextureView;
      const frameUniforms = { id: 'fu' } as unknown as GPUBuffer;
      let lastDesc: GPURenderPassDescriptor | null = null;
      let shouldThrowOnBegin = false;

      const makeCtx = (prepassRan: boolean): HifiFrameContext => ({
        device: fake.device,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            lastDesc = desc;
            if (shouldThrowOnBegin) throw new Error('simulated beginRenderPass failure');
            return fake.encoder.beginRenderPass(desc);
          },
        } as unknown as GPUCommandEncoder,
        colorView: { id: 'scene-color' } as unknown as GPUTextureView,
        depthView,
        frameUniforms,
        width: 1280,
        height: 720,
        view: fakeView(),
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        quality: 'high',
        timeS: 10,
        prepassRan,
        targets: {
          views: { normalRoughness: staleNr },
          textures: {},
          internalWidth: 1280,
          internalHeight: 720,
          outputWidth: 1280,
          outputHeight: 720,
          requestDepthCopy: () => {},
        },
      });

      pass.encode(makeCtx(false));
      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(pass.lastBindGroupRebuilds).toBe(1);

      // Switching prepassRan from false -> true swaps from fallbackNrView to real staleNr -> rebuilds bind group.
      pass.encode(makeCtx(true));
      expect(flushSpy).toHaveBeenCalledTimes(2);
      expect(pass.lastBindGroupRebuilds).toBe(2);

      // Throwing inside beginRenderPass must still clear #colorAttachment.view in finally.
      shouldThrowOnBegin = true;
      expect(() => pass.encode(makeCtx(true))).toThrow('simulated beginRenderPass failure');
      const colorAtt = [
        ...((lastDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      expect(colorAtt?.view).toBeUndefined();
    } finally {
      flushSpy.mockRestore();
      pass.destroy();
    }
  });

  it('guards WGSL smoothstep & conditional shadowAt, rejects non-finite pack bounds/malformed items, and clears view when pass.end() throws (#1833)', async () => {
    // 1. WGSL guards smoothstep low < high and avoids eager select() around 4-tap PCF shadowAt().
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('let fadeStart = max(passParams.info.z, 0.0);');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain(
      'let drawDist = max(passParams.info.w, fadeStart + 1.0);',
    );
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('smoothstep(fadeStart, drawDist, camDist)');
    expect(decalBodyWgsl).not.toContain('select(1.0, shadowAt(');
    expect(decalBodyWgsl).toContain('if (ndotl > 0.0 && sunVis > 0.001)');
    expect(decalBodyWgsl).toContain('lightInvExtent');
    expect(decalBodyWgsl).toContain('if (dot(d.emissiveShelter.rgb, d.emissiveShelter.rgb) > 0.0)');

    // 2. Non-finite maxDistM/maxVisible returns 0; malformed items lacking pos/normal/tangent are skipped cleanly.
    const out = new Float32Array(4 * DECAL_INSTANCE_FLOATS);
    const selIdx = new Int32Array(4);
    const selDistSq = new Float64Array(4);
    const validItem: WorldMarkingRenderItem = {
      id: 'ok',
      pos: { ts0: 0, s: 5, u: 0, h: 2 },
      normal: [-1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 0.5,
      stampId: 'arrow',
      pigment: 'ochre',
      weathering: 0,
    };
    const cam = { ts0: 0, s: 0, u: 0, h: 2 };
    expect(
      packVisibleMarkingsInto(
        [validItem],
        cam,
        1_000_000,
        out,
        selIdx,
        selDistSq,
        Number.POSITIVE_INFINITY,
        4,
      ),
    ).toBe(0);
    expect(
      packVisibleMarkingsInto(
        [validItem],
        cam,
        1_000_000,
        out,
        selIdx,
        selDistSq,
        100,
        Number.POSITIVE_INFINITY,
      ),
    ).toBe(0);
    expect(
      packVisibleMarkingsInto(
        [
          { id: 'bad-no-pos' } as unknown as WorldMarkingRenderItem,
          {
            id: 'bad-no-normal',
            pos: { ts0: 0, s: 4, u: 0, h: 2 },
          } as unknown as WorldMarkingRenderItem,
          validItem,
        ],
        cam,
        1_000_000,
        out,
        selIdx,
        selDistSq,
      ),
    ).toBe(1);

    // 3. Throwing pass.end() still clears #colorAttachment.view.
    const fake = makeFakeDevice();
    const pass = createWorldMarkingsPass();
    const ring = fakeRing();
    await pass.init(fake.device, ring);
    pass.setMarkings([validItem]);

    let capturedDesc: GPURenderPassDescriptor | null = null;
    expect(() =>
      pass.encode({
        device: fake.device,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end: () => {
                throw new Error('end failed');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        view: fakeView(),
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        quality: 'high',
        timeS: 10,
      }),
    ).toThrow('end failed');
    const att = [...((capturedDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [])][0];
    expect(att?.view).toBeUndefined();
    const dsAtt = (capturedDesc as GPURenderPassDescriptor | null)?.depthStencilAttachment;
    expect(dsAtt?.depthReadOnly).toBe(true);
    expect(dsAtt?.view).toBeUndefined();
    pass.destroy();
  });

  it('exposes WM_HAS_* overrides, shader-f16 selection, viewport/scissor clamping, #5060 VERTEX|FRAGMENT visibility, and caches lazy specialized pipelines safely (#736, #5060)', async () => {
    expect(decalBodyWgsl).toContain('override WM_HAS_NR: bool = true;');
    expect(decalBodyWgsl).toContain('override WM_HAS_EMISSIVE: bool = true;');
    expect(decalBodyWgsl).toContain('override WM_HAS_DIST_FADE: bool = true;');
    expect(decalBodyWgsl).toContain('override WM_HAS_AMBIENT: bool = true;');
    expect(decalBodyWgsl).toContain('out.clipPos.z += zFence;');

    // 1. Deferred async specialization: draws with default fallback until compiled, deduplicates in-flight warms, and swaps cleanly.
    const fake = makeFakeDevice({ deferAsyncPipeline: true, hasF16: true });
    const pass = createWorldMarkingsPass();
    const ring = fakeRing();
    await pass.init(fake.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(fake.shaderSources[0]).toContain('enable f16;');

    // Bindings 2 (depthTex) and 3 (normalRoughTex) include VERTEX visibility for #5060 TBDR fence.
    const entries = [...(fake.layoutEntries[0] ?? [])];
    expect(entries.find((e) => e.binding === 2)?.visibility).toBe(
      GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
    );
    expect(entries.find((e) => e.binding === 3)?.visibility).toBe(
      GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
    );

    const ochreItem: WorldMarkingRenderItem = {
      id: 'ochre-near',
      pos: { ts0: 0, s: 10, u: 0, h: 2 },
      normal: [-1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 0.5,
      stampId: 'arrow',
      pigment: 'ochre',
      weathering: 0,
    };
    const sporeFarItem: WorldMarkingRenderItem = {
      id: 'spore-far',
      pos: { ts0: 0, s: 135, u: 0, h: 2 },
      normal: [-1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 0.5,
      stampId: 'handprint',
      pigment: 'spore-ink',
      weathering: 0,
    };
    pass.setMarkings([ochreItem]);

    const ctx: FrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      view: fakeView(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high',
      timeS: 10,
    };

    // Frame 1 & 2 before resolve: M1 + non-emissive + close -> specKey=0, deduped to 1 async compile, draws with base fallback.
    pass.encode(ctx);
    pass.encode(ctx);
    expect(pass.lastSpecKey).toBe(0);
    expect(fake.pipelineCalls).toHaveLength(2);
    expect(fake.setPipelines[0]).toEqual({ label: 'world-markings' });
    expect(fake.setPipelines[1]).toEqual({ label: 'world-markings' });

    // Resolve spec.0 -> subsequent frames switch to world-markings.spec.0.
    fake.pendingResolvers[0]?.resolve(undefined);
    await Promise.resolve();
    pass.encode(ctx);
    expect(fake.setPipelines[2]).toEqual({ label: 'world-markings.spec.0' });

    // HiFi + spore-ink + horizon distance + active GTAO -> specKey = 1 | 2 | 4 | 8 = 15 (already compiled at init!).
    const ambient = AmbientResources.for(fake.device);
    ambient.setPacked({ id: 'ao' } as unknown as GPUTextureView, 1.0);
    pass.setMarkings([sporeFarItem]);
    pass.encode({
      ...ctx,
      targets: {
        views: { normalRoughness: {} as GPUTextureView },
        textures: {},
        internalWidth: 960,
        internalHeight: 540,
        outputWidth: 1280,
        outputHeight: 720,
        requestDepthCopy: () => {},
      },
    } as HifiFrameContext);
    expect(pass.lastSpecKey).toBe(15);
    expect(fake.pipelineCalls).toHaveLength(2);
    expect(fake.setPipelines[3]).toEqual({ label: 'world-markings' });
    // Verify 5-arg applySharedColorViewport uses internalWidth/Height when valid and falls back to ctx dims otherwise.
    expect(fake.viewports[0]).toEqual([0, 0, 1280, 720]);
    expect(fake.scissors[0]).toEqual([0, 0, 1280, 720]);
    expect(fake.viewports[3]).toEqual([0, 0, 960, 540]);
    expect(fake.scissors[3]).toEqual([0, 0, 960, 540]);
    ambient.setPacked(null, 0);

    // 2. Stale async specialization resolving after destroy() is ignored cleanly.
    pass.setMarkings([ochreItem]);
    pass.encode({
      ...ctx,
      targets: {
        views: { normalRoughness: {} as GPUTextureView },
        textures: {},
        internalWidth: 1280,
        internalHeight: 720,
        outputWidth: 1280,
        outputHeight: 720,
        requestDepthCopy: () => {},
      },
    } as HifiFrameContext); // triggers specKey = 1
    expect(fake.pendingResolvers).toHaveLength(2);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    fake.pendingResolvers[1]?.resolve(undefined);
    await Promise.resolve();
    pass.encode(ctx);
    expect(pass.lastDrawCalls).toBe(0);

    // 3. Rejection latches failure without throwing or retrying every frame, and syncOnly compiles pure-f32 synchronously.
    const failFake = makeFakeDevice({ failSpecPipeline: true });
    const failPass = createWorldMarkingsPass();
    await failPass.init(failFake.device, ring);
    expect(failPass.usingF16).toBe(false);
    expect(failFake.shaderSources[0]).not.toContain('enable f16;');
    failPass.setMarkings([ochreItem]);
    failPass.encode({ ...ctx, device: failFake.device, encoder: failFake.encoder });
    await Promise.resolve();
    await Promise.resolve();
    failPass.encode({ ...ctx, device: failFake.device, encoder: failFake.encoder });
    expect(failFake.pipelineCalls).toHaveLength(2); // 1 base + 1 latched spec attempt
    failPass.destroy();

    const syncFake = makeFakeDevice({ syncOnly: true });
    const syncPass = createWorldMarkingsPass();
    await syncPass.init(syncFake.device, ring);
    syncPass.setMarkings([ochreItem]);
    syncPass.encode({ ...ctx, device: syncFake.device, encoder: syncFake.encoder });
    expect(syncFake.setPipelines[0]).toEqual({ label: 'world-markings.spec.0' });
    syncPass.destroy();
  });

  it('includes star-tinted mineral relief/sheen & hue-safe HDR cap with zero pow()/derivatives, excludes O’Neill Option B glass strips, and awaits pending async pipelines cleanly', async () => {
    // 1. WGSL polish & power-free hygiene
    expect(decalBodyWgsl).toContain('var mineralSheen =');
    expect(decalBodyWgsl).toContain('let pigmentRelief =');
    expect(decalBodyWgsl).toContain('let hdrScale =');
    expect(WORLD_MARKINGS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(WORLD_MARKINGS_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);

    // 2. O'Neill Option B even-6 and odd-3 glass-strip exclusion vs open-ring / Option A preservation.
    const openRing = fakeRing();
    const circ = 30_720; // 480 tiles
    const optionA: RingSpec = {
      ...openRing,
      circumferenceM: circ,
      ends: 'caps',
      generator: 'oneill-classic-v1',
      bands: 0,
    };
    const optionB6: RingSpec = {
      ...openRing,
      circumferenceM: circ,
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: 6,
    };
    const optionB3: RingSpec = {
      ...openRing,
      circumferenceM: circ,
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: 3,
    };
    // With 3 land/window pairs (period = 1/3):
    // [0, 1/6) is Land Strip 0 (center 1/12 = 2560 m -> ts0=40, s=0),
    // [1/6, 2/6) is Window Strip 0 (center 3/12 = 7680 m -> ts0=120, s=0).
    const landPos = { ts0: 40, s: 0, u: 0, h: 2 };
    const winPos = { ts0: 120, s: 0, u: 0, h: 2 };
    expect(isWorldMarkingInOneillWindow(openRing, winPos, 1)).toBe(false);
    expect(isWorldMarkingInOneillWindow(optionA, winPos, 1)).toBe(false);
    expect(isWorldMarkingInOneillWindow(optionB6, landPos, 1)).toBe(false);
    expect(isWorldMarkingInOneillWindow(optionB6, winPos, 1)).toBe(true);
    expect(isWorldMarkingInOneillWindow(optionB3, landPos, 1)).toBe(false);
    expect(isWorldMarkingInOneillWindow(optionB3, winPos, 1)).toBe(true);

    const makeMarking = (
      id: string,
      pos: { ts0: number; s: number; u: number; h: number },
    ): WorldMarkingRenderItem => ({
      id,
      pos,
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      radiusM: 0.75,
      stampId: 'arrow',
      pigment: 'ochre',
      weathering: 0.1,
    });
    const outFloats = new Float32Array(MAX_VISIBLE_DECALS * DECAL_INSTANCE_FLOATS);
    const selIdx = new Int32Array(MAX_VISIBLE_DECALS);
    const selDistSq = new Float64Array(MAX_VISIBLE_DECALS);
    const winNearBoundary = { ts0: 81, s: 0, u: 0, h: 2 }; // 5184 m = 0.16875 -> inside window strip 0
    const landNearBoundary = { ts0: 78, s: 0, u: 0, h: 2 }; // 4992 m = 0.1625 -> land strip 0
    const camNearBoundary = { ts0: 80, s: 0, u: 0, h: 2 }; // 5120 m = 1/6 boundary
    const packedB6 = packVisibleMarkingsInto(
      [makeMarking('land', landNearBoundary), makeMarking('window', winNearBoundary)],
      camNearBoundary,
      circ,
      outFloats,
      selIdx,
      selDistSq,
      MARKING_DRAW_DISTANCE_M,
      MAX_VISIBLE_DECALS,
      optionB6,
    );
    expect(packedB6).toBe(1);
    const packedOpen = packVisibleMarkingsInto(
      [makeMarking('land', landNearBoundary), makeMarking('window', winNearBoundary)],
      camNearBoundary,
      circ,
      outFloats,
      selIdx,
      selDistSq,
      MARKING_DRAW_DISTANCE_M,
      MAX_VISIBLE_DECALS,
      openRing,
    );
    expect(packedOpen).toBe(2);

    // 3. pendingSpecializedPipelineCount, waitForPendingPipelines(), and missing-resource guards.
    const fake = makeFakeDevice({ deferAsyncPipeline: true, hasF16: true });
    const pass = createWorldMarkingsPass();
    await pass.init(fake.device, openRing);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    await pass.waitForPendingPipelines();

    pass.setMarkings([makeMarking('near', { ts0: 0, s: 10, u: 0, h: 2 })]);
    const ctx: FrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      view: fakeView(),
      origin: { absS: 0, u: 0, h: 0 },
      ring: openRing,
      quality: 'high',
      timeS: 10,
    };

    // Defensive skip when frameUniforms or depthView is missing.
    pass.encode({ ...ctx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.lastDrawCalls).toBe(0);
    pass.encode({ ...ctx, depthView: undefined as unknown as GPUTextureView });
    expect(pass.lastDrawCalls).toBe(0);

    // Trigger async specialized compile -> waitForPendingPipelines resolves once settled.
    pass.encode(ctx);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    let settled = false;
    const waiter = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    fake.pendingResolvers[0]?.resolve(undefined);
    await waiter;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // Trigger another async compile and destroy() mid-flight -> waitForPendingPipelines wakes cleanly without hanging.
    pass.encode({
      ...ctx,
      targets: {
        views: { normalRoughness: {} as GPUTextureView },
        textures: {},
        internalWidth: 1280,
        internalHeight: 720,
        outputWidth: 1280,
        outputHeight: 720,
        requestDepthCopy: () => {},
      },
    } as HifiFrameContext);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    const destroyWaiter = pass.waitForPendingPipelines();
    pass.destroy();
    await destroyWaiter;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('initializes with zero browser WebGPU globals, falls back f16->f32, deduplicates steady-state uploads, handles extreme ts0, and uses Metal-3 ordered WGSL guards', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevBuf = globalThis.GPUBufferUsage;
    const prevTex = globalThis.GPUTextureUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = undefined;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = undefined;
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = undefined;
    try {
      const ring = fakeRing();
      // 1. Overflow-safe wrapWorldMarkingAbsS / safeWorldMarkingDeltaS / Option B exclusion at extreme ts0.
      const hugeExactMultiple = 5 * 2 ** 1018;
      expect(
        wrapWorldMarkingAbsS({ ts0: hugeExactMultiple, s: 12.5, u: 0, h: 0 }, 320),
      ).toBeCloseTo(12.5, 6);
      expect(
        safeWorldMarkingDeltaS(
          { ts0: hugeExactMultiple, s: 10, u: 0, h: 0 },
          { ts0: hugeExactMultiple, s: 25, u: 0, h: 0 },
          320,
        ),
      ).toBeCloseTo(15, 6);

      const oneillRing = {
        ...ring,
        circumferenceM: 320 * TILE_BASE_M,
        ends: 'caps',
        generator: 'oneill-banded-v1',
        bands: 6,
      } as unknown as RingSpec;
      // Window strip in 3L+3W covers [1/6, 2/6) -> 0.25 * circ is dead-center of window strip 1.
      expect(
        isWorldMarkingInOneillWindow(
          oneillRing,
          { ts0: hugeExactMultiple, s: oneillRing.circumferenceM * 0.25, u: 0, h: 0 },
          1,
        ),
      ).toBe(true);

      // 2. Headless init + shader-f16 -> f32 compile fallback with all browser WebGPU globals undefined.
      const fake = makeFakeDevice({ hasF16: true });
      let pipelineAttempts = 0;
      const origCreateAsync = fake.device.createRenderPipelineAsync;
      fake.device.createRenderPipelineAsync = async (desc: GPURenderPipelineDescriptor) => {
        pipelineAttempts++;
        if (pipelineAttempts === 1) {
          throw new Error('simulated f16 compile rejection');
        }
        return origCreateAsync(desc);
      };

      const pass = createWorldMarkingsPass();
      await pass.init(fake.device, ring);
      expect(pass.usingF16).toBe(false);
      expect(fake.shaderSources[0]).toContain('enable f16;');
      expect(fake.shaderSources[1]).not.toContain('enable f16;');
      expect(pass.lastUploadedBytes).toBe(0);

      // 3. Steady-state upload deduplication: frame 1 uploads decal + params; frame 2 uploads 0 bytes.
      const item: WorldMarkingRenderItem = {
        id: 'dedup-mark',
        pos: { ts0: 0, s: 12, u: 0, h: 2 },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        radiusM: 0.6,
        stampId: 'arrow',
        pigment: 'ochre',
        weathering: 0.1,
      };
      pass.setMarkings([item]);
      const ctx: FrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        view: fakeView(),
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        quality: 'high',
        timeS: 10,
      };

      pass.encode(ctx);
      expect(pass.lastUploadedBytes).toBe(96 + 16);
      const writesAfterFirst = fake.stats().writeBufferCalls;

      pass.encode(ctx);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(fake.stats().writeBufferCalls).toBe(writesAfterFirst);

      pass.destroy();
      expect(pass.lastUploadedBytes).toBe(0);

      // 4. Metal-3 fast-math ordered finite guards in decal.wgsl (zero self-equality NaN checks).
      expect(decalBodyWgsl).toContain('if (!(depth > 0.0) || !(depth <= 1.0))');
      expect(decalBodyWgsl).toContain('if (!(lenSq > 1e-12) || !(lenSq <= 1e30))');
      expect(decalBodyWgsl).toContain(
        'if (!(abs(lx) <= 1.0) || !(abs(ly) <= 1.0) || !(abs(lz) <= 1.0))',
      );
      expect(decalBodyWgsl).toContain('(rawIn >= vec3<f32>(0.0)) & (rawIn <= vec3<f32>(1e20))');
      expect(decalBodyWgsl).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBuf;
      (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTex;
    }
  });

  it('expands shader-f16 wmvec2/wmvec4 rockNoise2 and decal erosion/alpha with 0 h-suffixes and IEEE binary16/FTZ parity (#736)', () => {
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('alias wmvec2 = vec2<f32>;');
    expect(WORLD_MARKINGS_SHADER_WGSL).toContain('alias wmvec4 = vec4<f32>;');
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).toContain('alias wmvec2 = vec2<f16>;');
    expect(WORLD_MARKINGS_SHADER_F16_WGSL).toContain('alias wmvec4 = vec4<f16>;');
    expect(decalBodyWgsl).toContain('fn rockNoise2(p: vec2<f32>) -> wmf16');
    expect(decalBodyWgsl).toContain('let eLo = weather * wmf16(0.78);');
    expect(decalBodyWgsl).not.toMatch(/\b\d+(?:\.\d+)?h\b/);

    const quantF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const ax = Math.abs(x);
      if (ax < 6.103515625e-5) return 0;
      if (ax > 65504) return Math.sign(x) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return Math.round(x * scale) / scale;
    };
    const ss = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    let maxAlphaDiff = 0;
    for (let i = 0; i <= 50; i++) {
      const t = i / 50;
      const mask = 0.05 + 0.95 * t;
      const weather = 1 - t;
      const grain = (i * 0.61803398875) % 1;
      const ndot = 0.36 + 0.64 * t;
      const f32Alpha = Math.min(
        0.96,
        Math.max(
          0,
          mask *
            ss(weather * 0.78, weather * 0.78 + 0.24, grain * 0.65 + mask * 0.55) *
            (1 - 0.62 * weather) *
            ss(0.35, 0.62, ndot) *
            (0.78 + 0.3 * grain),
        ),
      );
      const mH = quantF16(mask);
      const wH = quantF16(weather);
      const gH = quantF16(grain);
      const eLoH = quantF16(wH * quantF16(0.78));
      const eHiH = quantF16(eLoH + quantF16(0.24));
      expect(eHiH).toBeGreaterThan(eLoH);
      const erH = quantF16(
        ss(eLoH, eHiH, quantF16(quantF16(gH * quantF16(0.65)) + quantF16(mH * quantF16(0.55)))),
      );
      const wfH = quantF16(1 - quantF16(quantF16(0.62) * wH));
      const afH = quantF16(ss(quantF16(0.35), quantF16(0.62), quantF16(ndot)));
      const cmH = quantF16(quantF16(0.78) + quantF16(quantF16(0.3) * gH));
      const f16Alpha = Math.min(
        quantF16(0.96),
        quantF16(quantF16(quantF16(quantF16(mH * erH) * wfH) * afH) * cmH),
      );
      expect(Number.isFinite(f16Alpha)).toBe(true);
      maxAlphaDiff = Math.max(maxAlphaDiff, Math.abs(f16Alpha - f32Alpha));
    }
    expect(maxAlphaDiff).toBeLessThan(0.005);
  });

  it('coalesces into read-only-depth ctx.sharedColorPass with zero beginRenderPass calls and falls back otherwise (#6150)', async () => {
    const ring = fakeRing(1_000_000);
    const fake = makeFakeDevice({ syncOnly: true });
    const pass = createWorldMarkingsPass();
    await pass.init(fake.device, ring);

    pass.setMarkings([
      {
        id: 'coalesce-mark',
        pos: { ts0: 0, s: 12, u: 0, h: 2 },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        radiusM: 0.6,
        stampId: 'arrow',
        pigment: 'ochre',
        weathering: 0.1,
      },
    ]);

    const sharedViewports: Array<[number, number, number, number]> = [];
    const sharedGroups: number[] = [];
    let sharedDraws = 0;
    const sharedEncoder = {
      setViewport: (x: number, y: number, w: number, h: number) =>
        sharedViewports.push([x, y, w, h]),
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: (index: number) => sharedGroups.push(index),
      draw: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    const baseCtx: HifiFrameContext = {
      device: fake.device,
      encoder: fake.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      view: fakeView(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high',
      timeS: 10,
      targets: {
        views: {},
        textures: {},
        internalWidth: 640,
        internalHeight: 360,
        outputWidth: 1280,
        outputHeight: 720,
        requestDepthCopy: () => {},
      },
      sharedColorPass: {
        encoder: sharedEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    };

    // 1. Read-only depth sharedColorPass -> zero beginRenderPass, sets dynres viewport, draws 1x.
    pass.encode(baseCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastVisibleCount).toBe(1);
    expect(fake.stats().beginPassCalls).toBe(0);
    expect(sharedDraws).toBe(1);
    expect(sharedGroups).toEqual([0, 1, 2]);
    expect(sharedViewports).toEqual([[0, 0, 640, 360]]);

    // 2. Writable or depthless sharedColorPass falls back to standalone depthReadOnly pass (`depthTex` guard).
    const writableCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
    };
    pass.encode(writableCtx);
    expect(pass.lastCoalesced).toBe(false);
    expect(fake.stats().beginPassCalls).toBe(1);
    expect(sharedDraws).toBe(1);

    const depthlessCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false, hasReadOnlyDepth: true },
    };
    pass.encode(depthlessCtx);
    expect(pass.lastCoalesced).toBe(false);
    expect(fake.stats().beginPassCalls).toBe(2);

    // 3. Zero-visible frame and destroy reset lastCoalesced cleanly.
    pass.encode({ ...baseCtx, view: fakeView({ s: 5000 }) });
    expect(pass.lastCoalesced).toBe(false);
    pass.encode(baseCtx);
    expect(pass.lastCoalesced).toBe(true);
    pass.destroy();
    expect(pass.lastCoalesced).toBe(false);
  });
});
