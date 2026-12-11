// Pure-Node tests for progressive WebGPU `subgroups` capability guards, WGSL structure,
// and graceful fallback across all Pass 2 compute reductions (Refs #4798).
import { afterEach, describe, expect, it } from 'vitest';
import { CLOUD_REPROJECT_SUBGROUP_WGSL, CLOUD_REPROJECT_WGSL } from '../clouds/pass.ts';
import {
  GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_WGSL,
} from '../groundcover/pass.ts';
import {
  BLOOM_F16_SUBGROUP_WGSL,
  BLOOM_F16_WGSL,
  BLOOM_SUBGROUP_WGSL,
  BLOOM_WGSL,
  BloomPyramid,
} from '../post/bloom.ts';
import {
  EXPOSURE_REDUCE_SUBGROUP_WGSL,
  EXPOSURE_REDUCE_WGSL,
  ExposureStage,
} from '../post/exposure.ts';
import { SSR_CLASSIFY_SUBGROUP_WGSL, SSR_CLASSIFY_WGSL, SsrEngine } from '../reflections/ssr.ts';
import { registerDeviceSubgroupInfo } from './device.ts';
import {
  deviceHasSubgroups,
  deviceSupportsSubgroup32,
  isComputeSubgroupsEnabled,
  setComputeSubgroupsEnabled,
} from './subgroups.ts';

afterEach(() => {
  setComputeSubgroupsEnabled(true);
});

function makeMockDevice(opts: {
  features?: readonly string[];
  adapterSubgroupMin?: number;
  adapterSubgroupMax?: number;
  failOnSubgroups?: boolean;
}): { device: GPUDevice; shaderLabels: string[] } {
  const featureSet = new Set(opts.features ?? []);
  const shaderLabels: string[] = [];
  const device = {
    features: {
      has: (name: string) => featureSet.has(name),
    },
    ...(opts.adapterSubgroupMin !== undefined && opts.adapterSubgroupMax !== undefined
      ? {
          adapterInfo: {
            subgroupMinSize: opts.adapterSubgroupMin,
            subgroupMaxSize: opts.adapterSubgroupMax,
          },
        }
      : {}),
    createBuffer: () => ({ destroy: () => {} }),
    createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createBindGroup: () => ({}),
    createShaderModule: (desc: { label?: string; code?: string }) => {
      if (opts.failOnSubgroups && desc.code?.includes('enable subgroups;')) {
        throw new Error('simulated subgroup shader compilation failure');
      }
      shaderLabels.push(desc.label ?? '');
      return { label: desc.label ?? '' };
    },
    createComputePipeline: () => ({}),
    createRenderPipeline: () => ({}),
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
    },
  } as unknown as GPUDevice;
  return { device, shaderLabels };
}

describe('device/subgroups capability guards (#4798)', () => {
  it('checks feature presence, subgroupMinSize >= 32, and the global A/B toggle', () => {
    expect(isComputeSubgroupsEnabled()).toBe(true);
    expect(deviceHasSubgroups(null)).toBe(false);
    expect(deviceSupportsSubgroup32(null)).toBe(false);

    const noSg = makeMockDevice({ features: ['shader-f16'] }).device;
    expect(deviceHasSubgroups(noSg)).toBe(false);
    expect(deviceSupportsSubgroup32(noSg)).toBe(false);

    const sg16 = makeMockDevice({
      features: ['subgroups'],
      adapterSubgroupMin: 16,
      adapterSubgroupMax: 32,
    }).device;
    expect(deviceHasSubgroups(sg16)).toBe(true);
    expect(deviceSupportsSubgroup32(sg16)).toBe(false);

    const sg32 = makeMockDevice({ features: ['subgroups'] }).device;
    expect(deviceHasSubgroups(sg32)).toBe(true);
    expect(deviceSupportsSubgroup32(sg32)).toBe(false);
    registerDeviceSubgroupInfo(sg32, 32, 32);
    expect(deviceSupportsSubgroup32(sg32)).toBe(true);

    const sg64 = makeMockDevice({
      features: ['subgroups'],
      adapterSubgroupMin: 64,
      adapterSubgroupMax: 64,
    }).device;
    expect(deviceSupportsSubgroup32(sg64)).toBe(true);

    setComputeSubgroupsEnabled(false);
    expect(isComputeSubgroupsEnabled()).toBe(false);
    expect(deviceHasSubgroups(sg32)).toBe(false);
    expect(deviceSupportsSubgroup32(sg32)).toBe(false);
  });
});

describe('Pass 2 WebGPU subgroups WGSL structural invariants (#4798)', () => {
  it('SSR_CLASSIFY_SUBGROUP_WGSL replaces wgFlags + 2 barriers with 2-tile (64,1,1) subgroupOr', () => {
    expect(SSR_CLASSIFY_WGSL).not.toContain('enable subgroups;');
    expect(SSR_CLASSIFY_WGSL).toContain('var<workgroup> wgFlags');
    expect(SSR_CLASSIFY_WGSL).toContain('workgroupBarrier()');

    expect(SSR_CLASSIFY_SUBGROUP_WGSL.startsWith('enable subgroups;')).toBe(true);
    expect(SSR_CLASSIFY_SUBGROUP_WGSL).toContain('@workgroup_size(64, 1, 1)');
    expect(SSR_CLASSIFY_SUBGROUP_WGSL).toContain('subgroupOr(localBits)');
    expect(SSR_CLASSIFY_SUBGROUP_WGSL).toContain('subgroupShuffleXor(b, 16u)');
    expect(SSR_CLASSIFY_SUBGROUP_WGSL).not.toContain('var<workgroup>');
    expect(SSR_CLASSIFY_SUBGROUP_WGSL).not.toContain('workgroupBarrier()');
    expect(SSR_CLASSIFY_SUBGROUP_WGSL).not.toContain('atomicOr(&wgFlags');
  });

  it('CLOUD_REPROJECT_SUBGROUP_WGSL replaces wgTiles[16] + 2 barriers with u32 bitmask subgroupOr', () => {
    expect(CLOUD_REPROJECT_WGSL).not.toContain('enable subgroups;');
    expect(CLOUD_REPROJECT_WGSL).toContain('var<workgroup> wgTiles');
    expect(CLOUD_REPROJECT_WGSL).toContain('workgroupBarrier()');

    expect(CLOUD_REPROJECT_SUBGROUP_WGSL.startsWith('enable subgroups;')).toBe(true);
    expect(CLOUD_REPROJECT_SUBGROUP_WGSL).toContain('subgroupOr(myTileBits)');
    expect(CLOUD_REPROJECT_SUBGROUP_WGSL).toContain('@builtin(subgroup_invocation_id)');
    expect(CLOUD_REPROJECT_SUBGROUP_WGSL).toContain('@builtin(subgroup_size)');
    expect(CLOUD_REPROJECT_SUBGROUP_WGSL).not.toContain('var<workgroup>');
    expect(CLOUD_REPROJECT_SUBGROUP_WGSL).not.toContain('workgroupBarrier()');
    expect(CLOUD_REPROJECT_SUBGROUP_WGSL).not.toContain('atomicOr(&wgTiles');
  });

  it('GROUNDCOVER_SCATTER_SHADER[_F16]_SUBGROUP_WGSL eliminates wgClumpCount/Base & all 3 barriers', () => {
    expect(GROUNDCOVER_SCATTER_SHADER_WGSL).not.toContain('enable subgroups;');
    expect(GROUNDCOVER_SCATTER_SHADER_WGSL).toContain('var<workgroup> wgClumpCount');
    expect(GROUNDCOVER_SCATTER_SHADER_F16_WGSL).not.toContain('enable subgroups;');

    for (const [wgsl, expectF16] of [
      [GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL, false],
      [GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL, true],
    ] as const) {
      expect(wgsl.startsWith('enable subgroups;')).toBe(true);
      expect(wgsl.includes('enable f16;')).toBe(expectF16);
      expect(wgsl).toContain('subgroupAdd(hasVal)');
      expect(wgsl).toContain('subgroupExclusiveAdd(hasVal)');
      expect(wgsl).toContain('subgroupElect()');
      expect(wgsl).toContain('subgroupBroadcastFirst(sgBase)');
      expect(wgsl).not.toContain('var<workgroup>');
      expect(wgsl).not.toContain('workgroupBarrier()');
    }
  });

  it('EXPOSURE_REDUCE_SUBGROUP_WGSL replaces sharedBins[64] + serial loops with parallel subgroup prefix sum', () => {
    expect(EXPOSURE_REDUCE_WGSL).not.toContain('enable subgroups;');
    expect(EXPOSURE_REDUCE_WGSL).toContain('var<workgroup> sharedBins: array<u32, 64>;');

    expect(EXPOSURE_REDUCE_SUBGROUP_WGSL.startsWith('enable subgroups;')).toBe(true);
    expect(EXPOSURE_REDUCE_SUBGROUP_WGSL).toContain('subgroupExclusiveAdd(binCount)');
    expect(EXPOSURE_REDUCE_SUBGROUP_WGSL).toContain('subgroupAdd(binCount)');
    expect(EXPOSURE_REDUCE_SUBGROUP_WGSL).toContain('subgroupBroadcastFirst(li)');
    expect(EXPOSURE_REDUCE_SUBGROUP_WGSL).not.toContain('sharedBins');
    expect(EXPOSURE_REDUCE_SUBGROUP_WGSL).not.toContain('for (var i = 0u; i < HISTOGRAM_BINS;');
  });

  it('BLOOM[_F16]_SUBGROUP_WGSL eliminates 1.5 KiB quadTile + barrier in csDownFused', () => {
    expect(BLOOM_WGSL).not.toContain('enable subgroups;');
    expect(BLOOM_WGSL).toContain('var<workgroup> quadTile');
    expect(BLOOM_F16_WGSL).not.toContain('enable subgroups;');

    for (const [wgsl, expectF16] of [
      [BLOOM_SUBGROUP_WGSL, false],
      [BLOOM_F16_SUBGROUP_WGSL, true],
    ] as const) {
      expect(wgsl.startsWith('enable subgroups;')).toBe(true);
      expect(wgsl.includes('enable f16;')).toBe(expectF16);
      expect(wgsl).toContain('subgroupShuffleXor(cellCol, 1u)');
      expect(wgsl).toContain('subgroupShuffleXor(pairX, 16u)');
      expect(wgsl).not.toContain('var<workgroup>');
      expect(wgsl).not.toContain('workgroupBarrier()');
    }
  });
});

describe('Pass 2 synchronous pipeline selection & graceful fallback (#4798)', () => {
  it('selects subgroup pipelines on SIMD32+ devices and falls back cleanly on absence or compile throw', () => {
    const sg32 = makeMockDevice({
      features: ['shader-f16', 'subgroups'],
      adapterSubgroupMin: 32,
      adapterSubgroupMax: 32,
    });
    const ssrOn = new SsrEngine(sg32.device);
    const expOn = new ExposureStage(sg32.device);
    const bloomOn = new BloomPyramid(sg32.device);
    expect(ssrOn.usingSubgroupClassify).toBe(true);
    expect(expOn.usingSubgroupReduce).toBe(true);
    expect(bloomOn.usingSubgroupFused).toBe(true);
    ssrOn.destroy();
    expOn.destroy();
    bloomOn.destroy();

    // Device with subgroups but minSize < 32 must stay on fallback for SIMD32+ kernels.
    const sg16 = makeMockDevice({
      features: ['subgroups'],
      adapterSubgroupMin: 16,
      adapterSubgroupMax: 32,
    });
    const ssr16 = new SsrEngine(sg16.device);
    const exp16 = new ExposureStage(sg16.device);
    const bloom16 = new BloomPyramid(sg16.device);
    expect(ssr16.usingSubgroupClassify).toBe(false);
    expect(exp16.usingSubgroupReduce).toBe(false);
    expect(bloom16.usingSubgroupFused).toBe(false);
    ssr16.destroy();
    exp16.destroy();
    bloom16.destroy();

    // Simulated shader compile throw on subgroup path must degrade seamlessly to fallback.
    const throwing = makeMockDevice({
      features: ['shader-f16', 'subgroups'],
      adapterSubgroupMin: 32,
      adapterSubgroupMax: 32,
      failOnSubgroups: true,
    });
    const ssrFb = new SsrEngine(throwing.device);
    const expFb = new ExposureStage(throwing.device);
    const bloomFb = new BloomPyramid(throwing.device);
    expect(ssrFb.usingSubgroupClassify).toBe(false);
    expect(expFb.usingSubgroupReduce).toBe(false);
    expect(bloomFb.usingSubgroupFused).toBe(false);
    ssrFb.destroy();
    expFb.destroy();
    bloomFb.destroy();
  });
});
