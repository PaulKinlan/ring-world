import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerDeviceFeatureLevel } from '../device/device.ts';
import { skyPresetById } from '../sky/presets.ts';
import { octDecode, octEncode } from '../wgsl/octahedral.ts';
import { REFLECTION_AT_WGSL } from './pass.ts';
import {
  buildProbeUniformData,
  DEFAULT_ARCH_BRIGHTNESS,
  intersectRingArchCpu,
  octWrapUv,
  PROBE_MIPS,
  PROBE_SIZE,
  PROBE_WGSL,
  type ProbeLightState,
  probeLightChanged,
  ReflectionProbe,
  roughnessToProbeMip,
} from './probe.ts';

function sampleLight(overrides?: Partial<ProbeLightState>): ProbeLightState {
  return {
    ring: skyPresetById('tuned').spec,
    sunDir: [0.8, 0.2, Math.sqrt(1 - 0.64 - 0.04)],
    sunColor: [1.0, 0.882, 0.828],
    skyLight: 1.0,
    warmth: 0.35,
    archBrightness: DEFAULT_ARCH_BRIGHTNESS,
    ...overrides,
  };
}

describe('octahedral sky-and-arch reflection probe helpers', () => {
  it('defines a 256x256 5-mip pre-filtered probe with monotonic roughness-to-mip mapping', () => {
    expect(PROBE_SIZE).toBe(256);
    expect(PROBE_MIPS).toBe(5);
    expect(roughnessToProbeMip(0)).toBe(0);
    expect(roughnessToProbeMip(-0.5)).toBe(0);
    expect(roughnessToProbeMip(0.5)).toBeCloseTo(2, 6);
    expect(roughnessToProbeMip(1)).toBe(4);
    expect(roughnessToProbeMip(2)).toBe(4);
  });

  it('round-trips unit directions through octahedral UVs and wraps border taps onto the sphere cleanly', () => {
    const dirs: readonly (readonly [number, number, number])[] = [
      [0, 0, 1],
      [0, 0, -1],
      [1, 0, 0],
      [0, 1, 0],
      [-0.6, 0.5, Math.sqrt(1 - 0.36 - 0.25)],
      [0.4, -0.7, -Math.sqrt(1 - 0.16 - 0.49)],
    ];
    for (const [x, y, z] of dirs) {
      const [u, v] = octEncode(x, y, z);
      const [dx, dy, dz] = octDecode(u, v);
      expect(dx * x + dy * y + dz * z).toBeGreaterThan(0.99999);
    }

    // Crossing the u > 1 edge reflects back inside [0, 1] and flips v across 0.5.
    const [wu, wv] = octWrapUv(1.05, 0.2);
    expect(wu).toBeCloseTo(0.95, 6);
    expect(wv).toBeCloseTo(0.8, 6);
    const [iu, iv] = octWrapUv(0.35, 0.72);
    expect(iu).toBeCloseTo(0.35, 6);
    expect(iv).toBeCloseTo(0.72, 6);
  });

  it('marks the probe dirty only when ring, star direction, irradiance, warmth or arch brightness meaningfully changes', () => {
    const a = sampleLight();
    expect(probeLightChanged(null, a)).toBe(true);
    expect(probeLightChanged(a, sampleLight())).toBe(false);
    // Sub-threshold floating jitter must not trigger a rebuild.
    expect(probeLightChanged(a, sampleLight({ skyLight: 1.001, warmth: 0.351 }))).toBe(false);
    // Significant shifts invalidate the probe.
    expect(probeLightChanged(a, sampleLight({ skyLight: 1.08 }))).toBe(true);
    expect(probeLightChanged(a, sampleLight({ warmth: 0.45 }))).toBe(true);
    expect(probeLightChanged(a, sampleLight({ archBrightness: 1.4 }))).toBe(true);
    expect(probeLightChanged(a, sampleLight({ sunDir: [0, 0, 1] }))).toBe(true);
    expect(probeLightChanged(a, sampleLight({ ring: skyPresetById('great').spec }))).toBe(true);
  });

  it('intersects the opposite arch straight overhead without float cancellation from small to great rings', () => {
    for (const id of ['bishop', 'small', 'tuned', 'orbital', 'great'] as const) {
      const ring = skyPresetById(id).spec;
      const hitZenith = intersectRingArchCpu([0, 0, 1], 0, 2, ring);
      expect(hitZenith.kind, id).toBe('arch');
      expect(hitZenith.distOverR, id).toBeCloseTo(2.0, 5);
      // Elevation ~69.5° sideways clears both the arch ribbon and the small ring's 54° rim wall.
      const hitSpace = intersectRingArchCpu([0, 0.35, Math.sqrt(1 - 0.35 * 0.35)], 0, 2, ring);
      expect(hitSpace.kind, id).toBe('sky');
    }
    // Looking low sideways (18.2° elev) on a bishop ring hits its 200 km rim wall.
    const bishopWall = intersectRingArchCpu(
      [0, 0.95, Math.sqrt(1 - 0.95 * 0.95)],
      0,
      2,
      skyPresetById('bishop').spec,
    );
    expect(bishopWall.kind).toBe('wall');

    const out = new Float32Array(32);
    buildProbeUniformData(sampleLight(), 0, 2, out);
    expect(out[0]).toBeGreaterThan(0); // halfWidthOverR
    expect(out[28]).toBe(0); // analytic fallback by default
    expect(out.every((v) => Number.isFinite(v))).toBe(true);
    buildProbeUniformData(sampleLight(), 0, 2, out, 0, true);
    expect(out[28]).toBe(1); // Hillaire SkyViewLUT (#154) toggle
  });

  it('guards probe.wgsl and reflection-sample.wgsl against inverseSqrt(0), pow(0), atan2(0,0), zero-length normalize, and unclamped dstMip size (#1697)', () => {
    expect(REFLECTION_AT_WGSL).toContain('inverseSqrt(max(len2, 1e-12))');
    expect(REFLECTION_AT_WGSL).not.toContain('reflectDir * inverseSqrt(len2)');
    expect(PROBE_WGSL).toContain(
      'let sunCorona = select(0.0, mu128 * mu32 * mu16 * mu4, mu > 1e-6);',
    );
    expect(PROBE_WGSL).not.toContain('pow(');
    expect(PROBE_WGSL).toContain('if (upMix > 0.0) {');
    expect(PROBE_WGSL).toContain('if (upMix < 1.0) {');
    expect(PROBE_WGSL).toContain('atan2(hitX, select(1.0, -hitZRelAxis, hitValid))');
    expect(PROBE_WGSL).toContain('inwardRaw * inverseSqrt(max(hitLen2, 1e-12))');
    expect(PROBE_WGSL).toContain('let texDims = textureDimensions(dstMip);');
    expect(PROBE_WGSL).toContain('if (size == 0u || gid.x >= size || gid.y >= size)');
    expect(PROBE_WGSL).toContain('if (dstSize == 0u || gid.x >= dstSize || gid.y >= dstSize)');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['core', 'compatibility'] as const)('bakes only dirty probe mips on %s', (level) => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
      COPY_SRC: 1,
    });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });

    const destroyedTextures: boolean[] = [];
    const destroyedBuffers: boolean[] = [];
    let writeBufferCalls = 0;
    let dispatches = 0;

    const device = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createBindGroup: () => ({}),
      createTexture: () => {
        const idx = destroyedTextures.length;
        destroyedTextures.push(false);
        return {
          createView: () => ({}),
          destroy: () => {
            destroyedTextures[idx] = true;
          },
        };
      },
      createBuffer: () => {
        const idx = destroyedBuffers.length;
        destroyedBuffers.push(false);
        return {
          destroy: () => {
            destroyedBuffers[idx] = true;
          },
        };
      },
      queue: {
        writeTexture() {},
        writeBuffer() {
          writeBufferCalls++;
        },
      },
    } as unknown as GPUDevice;

    registerDeviceFeatureLevel(device, level);
    const probe = new ReflectionProbe(device);
    expect(probe.prepare(null as unknown as ProbeLightState, 0, 2)).toBe(false);
    expect(writeBufferCalls).toBe(0);
    expect(probe.pendingDispatch).toBe(false);

    const light = sampleLight();
    expect(probe.prepare(light, 0, 2)).toBe(true);
    expect(probe.pendingDispatch).toBe(true);
    expect(writeBufferCalls).toBe(PROBE_MIPS);

    const pass = {
      setPipeline() {},
      setBindGroup() {},
      dispatchWorkgroups() {
        dispatches++;
      },
    } as unknown as GPUComputePassEncoder;
    probe.encodeIntoPass(pass);
    expect(probe.rebuildCount).toBe(1);
    expect(probe.pendingDispatch).toBe(false);
    expect(dispatches).toBe(PROBE_MIPS);
    const copies: number[][] = [];
    const encoder = {
      copyTextureToTexture(
        src: GPUTexelCopyTextureInfo,
        dst: GPUTexelCopyTextureInfo,
        size: number[],
      ) {
        expect(src.texture).not.toBe(probe.texture);
        expect(dst.texture).toBe(probe.texture);
        copies.push([src.mipLevel ?? 0, dst.mipLevel ?? 0, ...size]);
      },
    } as unknown as GPUCommandEncoder;
    probe.finishBake(encoder);
    probe.finishBake(encoder);
    expect(copies).toEqual(
      level === 'compatibility'
        ? [
            [0, 1, 128, 128],
            [2, 3, 32, 32],
          ]
        : [],
    );

    // Steady lighting + same analytic fallback does not re-queue a bake.
    expect(probe.prepare(light, 0, 2)).toBe(false);
    expect(writeBufferCalls).toBe(PROBE_MIPS);

    // Enabling SkyView LUT and bumping revision triggers rebuilds.
    const skyView = {} as GPUTextureView;
    const skySampler = {} as GPUSampler;
    expect(probe.prepare(light, 0, 2, skyView, skySampler, 1)).toBe(true);
    probe.encodeIntoPass(pass);
    expect(probe.rebuildCount).toBe(2);
    expect(probe.prepare(light, 0, 2, skyView, skySampler, 1)).toBe(false);
    expect(probe.prepare(light, 0, 2, skyView, skySampler, 2)).toBe(true);
    probe.encodeIntoPass(pass);
    expect(probe.rebuildCount).toBe(3);

    // Destroy cleans up textures & buffers once and guards all post-destroy calls.
    probe.destroy();
    probe.destroy();
    expect(destroyedTextures.every(Boolean)).toBe(true);
    expect(destroyedBuffers.every(Boolean)).toBe(true);
    expect(probe.prepare(light, 0, 2, skyView, skySampler, 3)).toBe(false);
    expect(probe.pendingDispatch).toBe(false);
    const rebuildsBefore = probe.rebuildCount;
    probe.encodeIntoPass(pass);
    expect(probe.rebuildCount).toBe(rebuildsBefore);
  });
});
