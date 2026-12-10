// Node tests for the fused quarter-res bloom seed across the compute resolve (order 800) and
// the post pass (order 850), Refs #4722.
import type { FrameContext, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bloomSeedChannel, publishBloomSeed, takeBloomSeed } from '../frame/bloom-seed.ts';
import { createPostPass } from '../post/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import {
  buildResolveSeedWgsl,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_SEED_F16_WGSL,
  RESOLVE_SEED_WGSL,
  ResolvePass,
} from './pass.ts';

function stubGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    UNIFORM: 64,
    COPY_DST: 8,
    COPY_SRC: 4,
    STORAGE: 128,
    INDIRECT: 256,
  });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, STORAGE_BINDING: 8 });
}

interface MockLog {
  textures: Array<{ label: string; width: number; height: number; destroyed: boolean }>;
  writes: Array<{ label: string; data: number[] }>;
  groups: Array<{ label: string; resources: unknown[] }>;
  modules: Array<{ label: string; code: string }>;
}

function makeDevice(log: MockLog): GPUDevice {
  return {
    features: new Set<string>(),
    createBindGroupLayout: () => ({}),
    createShaderModule: (d: GPUShaderModuleDescriptor) => {
      log.modules.push({ label: d.label ?? '', code: d.code });
      return { label: d.label };
    },
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) =>
      Promise.resolve({ label: d.label ?? 'render' }),
    createRenderPipeline: (d: GPURenderPipelineDescriptor) => ({ label: d.label ?? 'render' }),
    createComputePipelineAsync: (d: GPUComputePipelineDescriptor) =>
      Promise.resolve({ label: d.label ?? 'compute' }),
    createComputePipeline: (d: GPUComputePipelineDescriptor) => ({ label: d.label ?? 'compute' }),
    createSampler: () => ({}),
    createBuffer: (d: GPUBufferDescriptor) => ({ label: d.label ?? '', destroy: () => {} }),
    createTexture: (d: GPUTextureDescriptor) => {
      const size = d.size as { width: number; height: number };
      const rec = {
        label: d.label ?? '',
        width: size.width,
        height: size.height,
        destroyed: false,
      };
      log.textures.push(rec);
      return {
        label: rec.label,
        width: size.width,
        height: size.height,
        usage: 0x0c,
        createView: () => ({ label: `${rec.label} view` }),
        destroy: () => {
          rec.destroyed = true;
        },
      };
    },
    createBindGroup: (d: GPUBindGroupDescriptor) => {
      log.groups.push({
        label: d.label ?? '',
        resources: Array.from(d.entries, (e) => e.resource),
      });
      return { label: d.label };
    },
    queue: {
      writeTexture: () => {},
      writeBuffer: (
        buf: { label?: string },
        _off: number,
        src: ArrayBufferLike | ArrayBufferView,
        byteOff = 0,
        size?: number,
      ) => {
        if (src instanceof ArrayBuffer) {
          log.writes.push({
            label: buf.label ?? '',
            data: Array.from(
              new Float32Array(src.slice(byteOff, size !== undefined ? byteOff + size : undefined)),
            ),
          });
        }
      },
    },
  } as unknown as GPUDevice;
}

function newLog(): MockLog {
  return { textures: [], writes: [], groups: [], modules: [] };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('csResolveSeed WGSL (Refs #4722)', () => {
  it('keeps the default compute resolve barrier-free and puts the seed in its own module', () => {
    const plain = RESOLVE_COMPUTE_WGSL.replace(/\/\/.*$/gm, '');
    expect(plain).not.toContain('csResolveSeed');
    expect(plain).not.toContain('var<workgroup>');
    expect(plain).toContain('fn resolveAt(outCoord: vec2<i32>) -> vec4<f32>');

    for (const src of [RESOLVE_SEED_WGSL, RESOLVE_SEED_F16_WGSL]) {
      const code = src.replace(/\/\/.*$/gm, '');
      expect(code).toContain('fn csResolveSeed(');
      expect(code).toContain('@workgroup_size(8, 8, 1)');
      expect(code).toContain(
        '@group(0) @binding(8) var bloomSeedOut: texture_storage_2d<rgba16float, write>;',
      );
      expect(code).toContain('@group(0) @binding(9) var<uniform> seedParams: BloomSeedParams;');
      expect(code).toContain('var<workgroup> seedTile: array<vec3<f32>, 64>;');
      const body = code.slice(code.indexOf('fn csResolveSeed('));
      // Two barriers, both at the top level of the entry point, and no early return before them.
      expect(body.match(/workgroupBarrier\(\)/g)).toHaveLength(2);
      expect(body).not.toMatch(/\breturn\b/);
      for (const line of body.split('\n')) {
        if (line.includes('workgroupBarrier()')) expect(line).toBe('  workgroupBarrier();');
      }
      // Rounds through binary16 like the rgba16float history, Karis on the four 2x2 means.
      expect(body).toContain('seedQuantize(resolved.rgb)');
      expect(code).toContain('pack2x16float');
      expect(body).toContain('if (k > 0.0)');
      expect(body).toContain('textureStore(historyOut, outCoord, resolved);');
    }
    expect(RESOLVE_SEED_F16_WGSL.startsWith('enable f16;')).toBe(true);
    const motion = buildResolveSeedWgsl(false, true);
    const motionBody = motion.slice(motion.indexOf('fn resolveAt('));
    expect(motionBody).toContain('if (true)');
    expect(motionBody).not.toContain('if (params.mode.y <= 0.5)');
  });
});

describe('ResolvePass fused bloom seed (Refs #4722)', () => {
  it('writes the 1/8-res seed with 8x8 workgroups once a post pass takes seeds, and falls back otherwise', async () => {
    stubGpuGlobals();
    const log = newLog();
    const device = makeDevice(log);
    const pass = new ResolvePass();
    await pass.init(device, {} as RingSpec);

    const calls: Array<{ x: number; y: number; pipeline: string }> = [];
    const encoder = () => {
      let cur = '';
      return {
        beginComputePass: () => ({
          setPipeline: (p: { label: string }) => {
            cur = p.label;
          },
          setBindGroup: () => {},
          dispatchWorkgroups: (x: number, y = 1) => calls.push({ x, y, pipeline: cur }),
          end: () => {},
        }),
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          setViewport: () => {},
          setScissorRect: () => {},
          draw: () => {},
          end: () => {},
        }),
      };
    };
    const histA = { usage: 8 | 4, createView: () => ({}) } as unknown as GPUTexture;
    const histB = { usage: 8 | 4, createView: () => ({}) } as unknown as GPUTexture;
    const viewA = {} as GPUTextureView;
    const viewB = {} as GPUTextureView;
    let flip = false;
    const run = (outW: number, outH: number) => {
      flip = !flip;
      pass.encode({
        device,
        encoder: encoder(),
        colorView: {},
        depthView: {},
        frameUniforms: {},
        quality: 'hero',
        width: outW,
        height: outH,
        targets: {
          historyWrite: flip ? viewA : viewB,
          historyWriteTexture: flip ? histA : histB,
          views: { history: flip ? viewB : viewA },
          internalWidth: outW,
          internalHeight: outH,
          outputWidth: outW,
          outputHeight: outH,
        },
      } as unknown as FrameContext);
      return flip ? viewA : viewB;
    };

    // No post pass on this device: no seed module, no seed target, the usual 16x4 dispatch.
    run(1920, 1080);
    run(1920, 1080);
    await pass.waitForPendingPipelines();
    run(1920, 1080);
    expect(calls.every((c) => c.pipeline !== 'resolve csResolveSeed')).toBe(true);
    expect(log.modules.some((m) => m.label.startsWith('resolve compute seed'))).toBe(false);
    expect(log.textures.some((t) => t.label === 'resolve bloom seed')).toBe(false);

    const ch = bloomSeedChannel(device);
    ch.consumers = 1;
    ch.fireflyStrength = 0.25;
    // First seeded frame only starts the seed pipeline; the post pass downsamples by itself.
    const before = calls.length;
    run(1920, 1080);
    expect(calls[before]?.pipeline).not.toBe('resolve csResolveSeed');
    expect(pass.pendingSpecializedPipelineCount).toBeGreaterThan(0);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    const written = run(1920, 1080);
    expect(calls.at(-1)).toEqual({ x: 240, y: 135, pipeline: 'resolve csResolveSeed' });
    expect(pass.seededFrames).toBe(1);
    const seedTex = log.textures.find((t) => t.label === 'resolve bloom seed');
    expect(seedTex).toMatchObject({ width: 240, height: 135, destroyed: false });
    expect(log.writes.at(-1)).toEqual({
      label: 'resolve bloom seed params',
      data: [0.25, 240, 135, 0],
    });
    const seedGroup = log.groups.find((g) => g.label === 'resolve compute seed');
    expect(seedGroup?.resources).toContain(pass.bloomSeedView);
    expect(takeBloomSeed(ch, written, 1920, 1080)).toBe(pass.bloomSeedView);

    // Odd Retina size: dispatch covers every pixel, seed is floor(size / 8).
    run(2429, 1518);
    expect(calls.at(-1)).toEqual({ x: 304, y: 190, pipeline: 'resolve csResolveSeed' });
    expect(log.textures.at(-1)).toMatchObject({
      label: 'resolve bloom seed',
      width: 303,
      height: 189,
    });
    expect(seedTex?.destroyed).toBe(true);

    // Under 512 px the post pass keeps its half-res chain: no seed.
    run(640, 360);
    expect(calls.at(-1)?.pipeline).not.toBe('resolve csResolveSeed');

    // A history reset frame resolves without a seed.
    run(2429, 1518);
    pass.resetHistory();
    run(2429, 1518);
    expect(calls.at(-1)?.pipeline).not.toBe('resolve csResolveSeed');

    // No consumer again: the resolve stops writing seeds.
    ch.consumers = 0;
    run(2429, 1518);
    expect(calls.at(-1)?.pipeline).not.toBe('resolve csResolveSeed');

    pass.destroy();
    expect(
      log.textures.filter((t) => t.label === 'resolve bloom seed').every((t) => t.destroyed),
    ).toBe(true);
  });
});

describe('PostPass takes the fused bloom seed (Refs #4722)', () => {
  it('binds the seed as its bloom and skips the downsample when the source matches, else downsamples', async () => {
    stubGpuGlobals();
    const log = newLog();
    const device = makeDevice(log);
    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    const ch = bloomSeedChannel(device);
    expect(ch.consumers).toBe(1);

    const encoder = () =>
      ({
        beginComputePass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          dispatchWorkgroups: () => {},
          dispatchWorkgroupsIndirect: () => {},
          end: () => {},
        }),
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      }) as unknown as GPUCommandEncoder;
    const sourceView = { label: 'history' } as unknown as GPUTextureView;
    const seedView = { label: 'seed' } as unknown as GPUTextureView;
    const opts = {
      encoder: encoder(),
      frameUniforms: {} as GPUBuffer,
      sourceView,
      sourceWidth: 1920,
      sourceHeight: 1080,
      outputView: {} as GPUTextureView,
      outputTexture: { width: 1920, height: 1080 } as GPUTexture,
      outputFormat: 'rgba8unorm' as GPUTextureFormat,
      quality: 'high' as const,
      frameIndex: 0,
    };

    publishBloomSeed(ch, sourceView, 1920, 1080, seedView);
    expect(pass.encodePost(opts)).toBe(true);
    expect(pass.bloomSeedFrames).toBe(1);
    expect(log.textures.some((t) => t.label.startsWith('post.bloom.'))).toBe(false);
    expect(log.groups.some((g) => g.resources.includes(seedView))).toBe(true);

    // The seed is gone after one frame: the next frame downsamples by itself.
    expect(pass.encodePost({ ...opts, frameIndex: 1 })).toBe(true);
    expect(pass.bloomSeedFrames).toBe(1);
    expect(log.textures.some((t) => t.label === 'post.bloom.down1')).toBe(true);

    // A seed for another source (e.g. a workbench view) is ignored.
    publishBloomSeed(ch, {} as GPUTextureView, 1920, 1080, seedView);
    expect(pass.encodePost({ ...opts, frameIndex: 2 })).toBe(true);
    expect(pass.bloomSeedFrames).toBe(1);

    pass.setBloomTuning(0.5);
    expect(ch.fireflyStrength).toBe(0.5);
    pass.destroy();
    expect(ch.consumers).toBe(0);
  });
});
