// Unit tests for zero-barrier subgroup bloom seeding in ResolvePass & PostPass (#4722).
import type { FrameContext, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerDeviceSubgroupInfo } from '../device/device.ts';
import { bloomSeedChannel, setResolveBloomSeedEnabled } from '../frame/bloom-seed.ts';
import type { HifiFrameTargets } from '../frame/hifi-hooks.ts';
import { PostPass } from '../post/pass.ts';
import { jitterPx } from './jitter.ts';
import {
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_SEED_F16_WGSL,
  RESOLVE_SEED_WGSL,
  ResolvePass,
} from './pass.ts';

afterEach(() => {
  setResolveBloomSeedEnabled(true);
  vi.unstubAllGlobals();
});

function makeMockDevice(opts: { subgroups?: boolean; minSubgroup?: number; f16?: boolean } = {}) {
  const features = new Set<string>();
  if (opts.f16) features.add('shader-f16');
  if (opts.subgroups) features.add('subgroups');

  const shaders: Array<{ label: string; code: string }> = [];
  const textures: Array<{ label: string; w: number; h: number }> = [];
  const buffers: Array<{ label: string; size: number }> = [];
  const writes: Array<{ bufLabel: string; data: number[] }> = [];
  const dispatches: Array<{ pipe: string; x: number; y: number }> = [];
  const bindGroupEntries: Array<{ label: string; entries: GPUBindGroupEntry[] }> = [];

  const device = {
    features,
    createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => ({ label: d.label ?? '' }),
    createPipelineLayout: (d: GPUPipelineLayoutDescriptor) => ({ label: d.label ?? '' }),
    createShaderModule: (d: GPUShaderModuleDescriptor) => {
      const m = { label: d.label ?? '', code: d.code };
      shaders.push(m);
      return m;
    },
    createRenderPipeline: (d: GPURenderPipelineDescriptor) => ({ label: d.label ?? '' }),
    createRenderPipelineAsync: async (d: GPURenderPipelineDescriptor) => ({ label: d.label ?? '' }),
    createComputePipeline: (d: GPUComputePipelineDescriptor) => ({
      label: d.label ?? d.compute.entryPoint ?? '',
      entryPoint: d.compute.entryPoint,
    }),
    createComputePipelineAsync: async (d: GPUComputePipelineDescriptor) => ({
      label: d.label ?? d.compute.entryPoint ?? '',
      entryPoint: d.compute.entryPoint,
    }),
    createSampler: (d?: GPUSamplerDescriptor) => ({ label: d?.label ?? '' }),
    createBuffer: (d: GPUBufferDescriptor) => {
      buffers.push({ label: d.label ?? '', size: d.size });
      return { label: d.label ?? '', size: d.size, destroy() {} };
    },
    createTexture: (d: GPUTextureDescriptor) => {
      const sz = d.size as { width: number; height: number };
      textures.push({ label: d.label ?? '', w: sz.width, h: sz.height });
      return {
        label: d.label ?? '',
        width: sz.width,
        height: sz.height,
        usage: d.usage,
        createView: (vd?: GPUTextureViewDescriptor) => ({ label: vd?.label ?? d.label ?? '' }),
        destroy() {},
      };
    },
    createBindGroup: (d: GPUBindGroupDescriptor) => {
      const entries = [...d.entries];
      bindGroupEntries.push({ label: d.label ?? '', entries });
      return { label: d.label ?? '', entries };
    },
    queue: {
      writeBuffer: (buf: { label?: string }, _off: number, data: ArrayBuffer | ArrayBufferView) => {
        const view = ArrayBuffer.isView(data)
          ? new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
          : new Float32Array(data);
        writes.push({ bufLabel: buf.label ?? '', data: [...view] });
      },
      writeTexture() {},
    },
  } as unknown as GPUDevice;

  if (opts.subgroups && opts.minSubgroup !== undefined) {
    registerDeviceSubgroupInfo(device, opts.minSubgroup, 32);
  }

  const makeEncoder = () =>
    ({
      beginComputePass: () => {
        let pipeLabel = '';
        return {
          setPipeline: (p: { label?: string }) => {
            pipeLabel = p?.label ?? '';
          },
          setBindGroup() {},
          dispatchWorkgroups: (x: number, y = 1) => {
            dispatches.push({ pipe: pipeLabel, x, y });
          },
          dispatchWorkgroupsIndirect: () => {
            dispatches.push({ pipe: `${pipeLabel}:indirect`, x: -1, y: -1 });
          },
          end() {},
        };
      },
      beginRenderPass: () => ({
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    }) as unknown as GPUCommandEncoder;

  return { device, shaders, textures, buffers, writes, dispatches, bindGroupEntries, makeEncoder };
}

describe('subgroup resolve bloom seed WGSL & pass integration (#4722)', () => {
  it('keeps default csResolve subgroup-free and gives csResolveSeed zero barriers and zero workgroup memory', () => {
    const stripComments = (src: string) => src.replace(/\/\/[^\n]*/g, '');
    for (const base of [RESOLVE_COMPUTE_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      const code = stripComments(base);
      expect(code).not.toContain('enable subgroups;');
      expect(code).not.toContain('subgroupShuffleXor');
      expect(code).not.toContain('workgroupBarrier');
      expect(code).not.toContain('var<workgroup>');
    }
    for (const seed of [RESOLVE_SEED_WGSL, RESOLVE_SEED_F16_WGSL]) {
      expect(seed.startsWith('enable subgroups;\n')).toBe(true);
      const body = stripComments(seed.slice(seed.indexOf('fn csResolveSeed(')));
      expect(seed).toContain('@compute @workgroup_size(64, 1, 1)');
      expect(seed).toContain(
        '@group(0) @binding(8) var bloomSeedOut: texture_storage_2d<rgba16float, write>;',
      );
      expect(seed).toContain('@group(0) @binding(9) var<uniform> seedParams: BloomSeedParams;');
      expect(body).not.toContain('workgroupBarrier');
      expect(body).not.toContain('var<workgroup>');
      expect(body).not.toContain('return;');
      expect(body.match(/subgroupShuffleXor\(/g)?.length).toBe(4);
      expect(body).toContain('let lane = sgId & 31u;');
      expect(body).toContain('let lx = sg * 8u + (lane & 7u);');
      expect(body).toContain('let ly = lane >> 3u;');
    }
    expect(RESOLVE_SEED_F16_WGSL.startsWith('enable subgroups;\nenable f16;\n')).toBe(true);
  });

  it('reconstructs clamped neighbours from paired lanes at every jitter phase', () => {
    // The two axes are independent. Include an odd last lane with a padded partner.
    for (const [output, input] of [
      [1920, 1440],
      [1080, 810],
      [2560, 2560],
      [515, 257],
      [607, 607],
    ] as const) {
      const clamp = (i: number) => Math.max(0, Math.min(i, input - 1));
      for (let frame = 0; frame < 16; frame++) {
        for (const jitter of jitterPx(frame, new Float32Array(2))) {
          const texel = (i: number) => clamp(Math.floor(((i + 0.5) * input) / output + jitter));
          let mismatches = 0;
          for (let i = 0; i < output; i++) {
            const direction = i % 2 === 0 ? 1 : -1;
            const centre = texel(i);
            const partner = texel(i ^ 1);
            const inward = partner === centre ? clamp(partner + direction) : partner;
            if (inward !== clamp(centre + direction)) mismatches++;
          }
          expect(mismatches).toBe(0);
        }
      }
    }
  });

  it('shares three converted cross taps per lane before masking partial tiles', () => {
    for (const src of [RESOLVE_SEED_WGSL, RESOLVE_SEED_F16_WGSL]) {
      const pair = src.slice(src.indexOf('fn pairedCross('), src.indexOf('fn csResolveSeed('));
      expect(pair.match(/textureLoad\(sceneColor/g)).toHaveLength(3);
      expect(pair.match(/toWorkFast\(/g)).toHaveLength(3);
      expect(pair).toContain('subgroupShuffleXor(texel.x, 1u)');
      expect(pair).toContain('subgroupShuffleXor(texel.y, 8u)');
      const body = src.slice(src.indexOf('fn csResolveSeed('));
      expect(body.indexOf('pairedCross(')).toBeGreaterThan(0);
      expect(body.indexOf('pairedCross(')).toBeLessThan(body.indexOf('if (outCoord.x'));
    }
  });

  it('dispatches csResolveSeed only on SIMD32 subgroups devices with a consumer and hands off to PostPass', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, STORAGE: 128, INDIRECT: 256 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, STORAGE_BINDING: 8 });

    const ring = {
      id: 'test-ring',
      star: { colorRGB: [1, 1, 1], angularRadiusRad: 0.004 },
    } as unknown as RingSpec;

    // 1. Device without subgroups never compiles or dispatches csResolveSeed.
    const plainMock = makeMockDevice({ subgroups: false, f16: true });
    const plainResolve = new ResolvePass({ taa: true });
    const plainPost = new PostPass();
    await plainResolve.init(plainMock.device, ring);
    await plainPost.init(plainMock.device, ring);
    expect(plainResolve.usingSubgroups).toBe(false);

    const makeCtx = (
      encoder: GPUCommandEncoder,
      outW: number,
      outH: number,
      histWrite: GPUTextureView,
    ): FrameContext => {
      const writeTex = {
        usage: 8 | 4,
        createView: () => histWrite,
      } as unknown as GPUTexture;
      const targets: HifiFrameTargets = {
        internalWidth: outW,
        internalHeight: outH,
        outputWidth: outW,
        outputHeight: outH,
        views: {
          history: { label: 'hist-read' } as unknown as GPUTextureView,
          motion: { label: 'motion' } as unknown as GPUTextureView,
        },
        historyWrite: histWrite,
        historyWriteTexture: writeTex,
      } as unknown as HifiFrameTargets;
      return {
        encoder,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        width: outW,
        height: outH,
        quality: 'high',
        targets,
      } as unknown as FrameContext;
    };

    const histView = { label: 'hist-write' } as unknown as GPUTextureView;
    plainResolve.encode(makeCtx(plainMock.makeEncoder(), 2880, 1800, histView));
    plainResolve.encode(makeCtx(plainMock.makeEncoder(), 2880, 1800, histView));
    await plainResolve.waitForPendingPipelines();
    plainResolve.encode(makeCtx(plainMock.makeEncoder(), 2880, 1800, histView));
    expect(plainResolve.seededFrames).toBe(0);
    expect(plainMock.shaders.some((s) => s.code.includes('csResolveSeed'))).toBe(false);
    plainResolve.destroy();
    plainPost.destroy();

    // 2. SIMD32 subgroups device compiles csResolveSeed lazily, dispatches ceil(w/8) x ceil(h/4),
    //    and PostPass consumes the 1/4-res seed with a single csDown pass (no csDownFused).
    const sgMock = makeMockDevice({ subgroups: true, minSubgroup: 32, f16: true });
    const resolve = new ResolvePass({ taa: true });
    const post = new PostPass();
    await resolve.init(sgMock.device, ring);
    await post.init(sgMock.device, ring);
    post.setBloomTuning(0.25, 1.0);
    expect(resolve.usingSubgroups).toBe(true);
    expect(bloomSeedChannel(sgMock.device).consumers).toBe(1);

    // Frame 1: reset frame -> skips seed.
    resolve.encode(makeCtx(sgMock.makeEncoder(), 2880, 1800, histView));
    expect(resolve.seededFrames).toBe(0);

    // Frame 2: starts async csResolveSeed compile; falls back to csResolve while compiling.
    resolve.encode(makeCtx(sgMock.makeEncoder(), 2880, 1800, histView));
    expect(resolve.seededFrames).toBe(0);
    await resolve.waitForPendingPipelines();

    // Frame 3 (2880x1800 Retina): dispatches csResolveSeed 180x450 writing 720x450 seed!
    sgMock.dispatches.length = 0;
    resolve.encode(makeCtx(sgMock.makeEncoder(), 2880, 1800, histView));
    expect(resolve.seededFrames).toBe(1);
    expect(sgMock.dispatches).toEqual([{ pipe: 'resolve csResolveSeed', x: 180, y: 450 }]);
    expect(
      sgMock.textures.some((t) => t.label === 'resolve.bloom.seed' && t.w === 720 && t.h === 450),
    ).toBe(true);
    const seedWrite = sgMock.writes.find((w) => w.bufLabel === 'resolve bloom seed params');
    expect(seedWrite?.data.slice(0, 4)).toEqual([0.25, 720, 450, 0]);

    // PostPass consumes the 1/4-res seed via a single 1/4 -> 1/8 `csDown` (45x29 for 360x225).
    sgMock.dispatches.length = 0;
    const outTex = { width: 2880, height: 1800 } as unknown as GPUTexture;
    post.encodePost({
      encoder: sgMock.makeEncoder(),
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      sourceView: histView,
      sourceWidth: 2880,
      sourceHeight: 1800,
      outputView: { label: 'swap' } as unknown as GPUTextureView,
      outputTexture: outTex,
      outputFormat: 'bgra8unorm',
      quality: 'high',
      frameIndex: 3,
      dtS: 1 / 60,
      artDials: [1, 1, 1, 1],
    });
    expect(post.bloomSeedFrames).toBe(1);
    expect(
      sgMock.dispatches.some((d) => d.pipe === 'post.bloom.down' && d.x === 45 && d.y === 29),
    ).toBe(true);
    expect(sgMock.dispatches.some((d) => d.pipe.includes('downFused'))).toBe(false);

    // Frame 4 (odd Retina 2429x1518): resizes seed to 607x379, dispatches 152x380.
    sgMock.dispatches.length = 0;
    resolve.encode(makeCtx(sgMock.makeEncoder(), 2429, 1518, histView));
    expect(resolve.seededFrames).toBe(2);
    expect(sgMock.dispatches).toEqual([{ pipe: 'resolve csResolveSeed', x: 152, y: 380 }]);
    expect(
      sgMock.textures.some((t) => t.label === 'resolve.bloom.seed' && t.w === 607 && t.h === 379),
    ).toBe(true);

    // Sub-512 output skips seeding cleanly.
    resolve.encode(makeCtx(sgMock.makeEncoder(), 320, 180, histView));
    expect(resolve.seededFrames).toBe(2);

    // Destroying PostPass drops consumer count to 0 so ResolvePass stops seeding.
    post.destroy();
    expect(bloomSeedChannel(sgMock.device).consumers).toBe(0);
    resolve.encode(makeCtx(sgMock.makeEncoder(), 2880, 1800, histView));
    expect(resolve.seededFrames).toBe(2);

    resolve.destroy();
  });
});
