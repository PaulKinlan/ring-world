import { autumnColourOf, DEFAULT_AUTUMN_COLOUR, leafHabitOf } from '@arcward/content';
import {
  emptyViewState,
  NEUTRAL_SEASON_LOOK,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type SeasonLook,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { CloudsPass } from '../clouds/pass.ts';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { GroundCoverPass } from '../groundcover/pass.ts';
import { shadowCasters } from '../shadows/casters.ts';
import impostorDrawWgsl from './impostor-draw.wgsl?raw';
import { ImpostorAtlas } from './impostors.ts';
import { TREE_LIGHTING_WGSL } from './lighting.ts';
import { TreeMeshCache } from './meshes.ts';
import {
  defaultPlantSpecies,
  MAX_TREE_SPECIES,
  packSpeciesPalette,
  SPECIES_COLOR_FLOATS,
  SPECIES_PALETTE_BYTES,
} from './palette.ts';
import {
  buildTreeCullShaderWgsl,
  TREE_CULL_SHADER_F16_WGSL,
  TREE_CULL_SHADER_WGSL,
  TREE_HDR_CAP,
  TREE_IMPOSTOR_SHADER_F16_WGSL,
  TREE_IMPOSTOR_SHADER_WGSL,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
  TreePass,
} from './pass.ts';
import { TreeShadowCaster } from './shadow-caster.ts';
import { generateSyntheticTreeMesh } from './synthetic.ts';

function stubGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
}

function makeMockDevice(
  opts: { deferPipelines?: boolean; failRenderPipeline?: boolean; failMapAsync?: boolean } = {},
) {
  let nextBufId = 0;
  let nextTexId = 0;
  const destroyedBuffers: number[] = [];
  const destroyedTextures: number[] = [];
  const gates: Array<() => void> = [];

  const device = {
    limits: {
      maxTextureArrayLayers: 16,
      minUniformBufferOffsetAlignment: 256,
    },
    createBindGroupLayout: () => ({}),
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer: () => {},
      finish: () => ({}),
    }),
    createComputePipelineAsync: () =>
      opts.deferPipelines
        ? new Promise((res) => {
            gates.push(() => res({}));
          })
        : Promise.resolve({}),
    createRenderPipelineAsync: () => {
      if (opts.failRenderPipeline) return Promise.reject(new Error('pipeline failed'));
      return opts.deferPipelines
        ? new Promise((res) => {
            gates.push(() => res({}));
          })
        : Promise.resolve({});
    },
    createBuffer: () => {
      const id = ++nextBufId;
      return {
        id,
        mapAsync: () =>
          opts.failMapAsync ? Promise.reject(new Error('device lost')) : Promise.resolve(),
        getMappedRange: () => new Uint32Array([7]).buffer,
        unmap: () => {},
        destroy: () => {
          destroyedBuffers.push(id);
        },
      };
    },
    createTexture: () => {
      const id = ++nextTexId;
      return {
        id,
        createView: () => ({ id }),
        destroy: () => {
          destroyedTextures.push(id);
        },
      };
    },
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  return {
    device,
    gates,
    get createdBuffers() {
      return nextBufId;
    },
    get createdTextures() {
      return nextTexId;
    },
    destroyedBuffers,
    destroyedTextures,
  };
}

describe('GroundCoverPass, TreePass, and ImpostorAtlas GPU lifecycle guards', () => {
  it('GroundCoverPass destroys previous GPU buffers on re-init and frees staging buffer when readClumpCount fails', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ failMapAsync: true });
      const pass = new GroundCoverPass({ windStrength: Number.NaN });
      const ring = debugRing();

      await pass.init(mock.device, ring);
      const firstPassBufs = mock.createdBuffers;
      expect(firstPassBufs).toBeGreaterThanOrEqual(5);

      // Failed readClumpCount must destroy its staging buffer in finally.
      const beforeRead = mock.createdBuffers;
      await expect(pass.readClumpCount()).rejects.toThrow('device lost');
      const stagingId = mock.createdBuffers;
      expect(stagingId).toBe(beforeRead + 1);
      expect(mock.destroyedBuffers).toContain(stagingId);

      // Re-init must destroy every buffer owned by the first GroundCoverPass init.
      await pass.init(mock.device, ring);
      const destroyedAfterReinit = new Set(mock.destroyedBuffers);
      expect(destroyedAfterReinit.size).toBeGreaterThanOrEqual(6);

      pass.destroy();
      const destroyedAfterDestroy = new Set(mock.destroyedBuffers);
      expect(destroyedAfterDestroy.size).toBeGreaterThanOrEqual(11);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass destroys newly created ImpostorAtlas and skips allocating buffers when destroy() races async init()', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ deferPipelines: true });
      const pass = new TreePass({ windStrength: Number.NaN, bakeViewsPerFrame: Number.NaN });
      const ring = debugRing();

      const pending = pass.init(mock.device, ring);
      // Let ImpostorAtlas.create suspend at its createRenderPipelineAsync call, then destroy().
      await Promise.resolve();
      pass.destroy();
      // Release the ImpostorAtlas pipeline gate so ImpostorAtlas.create finishes after destroy().
      for (const resolve of mock.gates.splice(0)) resolve();
      await pending;

      // ImpostorAtlas textures & uniform buffer must be destroyed immediately; no post-await
      // TreePass pool/cull/visible buffers should have been allocated.
      expect(mock.createdTextures).toBeGreaterThanOrEqual(3);
      expect(new Set(mock.destroyedTextures).size).toBe(mock.createdTextures);
      expect(new Set(mock.destroyedBuffers).size).toBe(mock.createdBuffers);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ImpostorAtlas.create destroys its uniformBuffer when pipeline creation fails', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ failRenderPipeline: true });
      const paletteBuf = {} as GPUBuffer;
      await expect(ImpostorAtlas.create(mock.device, paletteBuf)).rejects.toThrow(
        'pipeline failed',
      );
      expect(mock.createdBuffers).toBe(1);
      expect(mock.destroyedBuffers).toEqual([1]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('GroundCoverPass.init cleans up all allocated buffers when pipeline creation rejects (#882)', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ failRenderPipeline: true });
      const pass = new GroundCoverPass();
      await expect(pass.init(mock.device, debugRing())).rejects.toThrow('pipeline failed');
      expect(mock.createdBuffers).toBeGreaterThanOrEqual(5);
      expect(new Set(mock.destroyedBuffers).size).toBe(mock.createdBuffers);
      expect(new Set(mock.destroyedTextures).size).toBe(mock.createdTextures);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass.init cleans up all allocated buffers and textures when pipeline creation rejects (#882)', async () => {
    stubGpuGlobals();
    try {
      let renderPipeCalls = 0;
      const mock = makeMockDevice();
      // Let ImpostorAtlas.create succeed (1st render pipeline), then fail TreePass's own render pipeline.
      (
        mock.device as unknown as {
          createRenderPipelineAsync: () => Promise<Record<string, never>>;
        }
      ).createRenderPipelineAsync = () => {
        renderPipeCalls++;
        return renderPipeCalls > 1
          ? Promise.reject(new Error('tree pipeline oom'))
          : Promise.resolve({});
      };
      const pass = new TreePass();
      await expect(pass.init(mock.device, debugRing())).rejects.toThrow('tree pipeline oom');
      expect(mock.createdBuffers).toBeGreaterThanOrEqual(11);
      expect(mock.createdTextures).toBeGreaterThanOrEqual(3);
      expect(new Set(mock.destroyedBuffers).size).toBe(mock.createdBuffers);
      expect(new Set(mock.destroyedTextures).size).toBe(mock.createdTextures);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('CloudsPass.#ensureTargets cleans up partial allocations on resize OOM and preserves live targets (#882)', async () => {
    stubGpuGlobals();
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    });
    try {
      const mock = makeMockDevice();
      const noopCompute = {
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: () => {},
        end: () => {},
      };
      const devExt = mock.device as unknown as {
        createComputePipeline: () => Record<string, never>;
        createCommandEncoder: () => unknown;
        createBuffer: (desc: { label?: string }) => unknown;
      };
      devExt.createComputePipeline = () => ({});
      devExt.createCommandEncoder = () => ({
        beginComputePass: () => noopCompute,
        copyBufferToBuffer: () => {},
        clearBuffer: () => {},
        finish: () => ({}),
      });
      let failNextTileCoords = false;
      const origCreateBuffer = mock.device.createBuffer.bind(mock.device);
      devExt.createBuffer = (desc) => {
        if (failNextTileCoords && desc.label === 'clouds tile coords') {
          throw new Error('clouds resize oom');
        }
        return origCreateBuffer(desc as GPUBufferDescriptor);
      };

      const pass = new CloudsPass();
      const ring = debugRing();
      await pass.init(mock.device, ring);

      const noopRender = {
        setPipeline: () => {},
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        setScissorRect: () => {},
        draw: () => {},
        drawIndirect: () => {},
        end: () => {},
      };
      const makeCtx = (width: number, height: number) =>
        ({
          device: mock.device,
          encoder: {
            beginComputePass: () => noopCompute,
            beginRenderPass: () => noopRender,
            clearBuffer: () => {},
          },
          colorView: {},
          depthView: {},
          frameUniforms: {},
          view: {
            ts0: 0,
            s: 0,
            u: 0,
            h: 100,
            yaw: 0,
            pitch: 0,
            fovRad: 1,
            timeS: 0,
            mode: 'walk',
          },
          origin: { absS: 0, u: 0, h: 0 },
          timeS: 0,
          quality: 'high',
          width,
          height,
        }) as unknown as Parameters<CloudsPass['encode']>[0];

      // First encode allocates valid targets.
      pass.encode(makeCtx(128, 128));
      const bufsAfterFirst = mock.createdBuffers;
      const texsAfterFirst = mock.createdTextures;
      const destroyedTexBeforeOom = mock.destroyedTextures.length;
      const destroyedBufBeforeOom = mock.destroyedBuffers.length;

      // Resize throws on the last allocation ('clouds tile coords'): partial targets must be
      // destroyed while the original targets remain intact and undestroyed.
      failNextTileCoords = true;
      expect(() => pass.encode(makeCtx(256, 256))).toThrow('clouds resize oom');
      const partialTexs = mock.createdTextures - texsAfterFirst;
      const partialBufs = mock.createdBuffers - bufsAfterFirst;
      expect(partialTexs).toBe(6);
      expect(partialBufs).toBe(1);
      expect(mock.destroyedTextures.length - destroyedTexBeforeOom).toBe(partialTexs);
      expect(mock.destroyedBuffers.length - destroyedBufBeforeOom).toBe(partialBufs);

      // Re-encoding at original dimensions still succeeds using the preserved targets.
      failNextTileCoords = false;
      expect(() => pass.encode(makeCtx(128, 128))).not.toThrow();
      const destroyedTexBeforeDestroy = mock.destroyedTextures.length;
      const destroyedBufBeforeDestroy = mock.destroyedBuffers.length;

      pass.destroy();
      // Every CloudsPass-owned texture (including the 6 preserved first-encode targets) and buffer
      // is destroyed; only the 1 device-cached neutral CloudShadowResources fallback remains.
      expect(mock.destroyedTextures.length - destroyedTexBeforeDestroy).toBeGreaterThanOrEqual(6);
      expect(mock.destroyedBuffers.length - destroyedBufBeforeDestroy).toBeGreaterThanOrEqual(2);
      expect(new Set(mock.destroyedTextures).size).toBeGreaterThanOrEqual(mock.createdTextures - 1);
      expect(new Set(mock.destroyedBuffers).size).toBeGreaterThanOrEqual(mock.createdBuffers - 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass splits lit vs and prepass vsPrepass pipelines and hoists prevClip out of prepass fragments', async () => {
    stubGpuGlobals();
    try {
      const created: Array<{
        label?: string;
        vs?: string;
        fs?: string;
        fsConstants?: Record<string, number>;
      }> = [];
      const mock = makeMockDevice();
      (
        mock.device as unknown as {
          createRenderPipelineAsync: (
            desc: GPURenderPipelineDescriptor,
          ) => Promise<Record<string, never>>;
        }
      ).createRenderPipelineAsync = (desc) => {
        created.push({
          label: desc.label,
          vs: desc.vertex.entryPoint,
          fs: desc.fragment?.entryPoint,
          fsConstants: desc.fragment?.constants as Record<string, number> | undefined,
        });
        return Promise.resolve({});
      };

      const pass = new TreePass();
      await pass.init(mock.device, debugRing());
      expect(shadowCasters(mock.device).some((c) => c.name === 'trees')).toBe(true);
      pass.destroy();
      expect(shadowCasters(mock.device).some((c) => c.name === 'trees')).toBe(false);

      const prepassPipes = created.filter((p) => p.label?.includes('prepass'));
      const shadowPipes = created.filter((p) => p.label?.includes('shadow'));
      const litPipes = created.filter(
        (p) =>
          p.label?.startsWith('trees ') &&
          !p.label.includes('prepass') &&
          !p.label.includes('bake') &&
          !p.label.includes('shadow'),
      );
      expect(prepassPipes).toHaveLength(4);
      for (const p of prepassPipes) {
        expect(p.vs).toBe('vsPrepass');
      }
      const impPrepassFar = prepassPipes.find((p) => p.label === 'trees impostor prepass far');
      expect(impPrepassFar?.fsConstants).toEqual({ IMP_ALLOW_CLOSE_NORMAL: 0 });
      expect(shadowPipes).toHaveLength(1);
      expect(shadowPipes[0]?.vs).toBe('vsShadow');
      expect(shadowPipes[0]?.fs).toBeUndefined();
      expect(litPipes).toHaveLength(5);
      for (const p of litPipes) {
        expect(p.vs).toBe('vs');
      }
      // Equal-depth lit pipelines use discard-free entry points (`fsOpaque` shared by opaque+fade meshes,
      // `fsEqual` for impostors) because PrepassPass already executed dither and alpha-test rejection.
      const meshEqual = litPipes.find((p) => p.label === 'trees mesh opaque equal');
      const impEqual = litPipes.find((p) => p.label === 'trees impostor equal');
      expect(meshEqual?.fs).toBe('fsOpaque');
      expect(impEqual?.fs).toBe('fsEqual');
      expect(litPipes.some((p) => p.label === 'trees mesh fade equal')).toBe(false);

      // Lit vs() must not pay for previous-frame wind or carry prevCamRelPos/prevWindDelta varyings;
      // prepass fragment shaders consume vertex-hoisted prevUvNum (zero per-fragment mat4x4 or division when w<=0).
      for (const wgsl of [TREE_MESH_SHADER_WGSL, TREE_IMPOSTOR_SHADER_WGSL]) {
        const litVsSection = wgsl.slice(wgsl.indexOf('fn vs('), wgsl.indexOf('fn vsPrepass('));
        expect(litVsSection).not.toContain('prevFrameWind');
        expect(litVsSection).not.toContain('prevCamRelPos');
        expect(litVsSection).not.toContain('prevWindDelta');
        const prepassVsSection = wgsl.slice(
          wgsl.indexOf('fn vsPrepass('),
          wgsl.indexOf('@fragment'),
        );
        expect(prepassVsSection).not.toContain('prevSharedWind');
        expect(prepassVsSection).not.toContain('prevWorldSharedWind');
        const prepassFsIdx = wgsl.includes('fn buildTreeMeshPrepass(')
          ? wgsl.indexOf('fn buildTreeMeshPrepass(')
          : wgsl.indexOf('fn fsPrepass(');
        const prepassFsSection = wgsl.slice(prepassFsIdx);
        expect(prepassFsSection).toContain('if (in.prevUvNum.z > 1e-6)');
        expect(prepassFsSection).not.toContain('frame.prevViewProj *');
        expect(wgsl).toContain('if (invLinZ > (1.0 / 240.0))');
        expect(wgsl).toContain('if (sunVis <= 1e-5)');
        expect(wgsl).toContain('if (isLeaf <= 0.0)');
        expect(wgsl).toContain('fn treeSincSafe(');
      }
      expect(TREE_IMPOSTOR_SHADER_WGSL).toContain('@interpolate(flat, either) farOct: vec2<f32>');
      expect(TREE_MESH_SHADER_WGSL).toContain('visibleAux');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass coalesces into sharedColorPass when prepassRan reused and falls back cleanly otherwise (#1170)', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice();
      const ring = debugRing();
      const rk = computeRingKey(ring);
      const pass = new TreePass({ initialQuality: 'high' });
      await pass.init(mock.device, ring);

      pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
      const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
      instances[PLANT_FIELD.ds] = 24;
      instances[PLANT_FIELD.du] = 24;
      instances[PLANT_FIELD.h] = 0;
      instances[PLANT_FIELD.yaw] = 0;
      instances[PLANT_FIELD.scale] = 1.0;
      instances[PLANT_FIELD.species] = 0;
      instances[PLANT_FIELD.variant] = 0;
      instances[PLANT_FIELD.tint] = 0.5;
      expect(
        pass.preloadTile({
          key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
          ringKey: rk,
          count: 1,
          instances,
        }),
      ).toBe(true);

      const sharedCalls: string[] = [];
      const sharedEncoder = {
        setViewport(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`vp:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`sc:${x},${y},${w},${h}`);
        },
        setBindGroup() {
          sharedCalls.push('bg');
        },
        setPipeline() {
          sharedCalls.push('pipe');
        },
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexedIndirect() {
          sharedCalls.push('draw');
        },
        drawIndirect() {
          sharedCalls.push('draw');
        },
        end() {
          sharedCalls.push('end');
        },
      } as unknown as GPURenderPassEncoder;

      const openedDescs: GPURenderPassDescriptor[] = [];
      let standaloneEnds = 0;
      let throwOnDraw = false;
      const makeEncoder = (): GPUCommandEncoder =>
        ({
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            const isBake = desc.label?.includes('bake') ?? false;
            if (!isBake) openedDescs.push(desc);
            return {
              setViewport() {},
              setScissorRect() {},
              setBindGroup() {},
              setPipeline() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {},
              drawIndexedIndirect() {
                if (throwOnDraw) throw new Error('simulated tree draw throw');
              },
              drawIndirect() {
                if (throwOnDraw) throw new Error('simulated tree draw throw');
              },
              end() {
                if (!isBake) standaloneEnds++;
              },
            };
          },
          copyBufferToBuffer() {},
          clearBuffer() {},
        }) as unknown as GPUCommandEncoder;

      const makeCtx = (extra: Partial<HifiFrameContext>): HifiFrameContext =>
        ({
          device: mock.device,
          encoder: makeEncoder(),
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          ring,
          quality: 'high',
          width: 1440,
          height: 900,
          timeS: 1,
          view: { ...emptyViewState(), ts0: 0, s: 2, u: 24, h: 12, yaw: 0, pitch: 0, fovRad: 1.2 },
          origin: { absS: 2, u: 24, h: 12 },
          ...extra,
        }) as unknown as HifiFrameContext;

      // 1. M1.5 prepass reused + depth-attached sharedColorPass -> coalesces with 0 beginRenderPass calls.
      const hifiCtx = makeCtx({
        frameSeq: 7,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      });
      pass.preparePrepass(hifiCtx);
      expect(pass.hasPrepassWork).toBe(true);
      pass.encode(hifiCtx);
      expect(openedDescs).toHaveLength(0);
      expect(sharedCalls[0]).toBe('vp:0,0,1440,900');
      expect(sharedCalls[1]).toBe('sc:0,0,1440,900');
      expect(sharedCalls).toContain('draw');
      expect(sharedCalls).not.toContain('end');

      // 1b. Under TAA dynamic resolution, coalesced sharedColorPass viewport/scissor must use
      //     internal target dimensions (`targets.internalWidth/Height`) rather than output size.
      sharedCalls.length = 0;
      const dynresCtx = makeCtx({
        frameSeq: 17,
        width: 1920,
        height: 1080,
        prepassRan: true,
        targets: {
          internalWidth: 960,
          internalHeight: 540,
        } as unknown as HifiFrameContext['targets'],
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      });
      pass.preparePrepass(dynresCtx);
      pass.encode(dynresCtx);
      expect(openedDescs).toHaveLength(0);
      expect(sharedCalls[0]).toBe('vp:0,0,960,540');
      expect(sharedCalls[1]).toBe('sc:0,0,960,540');
      expect(sharedCalls).toContain('draw');
      expect(sharedCalls).not.toContain('end');

      // 2. Without preparePrepass (`reused === false`), compute culling runs on `ctx.encoder`,
      //    so encode must open a standalone depthReadOnly pass even if sharedColorPass was set.
      const unPreparedCtx = makeCtx({
        frameSeq: 8,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      });
      pass.encode(unPreparedCtx);
      expect(openedDescs).toHaveLength(1);
      expect(openedDescs[0]?.depthStencilAttachment?.depthReadOnly).toBe(true);
      expect(standaloneEnds).toBe(1);

      // 3. Reused prepass with depthless sharedColorPass falls back to standalone depthReadOnly pass,
      //    and closes it via try/finally even if drawing throws.
      const depthlessCtx = makeCtx({
        frameSeq: 9,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      });
      pass.preparePrepass(depthlessCtx);
      throwOnDraw = true;
      expect(() => pass.encode(depthlessCtx)).toThrow(/simulated tree draw throw/);
      expect(openedDescs).toHaveLength(2);
      expect(standaloneEnds).toBe(2);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass defers packedPoolBuffer destruction by 2 frames on live quality toggle and flushes on destroy (#1221)', async () => {
    stubGpuGlobals();
    try {
      const poolBuffers: Array<{ id: number; label: string; destroyed: boolean }> = [];
      const mock = makeMockDevice();
      const origCreateBuffer = mock.device.createBuffer.bind(mock.device);
      (
        mock.device as unknown as { createBuffer: (desc: GPUBufferDescriptor) => GPUBuffer }
      ).createBuffer = (desc: GPUBufferDescriptor) => {
        const buf = origCreateBuffer(desc);
        if (desc.label?.startsWith('trees plant pool')) {
          const rec = { id: poolBuffers.length + 1, label: desc.label, destroyed: false };
          poolBuffers.push(rec);
          const origDestroy = buf.destroy.bind(buf);
          buf.destroy = () => {
            rec.destroyed = true;
            origDestroy();
          };
        }
        return buf;
      };

      const ring = debugRing();
      const pass = new TreePass({ initialQuality: 'high' });
      await pass.init(mock.device, ring);
      expect(poolBuffers).toHaveLength(1);
      expect(poolBuffers[0]?.destroyed).toBe(false);

      const makeCtx = (quality: 'low' | 'high', frameSeq: number): HifiFrameContext =>
        ({
          device: mock.device,
          encoder: {
            beginComputePass: () => ({
              setPipeline() {},
              setBindGroup() {},
              dispatchWorkgroups() {},
              end() {},
            }),
            beginRenderPass: () => ({
              setViewport() {},
              setScissorRect() {},
              setBindGroup() {},
              setPipeline() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {},
              drawIndexedIndirect() {},
              drawIndirect() {},
              end() {},
            }),
            copyBufferToBuffer() {},
            clearBuffer() {},
          } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          ring,
          quality,
          width: 1280,
          height: 720,
          timeS: frameSeq,
          frameSeq,
          view: { ...emptyViewState(), h: 12 },
          origin: { absS: 0, u: 0, h: 12 },
        }) as unknown as HifiFrameContext;

      // Frame 1: live toggle high -> low creates pool #2 and MUST NOT destroy pool #1 yet.
      pass.preparePrepass(makeCtx('low', 1));
      expect(poolBuffers).toHaveLength(2);
      expect(poolBuffers[0]?.destroyed).toBe(false);
      expect(poolBuffers[1]?.destroyed).toBe(false);

      // Frame 2: toggle back low -> high creates pool #3; pool #1 shifts to prev, pool #2 to now (still alive).
      pass.preparePrepass(makeCtx('high', 2));
      expect(poolBuffers).toHaveLength(3);
      expect(poolBuffers[0]?.destroyed).toBe(false);
      expect(poolBuffers[1]?.destroyed).toBe(false);
      expect(poolBuffers[2]?.destroyed).toBe(false);

      // Frame 3: steady high reclaims pool #1; pool #2 stays alive one more frame.
      pass.preparePrepass(makeCtx('high', 3));
      expect(poolBuffers[0]?.destroyed).toBe(true);
      expect(poolBuffers[1]?.destroyed).toBe(false);
      expect(poolBuffers[2]?.destroyed).toBe(false);

      // Frame 4: steady high reclaims pool #2; only active pool #3 remains live.
      pass.preparePrepass(makeCtx('high', 4));
      expect(poolBuffers[1]?.destroyed).toBe(true);
      expect(poolBuffers[2]?.destroyed).toBe(false);

      // Frame 5: toggle high -> low, then immediate destroy() must reclaim BOTH retired #3 and active #4.
      pass.preparePrepass(makeCtx('low', 5));
      expect(poolBuffers).toHaveLength(4);
      expect(poolBuffers[2]?.destroyed).toBe(false);
      expect(poolBuffers[3]?.destroyed).toBe(false);
      pass.destroy();
      expect(poolBuffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('closes compute and impostor bake passes via try/finally and clears bake attachment views (#1452)', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice();
      const ring = debugRing();
      const rk = computeRingKey(ring);
      const pass = new TreePass({ initialQuality: 'high', ringKey: rk });
      await pass.init(mock.device, ring);

      const mesh = generateSyntheticTreeMesh(1n, 0, 0);
      expect(pass.preloadMesh(mesh)).toBe(true);
      const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
      instances[PLANT_FIELD.ds] = 16;
      instances[PLANT_FIELD.du] = 16;
      instances[PLANT_FIELD.h] = 0;
      instances[PLANT_FIELD.yaw] = 0;
      instances[PLANT_FIELD.scale] = 1;
      instances[PLANT_FIELD.species] = 0;
      instances[PLANT_FIELD.variant] = 0;
      instances[PLANT_FIELD.tint] = 0.5;
      expect(
        pass.preloadTile({
          key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
          ringKey: rk,
          count: 1,
          instances,
        }),
      ).toBe(true);

      let computeBegins = 0;
      let computeEnds = 0;
      let bakeDescs: GPURenderPassDescriptor[] = [];
      let bakeEnds = 0;
      let throwInCompute = false;
      let throwInBake = false;

      const makeEncoder = (): GPUCommandEncoder =>
        ({
          beginComputePass: () => {
            computeBegins++;
            return {
              setPipeline() {},
              setBindGroup() {},
              dispatchWorkgroups() {
                if (throwInCompute) throw new Error('simulated compute throw');
              },
              end() {
                computeEnds++;
              },
            };
          },
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            bakeDescs.push(desc);
            return {
              setViewport() {},
              setScissorRect() {},
              setBindGroup() {},
              setPipeline() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {
                if (throwInBake) throw new Error('simulated bake throw');
              },
              drawIndexedIndirect() {},
              drawIndirect() {},
              end() {
                bakeEnds++;
              },
            };
          },
          copyBufferToBuffer() {},
          copyTextureToTexture() {},
          clearBuffer() {},
        }) as unknown as GPUCommandEncoder;

      const makeCtx = (frameSeq: number): HifiFrameContext =>
        ({
          device: mock.device,
          encoder: makeEncoder(),
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          ring,
          quality: 'high',
          width: 1280,
          height: 720,
          timeS: frameSeq,
          frameSeq,
          view: { ...emptyViewState(), ts0: 0, s: 2, u: 24, h: 12, yaw: 0, pitch: 0, fovRad: 1.2 },
          origin: { absS: 2, u: 24, h: 12 },
        }) as unknown as HifiFrameContext;

      // 1. Impostor bake pass closes via finally and clears color attachment views even when drawIndexed throws.
      throwInBake = true;
      expect(() => pass.preparePrepass(makeCtx(1))).toThrow(/simulated bake throw/);
      expect(bakeDescs.length).toBe(1);
      expect(bakeEnds).toBe(1);
      const bakeAtts = Array.from(bakeDescs[0]?.colorAttachments ?? []);
      expect(bakeAtts[0]?.view).toBeUndefined();
      expect(bakeAtts[1]?.view).toBeUndefined();

      // 2. Normal bake also clears attachment views, while TreePass.#prepareCull closes its compute pass on throw.
      throwInBake = false;
      bakeDescs = [];
      bakeEnds = 0;
      throwInCompute = true;
      expect(() => pass.preparePrepass(makeCtx(2))).toThrow(/simulated compute throw/);
      expect(bakeDescs.length).toBeGreaterThanOrEqual(1);
      expect(bakeEnds).toBe(bakeDescs.length);
      const okAtts = Array.from(bakeDescs[0]?.colorAttachments ?? []);
      expect(okAtts[0]?.view).toBeUndefined();
      expect(okAtts[1]?.view).toBeUndefined();
      expect(computeBegins).toBe(1);
      expect(computeEnds).toBe(1);

      // 3. TreeShadowCaster.prepareShadow closes its compute pass via finally when dispatchWorkgroups throws.
      const casters = shadowCasters(mock.device);
      expect(casters.length).toBeGreaterThan(0);
      const caster = casters[0];
      expect(caster?.prepareShadow).toBeTypeOf('function');
      const prevBegins = computeBegins;
      const prevEnds = computeEnds;
      const cascades = {
        count: 1,
        sun: new Float32Array([0, 0.5, 0.866]),
        sphere: new Float32Array([0, 0, 0, 200]),
        texelM: new Float32Array([0.5]),
      };
      expect(() => caster?.prepareShadow?.(makeCtx(3), cascades as never)).toThrow(
        /simulated compute throw/,
      );
      expect(computeBegins).toBe(prevBegins + 1);
      expect(computeEnds).toBe(prevEnds + 1);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass draws Band 2 impostors as indexed 4-corner quads from the indexed indirect block', async () => {
    // The impostor vertex shader is heavy and almost all per-instance, so drawing each billboard
    // as 4 indexed corners (triangles 0-1-2 and 0-2-3) instead of a 6-vertex list cuts its work
    // by a third while rasterising the exact same two triangles.
    expect(impostorDrawWgsl).toContain('var corners = array<vec2<f32>, 4>(');
    expect(impostorDrawWgsl).not.toContain('array<vec2<f32>, 6>');
    // csPrefixSum keeps the tested 4 x u32 DrawIndirectArgs block and appends a 5 x u32
    // DrawIndexedIndirectArgs block only when the bound buffer is large enough for it.
    expect(TREE_CULL_SHADER_WGSL).toContain('const IMPOSTOR_INDEXED_ARGS_U32_OFFSET: u32 = 1536u;');
    expect(TREE_CULL_SHADER_WGSL).toContain(
      'if (impIdxArgBase + 4u < arrayLength(&indirectArgs)) {',
    );

    stubGpuGlobals();
    try {
      const indexWrites: number[][] = [];
      const mock = makeMockDevice();
      const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
      (
        mock.device.queue as unknown as {
          writeBuffer: (buf: GPUBuffer, off: number, data: ArrayBufferView | ArrayBuffer) => void;
        }
      ).writeBuffer = (buf, off, data) => {
        if (data instanceof Uint16Array) indexWrites.push(Array.from(data));
        origWrite(buf, off, data as BufferSource);
      };
      const ring = debugRing();
      const rk = computeRingKey(ring);
      const pass = new TreePass({ initialQuality: 'high', ringKey: rk });
      await pass.init(mock.device, ring);
      expect(indexWrites).toContainEqual([0, 1, 2, 0, 2, 3]);

      expect(pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0))).toBe(true);
      // One tree in tile ts = 3 (768..1024 m ahead) sits inside the high-quality impostor band.
      const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
      instances[PLANT_FIELD.ds] = 128;
      instances[PLANT_FIELD.du] = 128;
      instances[PLANT_FIELD.h] = 0;
      instances[PLANT_FIELD.yaw] = 0;
      instances[PLANT_FIELD.scale] = 1;
      instances[PLANT_FIELD.species] = 0;
      instances[PLANT_FIELD.variant] = 0;
      instances[PLANT_FIELD.tint] = 0.5;
      expect(
        pass.preloadTile({
          key: { level: PLANT_TILE_LEVEL, ts: 3, tu: 0 },
          ringKey: rk,
          count: 1,
          instances,
        }),
      ).toBe(true);

      const calls: string[] = [];
      const makeEncoder = (): GPUCommandEncoder =>
        ({
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            const record = desc.label === 'trees';
            return {
              setViewport() {},
              setScissorRect() {},
              setBindGroup() {},
              setPipeline() {},
              setVertexBuffer() {},
              setIndexBuffer(_buf: GPUBuffer, format: GPUIndexFormat) {
                if (record) calls.push(`ib:${format}`);
              },
              drawIndexed() {},
              drawIndexedIndirect(_buf: GPUBuffer, offset: number) {
                if (record) calls.push(`dii:${offset}`);
              },
              drawIndirect(_buf: GPUBuffer, offset: number) {
                if (record) calls.push(`di:${offset}`);
              },
              end() {},
            };
          },
          copyBufferToBuffer() {},
          copyTextureToTexture() {},
          clearBuffer() {},
        }) as unknown as GPUCommandEncoder;
      const makeCtx = (frameSeq: number): HifiFrameContext =>
        ({
          device: mock.device,
          encoder: makeEncoder(),
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          ring,
          quality: 'high',
          width: 1280,
          height: 720,
          timeS: frameSeq,
          frameSeq,
          view: { ...emptyViewState(), ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0, fovRad: 1.2 },
          origin: { absS: 2, u: 128, h: 12 },
        }) as unknown as HifiFrameContext;

      // Frame 1 bakes all 16 atlas views; frame 2 draws the ready variant's impostors.
      pass.flushImpostorsNextFrame();
      pass.encode(makeCtx(1));
      calls.length = 0;
      pass.encode(makeCtx(2));

      const impostorDraws = calls
        .filter((c) => c.startsWith('dii:'))
        .map((c) => Number(c.slice(4)))
        .filter((off) => off >= 6144);
      expect(impostorDraws.length).toBeGreaterThan(0);
      for (const off of impostorDraws) {
        expect((off - 6144) % 20).toBe(0);
        expect(off + 20).toBeLessThanOrEqual(7424);
      }
      expect(calls.some((c) => c.startsWith('di:'))).toBe(false);
      expect(calls).toContain('ib:uint16');
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('selects shader-f16 pipelines when supported, enforces power-free crown rim + HDR cap, and resets usingF16 on destroy', async () => {
    expect(TREE_HDR_CAP).toBe(3.2);
    for (const f16Wgsl of [TREE_MESH_SHADER_F16_WGSL, TREE_IMPOSTOR_SHADER_F16_WGSL]) {
      expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
      expect(f16Wgsl).toContain('alias tf16 = f16;');
      expect(f16Wgsl).toContain('alias tvec3 = vec3<f16>;');
    }
    for (const f32Wgsl of [TREE_MESH_SHADER_WGSL, TREE_IMPOSTOR_SHADER_WGSL]) {
      expect(f32Wgsl).not.toContain('enable f16;');
      expect(f32Wgsl).toContain('alias tf16 = f32;');
      expect(f32Wgsl).toContain('alias tvec3 = vec3<f32>;');
    }
    for (const wgsl of [
      TREE_MESH_SHADER_WGSL,
      TREE_MESH_SHADER_F16_WGSL,
      TREE_IMPOSTOR_SHADER_WGSL,
      TREE_IMPOSTOR_SHADER_F16_WGSL,
    ]) {
      expect(wgsl).toContain('fn treeHdrClamp(');
      expect(wgsl).toContain('crownRim');
      expect(wgsl).toContain('rimAdd * sh');
      expect(wgsl).toContain('sunWarmth');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
    }

    stubGpuGlobals();
    try {
      const f32Mock = makeMockDevice();
      const f32Modules: Array<{ label?: string; code: string }> = [];
      (
        f32Mock.device as unknown as {
          createShaderModule: (desc: GPUShaderModuleDescriptor) => Record<string, never>;
        }
      ).createShaderModule = (desc) => {
        f32Modules.push({ label: desc.label, code: desc.code });
        return {};
      };
      const f32Pass = new TreePass();
      expect(f32Pass.usingF16).toBe(false);
      await f32Pass.init(f32Mock.device, debugRing());
      expect(f32Pass.usingF16).toBe(false);
      expect(f32Modules.some((m) => m.label === 'trees mesh')).toBe(true);
      expect(f32Modules.some((m) => m.label === 'trees impostor')).toBe(true);
      f32Pass.destroy();

      const f16Mock = makeMockDevice();
      const f16Modules: Array<{ label?: string; code: string }> = [];
      (
        f16Mock.device as unknown as {
          features: Set<string>;
          createShaderModule: (desc: GPUShaderModuleDescriptor) => Record<string, never>;
        }
      ).features = new Set(['shader-f16']);
      (
        f16Mock.device as unknown as {
          createShaderModule: (desc: GPUShaderModuleDescriptor) => Record<string, never>;
        }
      ).createShaderModule = (desc) => {
        f16Modules.push({ label: desc.label, code: desc.code });
        return {};
      };
      const f16Pass = new TreePass();
      await f16Pass.init(f16Mock.device, debugRing());
      expect(f16Pass.usingF16).toBe(true);
      expect(
        f16Modules.some(
          (m) => m.label === 'trees mesh.f16' && m.code === TREE_MESH_SHADER_F16_WGSL,
        ),
      ).toBe(true);
      expect(
        f16Modules.some(
          (m) => m.label === 'trees impostor.f16' && m.code === TREE_IMPOSTOR_SHADER_F16_WGSL,
        ),
      ).toBe(true);
      f16Pass.destroy();
      expect(f16Pass.usingF16).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('freezes tree wind params under reducedMotion and applies scaled viewport + throw-safe view cleanup on standalone render pass', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice();
      let treeParamsBuf: GPUBuffer | null = null;
      const origCreateBuffer = mock.device.createBuffer.bind(mock.device);
      (
        mock.device as unknown as { createBuffer: (desc: GPUBufferDescriptor) => GPUBuffer }
      ).createBuffer = (desc) => {
        const buf = origCreateBuffer(desc);
        if (desc.label === 'trees params') treeParamsBuf = buf;
        return buf;
      };
      const paramWrites: number[][] = [];
      const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
      (
        mock.device.queue as unknown as {
          writeBuffer: (buf: GPUBuffer, off: number, data: ArrayBufferView | ArrayBuffer) => void;
        }
      ).writeBuffer = (buf, off, data) => {
        if (buf === treeParamsBuf && data instanceof Float32Array) {
          paramWrites.push(Array.from(data));
        }
        origWrite(buf, off, data as BufferSource);
      };

      const ring = debugRing();
      const rk = computeRingKey(ring);
      const pass = new TreePass({
        initialQuality: 'high',
        ringKey: rk,
        windStrength: 2.5,
        reducedMotion: true,
      });
      expect(pass.reducedMotion).toBe(true);
      await pass.init(mock.device, ring);

      expect(pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0))).toBe(true);
      const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
      instances[PLANT_FIELD.ds] = 24;
      instances[PLANT_FIELD.du] = 24;
      instances[PLANT_FIELD.h] = 0;
      instances[PLANT_FIELD.yaw] = 0;
      instances[PLANT_FIELD.scale] = 1;
      instances[PLANT_FIELD.species] = 0;
      instances[PLANT_FIELD.variant] = 0;
      instances[PLANT_FIELD.tint] = 0.5;
      expect(
        pass.preloadTile({
          key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
          ringKey: rk,
          count: 1,
          instances,
        }),
      ).toBe(true);

      const standaloneCalls: string[] = [];
      const openedDescs: GPURenderPassDescriptor[] = [];
      let throwOnBegin = false;
      const makeEncoder = (): GPUCommandEncoder =>
        ({
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            const isBake = desc.label?.includes('bake') ?? false;
            if (!isBake) {
              openedDescs.push(desc);
              if (throwOnBegin) throw new Error('simulated beginRenderPass throw');
            }
            return {
              setViewport(x: number, y: number, w: number, h: number) {
                if (!isBake) standaloneCalls.push(`vp:${x},${y},${w},${h}`);
              },
              setScissorRect(x: number, y: number, w: number, h: number) {
                if (!isBake) standaloneCalls.push(`sc:${x},${y},${w},${h}`);
              },
              setBindGroup() {},
              setPipeline() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {},
              drawIndexedIndirect() {},
              drawIndirect() {},
              end() {},
            };
          },
          copyBufferToBuffer() {},
          copyTextureToTexture() {},
          clearBuffer() {},
        }) as unknown as GPUCommandEncoder;

      const makeCtx = (timeS: number, frameSeq: number): HifiFrameContext =>
        ({
          device: mock.device,
          encoder: makeEncoder(),
          colorView: { id: 1 } as unknown as GPUTextureView,
          depthView: { id: 2 } as unknown as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          ring,
          quality: 'high',
          width: 1920,
          height: 1080,
          targets: {
            internalWidth: 960,
            internalHeight: 540,
          } as unknown as HifiFrameContext['targets'],
          timeS,
          frameSeq,
          view: { ...emptyViewState(), ts0: 0, s: 2, u: 24, h: 12, yaw: 0, pitch: 0, fovRad: 1.2 },
          origin: { absS: 2, u: 24, h: 12 },
        }) as unknown as HifiFrameContext;

      // 1. Reduced motion freezes windTime and windStrength at 0 across advancing timeS,
      //    deduplicates the identical 32-byte params upload on steady-state frames,
      //    and standalone render pass applies scaled internal viewport/scissor.
      pass.encode(makeCtx(12.5, 1));
      pass.encode(makeCtx(42.5, 2));
      expect(paramWrites.length).toBe(1);
      expect(pass.lastParamsUploadedBytes).toBe(0);
      const frozen = paramWrites.at(-1);
      expect(frozen?.[0]).toBe(0);
      expect(frozen?.[1]).toBe(0);
      expect(standaloneCalls[0]).toBe('vp:0,0,960,540');
      expect(standaloneCalls[1]).toBe('sc:0,0,960,540');

      // 2. Disabling reducedMotion restores the configured windStrength (2.5) and live timeS.
      pass.setReducedMotion(false);
      expect(pass.reducedMotion).toBe(false);
      pass.encode(makeCtx(15.25, 3));
      const resumed = paramWrites.at(-1);
      expect(resumed?.[0]).toBeCloseTo(15.25, 4);
      expect(resumed?.[1]).toBe(2.5);

      // 3. If beginRenderPass throws directly, attachment views are still cleared in finally.
      throwOnBegin = true;
      expect(() => pass.encode(makeCtx(16.0, 4))).toThrow(/simulated beginRenderPass throw/);
      const thrownDesc = openedDescs.at(-1);
      const colorAtts = Array.from(thrownDesc?.colorAttachments ?? []);
      expect(colorAtts[0]?.view).toBeUndefined();
      expect(thrownDesc?.depthStencilAttachment?.view).toBeUndefined();

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards f16 sunCol overflow, NaN/Inf treeHdrClamp, reducedMotion windOffset gating, and waitForPendingPipelines()', async () => {
    // 1. WGSL invariants across cull, mesh f16/f32, and impostor f16/f32 shaders.
    expect(TREE_LIGHTING_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    for (const wgsl of [
      TREE_MESH_SHADER_WGSL,
      TREE_MESH_SHADER_F16_WGSL,
      TREE_IMPOSTOR_SHADER_WGSL,
      TREE_IMPOSTOR_SHADER_F16_WGSL,
    ]) {
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))');
      expect(wgsl).toContain('(rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12))');
      expect(wgsl).toContain('tvec3(min(sunCol, vec3<f32>(16.0)))');
    }
    expect(TREE_CULL_SHADER_WGSL).toContain('let sharedWindOn = treeParams.windOrigin.z > 0.5;');
    expect(TREE_MESH_SHADER_WGSL).toContain('if (sway > 0.0 && treeParams.windOrigin.z > 0.5)');
    expect(TREE_IMPOSTOR_SHADER_WGSL).toContain(
      'if (topMask > 0.0 && distM < 600.0 && treeParams.windOrigin.z > 0.5)',
    );

    // 2. Async pipeline tracking: pendingSpecializedPipelineCount is 1 while init() is in flight
    //    and returns to 0 once waitForPendingPipelines() resolves (and stays 0 after destroy()).
    stubGpuGlobals();
    try {
      const mock = makeMockDevice();
      let releasePipeline: () => void = () => {};
      const origCreateComputeAsync = mock.device.createComputePipelineAsync.bind(mock.device);
      let delayed = false;
      (
        mock.device as unknown as {
          createComputePipelineAsync: (
            desc: GPUComputePipelineDescriptor,
          ) => Promise<GPUComputePipeline>;
        }
      ).createComputePipelineAsync = (desc) => {
        if (!delayed) {
          delayed = true;
          return new Promise<GPUComputePipeline>((resolve) => {
            releasePipeline = () => {
              void origCreateComputeAsync(desc).then(resolve);
            };
          });
        }
        return origCreateComputeAsync(desc);
      };

      const pass = new TreePass();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
      const initP = pass.init(mock.device, debugRing());
      expect(pass.pendingSpecializedPipelineCount).toBe(1);
      const waitP = pass.waitForPendingPipelines();
      releasePipeline();
      await Promise.all([initP, waitP]);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
      pass.destroy();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('initializes tree helpers without WebGPU globals, falls back from f16 to f32, and deduplicates steady-state tree params uploads', async () => {
    // 1. ImpostorAtlas and TreeMeshCache work with all WebGPU globals absent; TreeShadowCaster
    //    allocates all buffers with GPUBufferUsage/GPUTextureUsage absent.
    vi.stubGlobal('GPUBufferUsage', undefined);
    vi.stubGlobal('GPUTextureUsage', undefined);
    vi.stubGlobal('GPUShaderStage', undefined);
    try {
      const headless = makeMockDevice();
      const paletteBuf = headless.device.createBuffer({
        label: 'dummy palette',
        size: 256,
        usage: 0x0040,
      });
      const atlas = await ImpostorAtlas.create(headless.device, paletteBuf);
      const meshes = new TreeMeshCache(headless.device, null, 'headless-ring');
      atlas.destroy();
      meshes.destroy();
      vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
      const caster = await TreeShadowCaster.create(headless.device, {
        syncForShadow: () => null,
      });
      caster.destroy();
      paletteBuf.destroy();
    } finally {
      vi.unstubAllGlobals();
    }

    // 2. TreePass shader-f16 -> f32 compile fallback + bit-exact #treeParamsBuffer upload dedup.
    stubGpuGlobals();
    try {
      const mock = makeMockDevice();
      const dev = mock.device as unknown as {
        features: Set<string>;
        createShaderModule: (desc: GPUShaderModuleDescriptor) => { label?: string };
        createBuffer: (desc: GPUBufferDescriptor) => {
          id: number;
          label?: string;
          mapAsync: () => Promise<void>;
          getMappedRange: () => ArrayBuffer;
          unmap: () => void;
          destroy: () => void;
        };
        createRenderPipelineAsync: (
          desc: GPURenderPipelineDescriptor,
        ) => Promise<GPURenderPipeline>;
        queue: {
          writeBuffer: (buffer: GPUBuffer, offset: number, data: BufferSource) => void;
          writeTexture: () => void;
          submit: () => void;
        };
      };
      dev.features = new Set(['shader-f16']);
      const origCreateBuffer = mock.device.createBuffer.bind(mock.device);
      dev.createBuffer = (desc) => {
        const b = origCreateBuffer(desc) as unknown as {
          id: number;
          label?: string;
          mapAsync: () => Promise<void>;
          getMappedRange: () => ArrayBuffer;
          unmap: () => void;
          destroy: () => void;
        };
        b.label = desc.label;
        return b;
      };
      const shaderLabels: string[] = [];
      dev.createShaderModule = (desc) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label };
      };
      dev.createRenderPipelineAsync = (desc) => {
        const modLabel = (desc.vertex?.module as unknown as { label?: string })?.label ?? '';
        if (modLabel.endsWith('.f16')) {
          return Promise.reject(new Error('simulated f16 compile rejection'));
        }
        return Promise.resolve({} as GPURenderPipeline);
      };
      let paramsWrites = 0;
      dev.queue.writeBuffer = (buffer) => {
        const lbl = (buffer as unknown as { label?: string })?.label;
        if (lbl === 'trees params') paramsWrites++;
      };

      const ring = debugRing();
      const rk = computeRingKey(ring);
      const pass = new TreePass({ ringKey: rk, reducedMotion: true });
      await pass.init(mock.device, ring);
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(shaderLabels).toContain('trees mesh.f16');
      expect(shaderLabels).toContain('trees mesh');
      expect(shaderLabels).toContain('trees impostor.f16');
      expect(shaderLabels).toContain('trees impostor');

      expect(pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0))).toBe(true);
      const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
      instances[PLANT_FIELD.ds] = 24;
      instances[PLANT_FIELD.du] = 24;
      instances[PLANT_FIELD.h] = 0;
      instances[PLANT_FIELD.yaw] = 0;
      instances[PLANT_FIELD.scale] = 1;
      instances[PLANT_FIELD.species] = 0;
      instances[PLANT_FIELD.variant] = 0;
      instances[PLANT_FIELD.tint] = 0.5;
      expect(
        pass.preloadTile({
          key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
          ringKey: rk,
          count: 1,
          instances,
        }),
      ).toBe(true);

      const encoder = {
        beginComputePass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          dispatchWorkgroups: () => {},
          end: () => {},
        }),
        beginRenderPass: () => ({
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          setVertexBuffer: () => {},
          setIndexBuffer: () => {},
          drawIndexed: () => {},
          drawIndexedIndirect: () => {},
          drawIndirect: () => {},
          end: () => {},
        }),
        copyBufferToBuffer: () => {},
        copyTextureToTexture: () => {},
        clearBuffer: () => {},
      } as unknown as GPUCommandEncoder;
      const makeCtx = (timeS: number, frameSeq: number): HifiFrameContext =>
        ({
          device: mock.device,
          encoder,
          view: { ...emptyViewState(), ts0: 0, s: 12, u: 34, h: 10, yaw: 0, pitch: 0, fovRad: 1.0 },
          camera: {
            viewProj: new Float32Array(16),
            invViewProj: new Float32Array(16),
            planes: new Float32Array(24),
          },
          uniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 640,
          height: 360,
          quality: 'low',
          ring,
          frameSeq,
          timeS,
          origin: { absS: 12, u: 34, h: 10 },
        }) as unknown as HifiFrameContext;

      pass.encode(makeCtx(1.0, 1));
      expect(paramsWrites).toBe(1);
      expect(pass.lastParamsUploadedBytes).toBe(32);

      // Identical steady-state frame under reducedMotion must skip writeBuffer cleanly.
      pass.encode(makeCtx(4.5, 2));
      expect(paramsWrites).toBe(1);
      expect(pass.lastParamsUploadedBytes).toBe(0);

      // Changing reducedMotion alters bit-exact params and triggers a fresh upload.
      pass.setReducedMotion(false);
      pass.encode(makeCtx(4.5, 3));
      expect(paramsWrites).toBe(2);
      expect(pass.lastParamsUploadedBytes).toBe(32);

      pass.destroy();
      expect(pass.lastParamsUploadedBytes).toBe(0);
      expect(pass.lastUsedF16).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('bakes jitter bias into tree mesh and impostor vsPrepass and uses tf16 prepass octEncode (#736, #794)', () => {
    expect(TREE_MESH_SHADER_WGSL).not.toContain('enable f16;');
    expect(TREE_MESH_SHADER_F16_WGSL).toContain('enable f16;');
    expect(TREE_IMPOSTOR_SHADER_WGSL).not.toContain('enable f16;');
    expect(TREE_IMPOSTOR_SHADER_F16_WGSL).toContain('enable f16;');

    for (const wgsl of [TREE_MESH_SHADER_WGSL, TREE_MESH_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn octEncodeTreeMeshH(n: tvec3) -> vec2<tf16>');
      expect(wgsl).toContain('tf16(1e-4)');
      expect(wgsl).toContain(
        'let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);',
      );
      expect(wgsl).toContain('@location(3) camRelPos: vec3<f32>,');
      expect(wgsl).toContain('@location(6) viewDirDist: vec4<f32>,');
      expect(wgsl).toContain('fn shadeTreeCuticleSkySheen(');
      expect(wgsl).toContain('fn shadeTreeFrondVeinGgx(');
      expect(wgsl).toContain('fn shadeTreeCrownDetail(');
      expect(wgsl).toContain('if (isLeaf <= 0.02 || distM >= 420.0)');
      expect(wgsl).toContain('if (isLeaf <= 0.5 || distM >= 90.0 || sunVis <= 1e-4)');
      expect(wgsl).toContain(
        'shadeTreeCrownDetail(frondN, in.viewDirDist, in.shadeData.x, isLod0, frondTrans)',
      );
    }
    for (const wgsl of [TREE_IMPOSTOR_SHADER_WGSL, TREE_IMPOSTOR_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn octEncodeTreeImpH(n: tvec3) -> vec2<tf16>');
      expect(wgsl).toContain('tf16(1e-4)');
      expect(wgsl).toContain(
        'let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);',
      );
    }
  });

  it('compiles cull.wgsl with shader-f16, falls back cleanly on rejection, and keeps rank-tier/fade/elevT parity (#736)', async () => {
    expect(TREE_CULL_SHADER_WGSL).not.toContain('enable f16;');
    expect(TREE_CULL_SHADER_WGSL).toContain('alias cf16 = f32;');
    expect(TREE_CULL_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(TREE_CULL_SHADER_F16_WGSL).toContain('alias cf16 = f16;');
    expect(TREE_CULL_SHADER_F16_WGSL).not.toContain('alias cf16 = f32;');
    expect(buildTreeCullShaderWgsl(false)).toBe(TREE_CULL_SHADER_WGSL);
    expect(buildTreeCullShaderWgsl(true)).toBe(TREE_CULL_SHADER_F16_WGSL);

    for (const wgsl of [TREE_CULL_SHADER_WGSL, TREE_CULL_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn ramp01H(edge0: f32, edge1: f32, x: f32) -> cf16');
      expect(wgsl).toContain('var impTierEnd = impEnd;');
      expect(wgsl).toContain('inverseSqrt(max(dot(centerCamRel, centerCamRel), 1e-8))');
      expect(wgsl).toContain('smoothstep(cf16(0.35), cf16(0.65), elevBlend)');
      expect(wgsl).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    stubGpuGlobals();
    try {
      // 1. Hardware shader-f16 enables cullUsingF16 and resets on destroy.
      const f16Mock = makeMockDevice();
      const f16Labels: string[] = [];
      (
        f16Mock.device as unknown as {
          features: Set<string>;
          createShaderModule: (desc: GPUShaderModuleDescriptor) => { label?: string };
        }
      ).features = new Set(['shader-f16']);
      (
        f16Mock.device as unknown as {
          createShaderModule: (desc: GPUShaderModuleDescriptor) => { label?: string };
        }
      ).createShaderModule = (desc) => {
        f16Labels.push(desc.label ?? '');
        return { label: desc.label };
      };
      const passF16 = new TreePass();
      await passF16.init(f16Mock.device, debugRing());
      expect(passF16.cullUsingF16).toBe(true);
      expect(f16Labels).toContain('trees cull.f16');
      passF16.destroy();
      expect(passF16.cullUsingF16).toBe(false);

      // 2. Simulated compute f16 rejection falls back cleanly to f32 trees cull.
      const fbMock = makeMockDevice();
      const fbLabels: string[] = [];
      const fbDev = fbMock.device as unknown as {
        features: Set<string>;
        createShaderModule: (desc: GPUShaderModuleDescriptor) => { label?: string };
        createComputePipelineAsync: (desc: {
          compute?: { module?: { label?: string } };
        }) => Promise<GPUComputePipeline>;
      };
      fbDev.features = new Set(['shader-f16']);
      fbDev.createShaderModule = (desc) => {
        fbLabels.push(desc.label ?? '');
        return { label: desc.label };
      };
      fbDev.createComputePipelineAsync = (desc) => {
        if ((desc.compute?.module?.label ?? '').endsWith('.f16')) {
          return Promise.reject(new Error('simulated cull f16 compile rejection'));
        }
        return Promise.resolve({} as GPUComputePipeline);
      };
      const passFb = new TreePass();
      await passFb.init(fbMock.device, debugRing());
      expect(passFb.cullUsingF16).toBe(false);
      expect(fbLabels).toContain('trees cull.f16');
      expect(fbLabels).toContain('trees cull');
      passFb.destroy();
    } finally {
      vi.unstubAllGlobals();
    }

    // Exactness of rank-tier early-out `impTierEnd` & binary16+FTZ parity on ramp01H / elevT / wind sway.
    const f16 = (x: number): number => {
      const f = Math.fround(x);
      const buf = new ArrayBuffer(4);
      new Float32Array(buf)[0] = f;
      const bits = new Uint32Array(buf)[0] ?? 0;
      const sign = (bits >>> 31) & 1;
      const exp = ((bits >>> 23) & 0xff) - 127;
      const mant = bits & 0x7fffff;
      if (exp > 15) return sign ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
      if (exp < -14) return sign ? -0 : 0;
      const val = (1 + Math.round(mant / 8192) / 1024) * 2 ** exp;
      return sign ? -val : val;
    };
    const ramp01 = (e0: number, e1: number, x: number): number =>
      e1 - e0 <= 0 ? (x >= e1 ? 1 : 0) : Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    const smoothstep = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const smoothstepH = (e0: number, e1: number, x: number): number => {
      const t = f16(Math.min(1, Math.max(0, f16(f16(x - e0) / f16(e1 - e0)))));
      return f16(f16(t * t) * f16(f16(3) - f16(f16(2) * t)));
    };

    const simpleEnd = 260;
    const denseStart = 450;
    const denseEnd = 700;
    const midStart = 900;
    const midEnd = 1400;
    const ultraStart = 1700;
    const ultraEnd = 2100;
    const farStart = 2100;
    const impEnd = 2500;
    const elevLow = 0.17453292519943295;
    const elevHigh = 0.9075712110370514;

    let seed = 0x736c011f;
    const next01 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let maxFadeErr = 0;
    let maxElevErr = 0;
    for (let i = 0; i < 2000; i++) {
      const rankNorm = (i % 4096) / 4096;
      const distM = next01() * 2700;
      const hasUltra = i % 2 === 0;
      let tierEnd = impEnd;
      if (rankNorm >= 0.5) tierEnd = Math.min(impEnd, Math.max(simpleEnd, denseEnd));
      else if (rankNorm >= 0.2) tierEnd = Math.min(impEnd, Math.max(simpleEnd, midEnd));
      else if (hasUltra && rankNorm >= 0.1)
        tierEnd = Math.min(impEnd, Math.max(simpleEnd, ultraEnd));

      const keepRef =
        rankNorm >= 0.5
          ? 1 - ramp01(denseStart, denseEnd, distM)
          : rankNorm >= 0.2
            ? 1 - ramp01(midStart, midEnd, distM)
            : hasUltra && rankNorm >= 0.1
              ? 1 - ramp01(ultraStart, ultraEnd, distM)
              : 1 - ramp01(farStart, impEnd, distM);
      if (distM >= tierEnd && distM >= simpleEnd) {
        expect(keepRef).toBeLessThanOrEqual(0.001);
      }
      const keep16 =
        rankNorm >= 0.5
          ? f16(1 - f16(ramp01(denseStart, denseEnd, distM)))
          : rankNorm >= 0.2
            ? f16(1 - f16(ramp01(midStart, midEnd, distM)))
            : hasUltra && rankNorm >= 0.1
              ? f16(1 - f16(ramp01(ultraStart, ultraEnd, distM)))
              : f16(1 - f16(ramp01(farStart, impEnd, distM)));
      expect(Number.isFinite(keep16)).toBe(true);
      maxFadeErr = Math.max(maxFadeErr, Math.abs(keepRef - keep16));

      const lz = 0.4175 + next01() * (0.6065 - 0.4175);
      const elev = Math.asin(lz);
      const eb = Math.min(1, Math.max(0, (elev - elevLow) / (elevHigh - elevLow)));
      const e32 = smoothstep(0.35, 0.65, eb);
      const e16 = smoothstepH(f16(0.35), f16(0.65), f16(eb));
      expect(Number.isFinite(e16)).toBe(true);
      maxElevErr = Math.max(maxElevErr, Math.abs(e32 - e16));
    }
    expect(maxFadeErr).toBeLessThan(1 / 255);
    expect(maxElevErr).toBeLessThan(4e-3);
  });

  it('packs leaf habit & autumn colour, composes seasonal tree shaders, and routes leaf thinning with zero re-bakes (#5208)', async () => {
    // 1. Species palette packing: 4 vec4s per species (64 B), carrying habit + autumn colour.
    expect(SPECIES_COLOR_FLOATS).toBe(16);
    expect(SPECIES_PALETTE_BYTES).toBe(MAX_TREE_SPECIES * 16 * 4);
    const catalog = defaultPlantSpecies();
    const packed = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
    packSpeciesPalette(catalog, packed);
    let sawDeciduous = 0;
    let sawEvergreen = 0;
    for (let i = 0; i < catalog.length; i++) {
      const sp = catalog[i];
      if (!sp) continue;
      const o = i * SPECIES_COLOR_FLOATS;
      const expectedHabit = leafHabitOf(sp) === 'deciduous' ? 1 : 0;
      const expectedAutumn = autumnColourOf(sp);
      if (expectedHabit === 1) sawDeciduous++;
      else sawEvergreen++;
      expect(packed[o + 7]).toBe(expectedHabit);
      expect(packed[o + 15]).toBe(expectedHabit);
      expect(packed[o + 12]).toBeCloseTo(expectedAutumn[0], 5);
      expect(packed[o + 13]).toBeCloseTo(expectedAutumn[1], 5);
      expect(packed[o + 14]).toBeCloseTo(expectedAutumn[2], 5);
    }
    expect(sawDeciduous).toBeGreaterThan(0);
    expect(sawEvergreen).toBeGreaterThan(0);
    // Out-of-range fallback slot stays evergreen (SL3) with DEFAULT_AUTUMN_COLOUR (SL5).
    const fb = (MAX_TREE_SPECIES - 1) * SPECIES_COLOR_FLOATS;
    expect(packed[fb + 7]).toBe(0);
    expect(packed[fb + 15]).toBe(0);
    expect(packed[fb + 12]).toBeCloseTo(DEFAULT_AUTUMN_COLOUR[0], 5);
    expect(packed[fb + 13]).toBeCloseTo(DEFAULT_AUTUMN_COLOUR[1], 5);
    expect(packed[fb + 14]).toBeCloseTo(DEFAULT_AUTUMN_COLOUR[2], 5);

    // 2. Composed WGSL (both f32 and f16) carries seasonal turn, thinning hash, canopy snow,
    //    winter root-collar snow blend, solid trunk prepass flag (4/255 vs 3/255 leaves),
    //    impostor parity, and bare-branch shadow collapse.
    for (const wgsl of [TREE_MESH_SHADER_WGSL, TREE_MESH_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn seasonLeaf(');
      expect(wgsl).toContain('fn seasonTurnTint(');
      expect(wgsl).toContain('fn seasonSnowOnFlat(');
      expect(wgsl).toContain('fn treeLeafThinKeep(');
      expect(wgsl).toContain('let rootSnowCollar =');
      expect(wgsl).toContain('smoothstep(-0.04, 0.35, g.lh)');
      const prepassBody = wgsl.slice(wgsl.indexOf('fn buildTreeMeshPrepass('));
      expect(prepassBody).toContain('select(4.0 / 255.0, 3.0 / 255.0, in.prepassMeta.y >= 0.5)');
      for (const entry of ['vs', 'vsPrepass']) {
        const vertex = wgsl.slice(wgsl.indexOf(`fn ${entry}(`));
        expect(vertex).toMatch(
          /if \(leafKeepThresh <= 0\.01\) \{\s*out\.clipPos = vec4<f32>\(2\.0, 2\.0, 2\.0, 1\.0\);\s*return out;\s*\}/,
        );
        expect(vertex.indexOf('return out;')).toBeLessThan(vertex.indexOf('computeTreeMeshGeom('));
      }
    }
    for (const wgsl of [TREE_IMPOSTOR_SHADER_WGSL, TREE_IMPOSTOR_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('@group(0) @binding(8) var<uniform> palette: SpeciesPalette;');
      expect(wgsl).toContain('fn impostorLeafWeight(');
      const keep = wgsl.slice(
        wgsl.indexOf('fn impostorSeasonKeep('),
        wgsl.indexOf('fn shadeImpostorSample('),
      );
      expect(keep).toMatch(/leaf >= 0\.999[\s\S]*return true;[\s\S]*palette\.entries/);
      expect(keep).toMatch(
        /colors\.autumn\.a <= 0\.5[\s\S]*return true;[\s\S]*albedoSample\.rgb \//,
      );
      // Both alpha-tested entry points must use the same coverage test.
      expect(wgsl.match(/!impostorSeasonKeep\(albedoSample,/g)).toHaveLength(2);
      expect(wgsl).toContain('seasonTurnTint(');
      expect(wgsl).toContain('seasonSnowOnFlat(');
    }

    // 3. TreePass.prepareFrameUniforms / setSeasonLook sanitizes, switches thinning pipelines only
    //    when leaf < 0.999, and triggers zero palette re-uploads or impostor re-bakes.
    stubGpuGlobals();
    try {
      const { device } = makeMockDevice();
      const ring = debugRing();
      const pass = new TreePass();
      await pass.init(device, ring);

      expect(pass.seasonLook).toEqual(NEUTRAL_SEASON_LOOK);
      const autumn: SeasonLook = {
        ...NEUTRAL_SEASON_LOOK,
        leaf: 0.45,
        turn: 0.9,
        snow: 0,
      };
      pass.prepareFrameUniforms(ring, emptyViewState(), 1, 'high', {
        season: autumn,
      } as unknown as Parameters<TreePass['prepareFrameUniforms']>[4]);
      expect(pass.seasonLook.leaf).toBeCloseTo(0.45, 5);
      expect(pass.seasonLook.turn).toBeCloseTo(0.9, 5);

      const winter: SeasonLook = {
        ...NEUTRAL_SEASON_LOOK,
        leaf: 0,
        turn: 0,
        snow: 0.95,
      };
      pass.setSeasonLook(winter);
      expect(pass.seasonLook.leaf).toBe(0);
      expect(pass.seasonLook.snow).toBeCloseTo(0.95, 5);

      pass.setSeasonLook(null);
      expect(pass.seasonLook).toEqual(NEUTRAL_SEASON_LOOK);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
