import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  TREE_CULL_SHADER_F16_SUBGROUP_WGSL,
  TREE_CULL_SHADER_SUBGROUP_WGSL,
  TreePass,
} from './pass.ts';
import {
  TREE_SHADOW_CULL_SHADER_F16_SUBGROUP_WGSL,
  TREE_SHADOW_CULL_SHADER_SUBGROUP_WGSL,
  TreeShadowCaster,
} from './shadow-caster.ts';
import { applyShadowCullSubgroupsWgsl, applyTreeCullSubgroupsWgsl } from './subgroups.ts';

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

function makeMockGpuDevice(
  opts: { features?: readonly string[]; rejectLabelIncludes?: string } = {},
) {
  const labels: string[] = [];
  const device = {
    features: new Set<string>(opts.features ?? []),
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxBufferSize: 256 * 1024 * 1024,
      maxTextureArrayLayers: 256,
      maxTextureDimension2D: 8192,
    },
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
      copyExternalImageToTexture: () => {},
    },
    createBuffer: () => ({
      destroy: () => {},
      getMappedRange: () => new ArrayBuffer(0),
      unmap: () => {},
    }),
    createTexture: (desc: { size?: { depthOrArrayLayers?: number } | readonly number[] }) => ({
      depthOrArrayLayers: Array.isArray(desc?.size)
        ? ((desc.size[2] as number | undefined) ?? 1)
        : ((desc?.size as { depthOrArrayLayers?: number } | undefined)?.depthOrArrayLayers ?? 1),
      createView: () => ({}),
      destroy: () => {},
    }),
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createBindGroup: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: (desc: { label?: string }) => {
      labels.push(desc.label ?? '');
      return { label: desc.label };
    },
    createComputePipelineAsync: (desc: { compute?: { module?: { label?: string } } }) => {
      const modLabel = desc.compute?.module?.label ?? '';
      if (opts.rejectLabelIncludes && modLabel.includes(opts.rejectLabelIncludes)) {
        return Promise.reject(new Error(`simulated rejection: ${modLabel}`));
      }
      return Promise.resolve({} as GPUComputePipeline);
    },
    createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
  } as unknown as GPUDevice;
  return { device, labels };
}

describe('TreePass & TreeShadowCaster subgroup wave-aggregated bucket compaction (#5376)', () => {
  it('composes valid subgroup WGSL variants with anchor checks and zero f16/subgroups header conflicts', () => {
    expect(TREE_CULL_SHADER_SUBGROUP_WGSL.startsWith('enable subgroups;\n')).toBe(true);
    expect(TREE_CULL_SHADER_SUBGROUP_WGSL).toContain('alias cf16 = f32;');
    expect(TREE_CULL_SHADER_F16_SUBGROUP_WGSL.startsWith('enable f16;\nenable subgroups;\n')).toBe(
      true,
    );
    expect(TREE_CULL_SHADER_F16_SUBGROUP_WGSL).toContain('alias cf16 = f16;');

    expect(TREE_SHADOW_CULL_SHADER_SUBGROUP_WGSL.startsWith('enable subgroups;\n')).toBe(true);
    expect(TREE_SHADOW_CULL_SHADER_SUBGROUP_WGSL).toContain('alias sf16 = f32;');
    expect(
      TREE_SHADOW_CULL_SHADER_F16_SUBGROUP_WGSL.startsWith('enable f16;\nenable subgroups;\n'),
    ).toBe(true);
    expect(TREE_SHADOW_CULL_SHADER_F16_SUBGROUP_WGSL).toContain('alias sf16 = f16;');

    for (const wgsl of [TREE_CULL_SHADER_SUBGROUP_WGSL, TREE_CULL_SHADER_F16_SUBGROUP_WGSL]) {
      expect(wgsl).toContain('fn reserveTreeSlotSubgroup(');
      expect(wgsl).toContain('subgroupMin(');
      expect(wgsl).toContain('subgroupAdd(');
      expect(wgsl).toContain('subgroupExclusiveAdd(');
      expect(wgsl).toContain('subgroupOr(');
      expect(wgsl).toContain('subgroupAny(');
    }

    for (const wgsl of [
      TREE_SHADOW_CULL_SHADER_SUBGROUP_WGSL,
      TREE_SHADOW_CULL_SHADER_F16_SUBGROUP_WGSL,
    ]) {
      expect(wgsl).toContain('fn reserveShadowSlotSubgroup(');
      expect(wgsl).toContain('subgroupMin(');
      expect(wgsl).toContain('subgroupAny(');
    }

    expect(() => applyTreeCullSubgroupsWgsl('// missing anchor')).toThrow();
    expect(() => applyShadowCullSubgroupsWgsl('// missing anchor')).toThrow();
  });

  it('enables subgroups when hardware supports it, honors opt-out, falls back cleanly, and resets on destroy()', async () => {
    stubGpuGlobals();
    try {
      // 1. Hardware supports shader-f16 + subgroups -> both cull + shadow-cull enable subgroups.
      const sgRun = makeMockGpuDevice({ features: ['shader-f16', 'subgroups'] });
      const passSg = new TreePass();
      await passSg.init(sgRun.device, debugRing());
      expect(passSg.cullUsingF16).toBe(true);
      expect(passSg.cullUsingSubgroups).toBe(true);
      expect(sgRun.labels).toContain('trees cull.subgroups.f16');
      expect(sgRun.labels).toContain('trees shadow cull.subgroups.f16');
      passSg.destroy();
      expect(passSg.cullUsingSubgroups).toBe(false);

      // 2. Explicit cullSubgroups: false opt-out bypasses subgroup variant cleanly.
      const optOutRun = makeMockGpuDevice({ features: ['shader-f16', 'subgroups'] });
      const passOptOut = new TreePass({ cullSubgroups: false });
      await passOptOut.init(optOutRun.device, debugRing());
      expect(passOptOut.cullUsingF16).toBe(true);
      expect(passOptOut.cullUsingSubgroups).toBe(false);
      expect(optOutRun.labels).toContain('trees cull.f16');
      expect(optOutRun.labels).not.toContain('trees cull.subgroups.f16');
      passOptOut.destroy();

      // 3. Simulated subgroup pipeline compile rejection falls back cleanly while preserving f16.
      const fbRun = makeMockGpuDevice({
        features: ['shader-f16', 'subgroups'],
        rejectLabelIncludes: '.subgroups',
      });
      const passFb = new TreePass();
      await passFb.init(fbRun.device, debugRing());
      expect(passFb.cullUsingSubgroups).toBe(false);
      expect(passFb.cullUsingF16).toBe(true);
      expect(fbRun.labels).toContain('trees cull.subgroups.f16');
      expect(fbRun.labels).toContain('trees cull.f16');
      passFb.destroy();

      // 4. ShadowCaster standalone subgroups lifecycle & fallback.
      const shRun = makeMockGpuDevice({ features: ['subgroups'] });
      const caster = await TreeShadowCaster.create(shRun.device, { syncForShadow: () => null });
      expect(caster.usingSubgroups).toBe(true);
      expect(shRun.labels).toContain('trees shadow cull.subgroups');
      caster.destroy();
      expect(caster.usingSubgroups).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('matches scalar emitTree global slot allocation and overflow behavior across coherent & divergent lanes', () => {
    const BUCKETS = 320;
    const simulate = (
      wants: readonly boolean[],
      buckets: readonly number[],
      limits: number[],
      bases: number[],
    ) => {
      const refCursor = new Uint32Array(BUCKETS);
      const refSlots = wants.map((w, i) => {
        if (!w) return -1;
        const b = buckets[i] as number;
        const s = refCursor[b] ?? 0;
        refCursor[b] = s + 1;
        return s < (limits[b] ?? 0) ? (bases[b] ?? 0) + s : -1;
      });

      // Exact subgroupMin coalescing model across 32-lane SIMD subgroups.
      const sgCursor = new Uint32Array(BUCKETS);
      const sgSlots = new Array<number>(wants.length).fill(-1);
      for (let sgStart = 0; sgStart < wants.length; sgStart += 32) {
        const end = Math.min(wants.length, sgStart + 32);
        const key = new Uint32Array(end - sgStart);
        for (let j = 0; j < key.length; j++) {
          key[j] = wants[sgStart + j] ? (buckets[sgStart + j] as number) : 0xffffffff;
        }
        while (true) {
          let curBucket = 0xffffffff;
          for (let j = 0; j < key.length; j++) {
            if ((key[j] as number) < curBucket) curBucket = key[j] as number;
          }
          if (curBucket === 0xffffffff) break;
          let count = 0;
          const rank = new Uint32Array(key.length);
          for (let j = 0; j < key.length; j++) {
            if (key[j] === curBucket) {
              rank[j] = count++;
            }
          }
          const groupBase = sgCursor[curBucket] ?? 0;
          sgCursor[curBucket] = groupBase + count;
          const limit = limits[curBucket] ?? 0;
          const absBase = bases[curBucket] ?? 0;
          for (let j = 0; j < key.length; j++) {
            if (key[j] === curBucket) {
              const slot = groupBase + (rank[j] ?? 0);
              sgSlots[sgStart + j] = slot < limit ? absBase + slot : -1;
              key[j] = 0xffffffff;
            }
          }
        }
      }

      // Every non-negative per-bucket slot set matches the exact allocated count and limit.
      expect(sgCursor).toEqual(refCursor);
      const refCounts = new Map<number, number[]>();
      const sgCounts = new Map<number, number[]>();
      for (let i = 0; i < wants.length; i++) {
        const b = buckets[i] as number;
        const r = refSlots[i] ?? -1;
        const s = sgSlots[i] ?? -1;
        if (r >= 0) refCounts.set(b, [...(refCounts.get(b) ?? []), r]);
        if (s >= 0) sgCounts.set(b, [...(sgCounts.get(b) ?? []), s]);
      }
      for (const [b, list] of refCounts) {
        const sgList = sgCounts.get(b) ?? [];
        expect(sgList.slice().sort((a, x) => a - x)).toEqual(list.slice().sort((a, x) => a - x));
      }
    };

    const limits = Array.from({ length: BUCKETS }, (_, i) => (i % 7 === 0 ? 3 : 200));
    const bases = Array.from({ length: BUCKETS }, (_, i) => i * 500);
    // Coherent single-bucket, mixed 4-bucket, worst-case 32-distinct-bucket, and empty lanes.
    simulate(Array(64).fill(true), Array(64).fill(7), limits, bases);
    simulate(
      Array.from({ length: 64 }, (_, i) => i % 3 !== 0),
      Array.from({ length: 64 }, (_, i) => i % 4),
      limits,
      bases,
    );
    simulate(
      Array(64).fill(true),
      Array.from({ length: 64 }, (_, i) => (i * 5) % 64),
      limits,
      bases,
    );
  });
});
