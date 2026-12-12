import { describe, expect, it, vi } from 'vitest';
import {
  BLOOM_LEVELS,
  BLOOM_WGSL,
  BloomPyramid,
  bloomUpsampleWeight,
  buildBloomWgsl,
  computeBloomMips,
  computePyramidSizes,
  DEFAULT_FIREFLY_STRENGTH,
  karisDownsampleCpu,
  simulateUniformBloomEnergy,
} from './bloom.ts';

describe('dual-filter bloom mip pyramid', () => {
  it('builds a 6-level half-resolution mip chain clamped to at least 1x1', () => {
    expect(BLOOM_LEVELS).toBe(6);
    expect(computeBloomMips(1920, 1080)).toEqual([
      { width: 960, height: 540 },
      { width: 480, height: 270 },
      { width: 240, height: 135 },
      { width: 120, height: 67 },
      { width: 60, height: 33 },
      { width: 30, height: 16 },
    ]);
    const tiny = computeBloomMips(10, 6);
    expect(tiny).toHaveLength(6);
    expect(tiny[5]).toEqual({ width: 1, height: 1 });
  });

  it('uses normalized recursive upsample blend weights so every octave contributes 1/6 and energy is conserved', () => {
    expect(bloomUpsampleWeight(4, 6)).toBeCloseTo(1 / 2, 8);
    expect(bloomUpsampleWeight(3, 6)).toBeCloseTo(2 / 3, 8);
    expect(bloomUpsampleWeight(2, 6)).toBeCloseTo(3 / 4, 8);
    expect(bloomUpsampleWeight(1, 6)).toBeCloseTo(4 / 5, 8);
    expect(bloomUpsampleWeight(0, 6)).toBeCloseTo(5 / 6, 8);

    // Threshold-free energy conservation: a uniform HDR field of any radiance leaves the pyramid unchanged.
    for (const radiance of [0.0, 0.05, 0.5, 1.0, 4.2, 50.0]) {
      expect(simulateUniformBloomEnergy(Array(BLOOM_LEVELS).fill(radiance))).toBeCloseTo(
        radiance,
        6,
      );
    }

    // Equal energy weight (1/6) from each mip level.
    for (let level = 0; level < BLOOM_LEVELS; level++) {
      const impulse = Array(BLOOM_LEVELS).fill(0);
      impulse[level] = 1;
      expect(simulateUniformBloomEnergy(impulse)).toBeCloseTo(1 / BLOOM_LEVELS, 6);
    }
  });

  it('applies threshold-free Karis firefly suppression on level 0 without darkening uniform fields', () => {
    const uniform: [number, number, number] = [3.5, 2.2, 1.1];
    const outUniform = karisDownsampleCpu(
      [uniform, uniform, uniform, uniform, uniform],
      DEFAULT_FIREFLY_STRENGTH,
    );
    expect(outUniform[0]).toBeCloseTo(uniform[0], 5);
    expect(outUniform[1]).toBeCloseTo(uniform[1], 5);
    expect(outUniform[2]).toBeCloseTo(uniform[2], 5);

    // An isolated single-tap firefly spike of 1000 beside 1.0 neighbors is strongly damped
    // compared to an unweighted dual-Kawase average ((4 + 1000 + 3) / 8 = 125.875).
    const base: [number, number, number] = [1, 1, 1];
    const spike: [number, number, number] = [1000, 1000, 1000];
    const unweighted = karisDownsampleCpu([base, spike, base, base, base], 0);
    const suppressed = karisDownsampleCpu(
      [base, spike, base, base, base],
      DEFAULT_FIREFLY_STRENGTH,
    );
    expect(unweighted[0]).toBeCloseTo(125.875, 4);
    expect(suppressed[0]).toBeLessThan(3.0);
    expect(suppressed[0]).toBeGreaterThan(1.0);
  });

  it('clamps negative and non-finite inputs during level-0 downsample so spikes cannot yield NaN', () => {
    const out = karisDownsampleCpu(
      [
        [1, 1, 1],
        [Number.NaN, Number.POSITIVE_INFINITY, -5],
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
      ],
      DEFAULT_FIREFLY_STRENGTH,
    );
    for (const ch of out) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeGreaterThanOrEqual(0);
    }

    expect(computeBloomMips(Number.NaN, Number.POSITIVE_INFINITY, 3)).toEqual([
      { width: 1, height: 1 },
      { width: 1, height: 1 },
      { width: 1, height: 1 },
    ]);
    expect(computeBloomMips(64, 64, Number.NaN)).toEqual([]);
    expect(bloomUpsampleWeight(Number.NaN, 6)).toBe(0);
    expect(bloomUpsampleWeight(0, Number.NaN)).toBe(0);
    const nanK = karisDownsampleCpu(
      [
        [2, 2, 2],
        [2, 2, 2],
        [2, 2, 2],
        [2, 2, 2],
        [2, 2, 2],
      ],
      Number.NaN,
    );
    expect(nanK[0]).toBeCloseTo(2, 5);
  });

  it('starts at quarter resolution for full-size scenes and preserves half-res below 512px', () => {
    const q1440 = computePyramidSizes(2560, 1440);
    expect(q1440.quarterMode).toBe(true);
    expect(q1440.sizes).toEqual([
      { width: 640, height: 360 },
      { width: 320, height: 180 },
      { width: 160, height: 90 },
      { width: 80, height: 45 },
    ]);

    const q1080 = computePyramidSizes(1920, 1080, BLOOM_LEVELS, 3);
    expect(q1080.quarterMode).toBe(true);
    expect(q1080.sizes).toEqual([
      { width: 480, height: 270 },
      { width: 240, height: 135 },
      { width: 120, height: 67 },
    ]);

    const small = computePyramidSizes(64, 64);
    expect(small.quarterMode).toBe(false);
    expect(small.sizes).toHaveLength(BLOOM_LEVELS);
    expect(small.sizes[0]).toEqual({ width: 32, height: 32 });
  });

  it('skips top up[0] texture and upsample dispatch in quarter-mode while preserving <512 half-res pyramid', () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      COPY_DST: 8,
      COPY_SRC: 4,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, STORAGE_BINDING: 8 });
    try {
      const textures: string[] = [];
      const dispatches: Array<[number, number, number]> = [];
      const views: Array<{ label: string }> = [];
      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: { label?: string }) => {
          const label = desc.label ?? '';
          textures.push(label);
          return {
            createView: () => {
              const v = { label };
              views.push(v);
              return v;
            },
            destroy() {},
          };
        },
        createBuffer: () => ({ destroy() {} }),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const pass = {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups: (x: number, y = 1, z = 1) => dispatches.push([x, y, z]),
        dispatchWorkgroupsIndirect() {},
      } as unknown as GPUComputePassEncoder;

      const pyramid = new BloomPyramid(device);
      const srcView = { label: 'src' } as unknown as GPUTextureView;

      // Full-size quarter mode with maxQuarterLevels = 2 and even quarter dims fuses down0+down1 into
      // 1 texture (`down1`) and 1 `csDownFused` 16x8 dispatch, eliminating `down0` VRAM and barrier.
      const outQuarter = pyramid.prepare(srcView, 2560, 1440, 1.0, 1.0, null, 2);
      pyramid.encodeIntoPass(pass);
      expect(textures).toEqual(['post.bloom.down1']);
      expect((outQuarter as unknown as { label: string }).label).toBe('post.bloom.down1');
      expect(dispatches).toEqual([[40, 45, 1]]);

      // Odd quarter dimensions (1004x604 -> 251x151 -> 125x75 and Retina 2429x1518 -> 607x379 -> 303x189)
      // also fuse down0+down1 into 1 texture (`down1`) and 1 `csDownFused` 16x8 dispatch over virtual
      // quarter `2 * down1`, eliminating `down0` VRAM (1.84 MB at Retina) and compute barrier (#4722).
      textures.length = 0;
      dispatches.length = 0;
      const outOdd = pyramid.prepare(srcView, 1004, 604, 1.0, 1.0, null, 2);
      pyramid.encodeIntoPass(pass);
      expect(textures).toEqual(['post.bloom.down1']);
      expect((outOdd as unknown as { label: string }).label).toBe('post.bloom.down1');
      expect(dispatches).toEqual([[16, 19, 1]]);

      textures.length = 0;
      dispatches.length = 0;
      const outRetina = pyramid.prepare(srcView, 2429, 1518, 1.0, 1.0, null, 2);
      pyramid.encodeIntoPass(pass);
      expect(textures).toEqual(['post.bloom.down1']);
      expect((outRetina as unknown as { label: string }).label).toBe('post.bloom.down1');
      expect(dispatches).toEqual([[38, 48, 1]]);

      // Quarter-res subgroup bloom seed reuses the exact `down1` texture with zero reallocation
      // and dispatches only one lightweight 8x8 `csDown` pass (ceil(303/8) x ceil(189/8) = 38x24).
      textures.length = 0;
      dispatches.length = 0;
      const seedView = { label: 'resolve.bloom.seed' } as unknown as GPUTextureView;
      const outSeeded = pyramid.prepareFromQuarterSeed(seedView, 2429, 1518, 607, 379, null, 2);
      pyramid.encodeIntoPass(pass);
      expect(textures).toEqual([]);
      expect((outSeeded as unknown as { label: string }).label).toBe('post.bloom.down1');
      expect(dispatches).toEqual([[38, 24, 1]]);

      // Below 512 px keeps the full 11-texture half-res pyramid and 11 dispatches (6 down + 5 up).
      textures.length = 0;
      dispatches.length = 0;
      const outSmall = pyramid.prepare(srcView, 256, 256, 1.0, 1.0, null, 2);
      pyramid.encodeIntoPass(pass);
      expect(textures).toHaveLength(11);
      expect((outSmall as unknown as { label: string }).label).toBe('post.bloom.up0');
      expect(dispatches).toHaveLength(11);
      expect(views.length).toBeGreaterThan(0);

      pyramid.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('clamps compute dstTex and baseTex bounds in bloom.wgsl (#1671)', () => {
    expect(BLOOM_WGSL.match(/textureDimensions\(dstTex\)/g)).toHaveLength(4);
    expect(BLOOM_WGSL).toContain('min(u32(max(params.dimsAndWeights.x, 0.0)), outDims.x)');
    expect(BLOOM_WGSL).toContain('let baseDims = vec2<i32>(textureDimensions(baseTex, 0));');
    expect(BLOOM_WGSL).toContain('if (baseDims.x > 0 && baseDims.y > 0)');
  });

  it('guards nullish/non-finite inputs in simulateUniformBloomEnergy and karisDownsampleCpu', () => {
    expect(simulateUniformBloomEnergy(null as never)).toBe(0);
    expect(simulateUniformBloomEnergy([Number.NaN, 1, Number.POSITIVE_INFINITY])).toBeGreaterThan(
      0,
    );
    const kNull = karisDownsampleCpu(null as never);
    expect(kNull).toEqual([0, 0, 0]);
    const kHoles = karisDownsampleCpu(
      [null as never, [2, 2, 2], null as never, null as never, null as never],
      0,
    );
    expect(kHoles.every(Number.isFinite)).toBe(true);
    expect(kHoles[0]).toBeGreaterThan(0);
  });

  it('activates shader-f16 conditionally in BloomPyramid and lazily specializes csDownFirst', async () => {
    expect(BLOOM_WGSL).not.toContain('enable f16;');
    expect(buildBloomWgsl(false)).toBe(BLOOM_WGSL);
    const f16Wgsl = buildBloomWgsl(true);
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias bf16 = f16;');
    expect(f16Wgsl).toContain('alias bvec3 = vec3<f16>;');
    expect(f16Wgsl).toContain('override BL_USE_SPEC: bool = false;');
    expect(f16Wgsl).toContain('override BL_QUARTER_BOX: bool = true;');
    expect(f16Wgsl).toContain('override BL_HAS_FIREFLY: bool = true;');

    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      COPY_DST: 8,
      COPY_SRC: 4,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, STORAGE_BINDING: 8 });
    try {
      const makeMock = (hasF16: boolean) => {
        const shaderCodes: string[] = [];
        const baseDownFirst = { id: 'base-down-first' } as unknown as GPUComputePipeline;
        const baseDownFused = { id: 'base-down-fused' } as unknown as GPUComputePipeline;
        const usedPipelines: GPUComputePipeline[] = [];
        const pending: Array<{
          desc: GPUComputePipelineDescriptor;
          resolve: (p: GPUComputePipeline) => void;
        }> = [];
        const device = {
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createSampler: () => ({}),
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createShaderModule: (desc: { code: string }) => {
            shaderCodes.push(desc.code);
            return {} as GPUShaderModule;
          },
          createComputePipeline: (desc: { compute: { entryPoint: string } }) =>
            desc.compute.entryPoint === 'csDownFirst'
              ? baseDownFirst
              : desc.compute.entryPoint === 'csDownFused'
                ? baseDownFused
                : ({ id: desc.compute.entryPoint } as unknown as GPUComputePipeline),
          createComputePipelineAsync: vi.fn((desc: GPUComputePipelineDescriptor) => {
            return new Promise<GPUComputePipeline>((resolve) => {
              pending.push({ desc, resolve });
            });
          }),
          createBindGroup: () => ({}),
          createTexture: () => ({ createView: () => ({}), destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          queue: { writeBuffer() {} },
        } as unknown as GPUDevice;
        const pass = {
          setPipeline: (p: GPUComputePipeline) => usedPipelines.push(p),
          setBindGroup() {},
          dispatchWorkgroups() {},
          dispatchWorkgroupsIndirect() {},
        } as unknown as GPUComputePassEncoder;
        return { device, pass, shaderCodes, baseDownFirst, baseDownFused, usedPipelines, pending };
      };

      const noF16 = makeMock(false);
      const pNoF16 = new BloomPyramid(noF16.device);
      expect(noF16.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(false);
      pNoF16.destroy();

      const withF16 = makeMock(true);
      const pyramid = new BloomPyramid(withF16.device);
      expect(withF16.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);
      const srcView = {} as GPUTextureView;

      // Frame 1 (1920x1080 even quarter): runs baseline csDownFused while queuing 1 async specialized compile.
      pyramid.prepare(srcView, 1920, 1080, 0.25, 1.0, null, 2);
      pyramid.encodeIntoPass(withF16.pass);
      expect(withF16.usedPipelines[0]).toBe(withF16.baseDownFused);
      expect(withF16.pending).toHaveLength(1);
      expect(withF16.pending[0]?.desc.compute.entryPoint).toBe('csDownFused');
      expect(withF16.pending[0]?.desc.compute.constants).toEqual({
        BL_USE_SPEC: 1,
        BL_HAS_FIREFLY: 1,
      });

      // Deduplicate while pending.
      pyramid.encodeIntoPass(withF16.pass);
      expect(withF16.pending).toHaveLength(1);

      const specFusedPipe = { id: 'spec-fused-firefly' } as unknown as GPUComputePipeline;
      withF16.pending[0]?.resolve(specFusedPipe);
      await Promise.resolve();

      // Frame 2: selects cached specialized csDownFused pipeline.
      withF16.usedPipelines.length = 0;
      pyramid.encodeIntoPass(withF16.pass);
      expect(withF16.usedPipelines[0]).toBe(specFusedPipe);
      expect(withF16.pending).toHaveLength(1);

      // Odd 2-level quarter dimensions (e.g. 1004x604 / Retina 2429x1518) also reuse specialized csDownFused.
      withF16.usedPipelines.length = 0;
      pyramid.prepare(srcView, 1004, 604, 0.25, 1.0, null, 2);
      pyramid.encodeIntoPass(withF16.pass);
      expect(withF16.usedPipelines[0]).toBe(specFusedPipe);
      expect(withF16.pending).toHaveLength(1);

      // Multi-level quarter pyramids (maxQuarterLevels > 2) use csDownFirst and lazily specialize it too.
      withF16.usedPipelines.length = 0;
      pyramid.prepare(srcView, 1004, 604, 0.25, 1.0, null, 3);
      pyramid.encodeIntoPass(withF16.pass);
      expect(withF16.usedPipelines[0]).toBe(withF16.baseDownFirst);
      expect(withF16.pending).toHaveLength(2);
      expect(withF16.pending[1]?.desc.compute.entryPoint).toBe('csDownFirst');
      expect(withF16.pending[1]?.desc.compute.constants).toEqual({
        BL_USE_SPEC: 1,
        BL_QUARTER_BOX: 1,
        BL_HAS_FIREFLY: 1,
      });

      // Small-res variant without firefly warms distinct csDownFirst slot; destroy() drops stale promise cleanly.
      pyramid.prepare(srcView, 256, 256, 0, 1.0, null, 2);
      pyramid.encodeIntoPass(withF16.pass);
      expect(withF16.pending).toHaveLength(3);
      expect(withF16.pending[2]?.desc.compute.constants).toEqual({
        BL_USE_SPEC: 1,
        BL_QUARTER_BOX: 0,
        BL_HAS_FIREFLY: 0,
      });
      pyramid.destroy();
      withF16.pending[2]?.resolve({ id: 'stale' } as unknown as GPUComputePipeline);
      await Promise.resolve();
      expect(withF16.pending).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses low-register bvec3 quadTile/subgroupShuffleXor in csDownFused and bvec3 csDown (#5297)', () => {
    expect(BLOOM_WGSL).toContain('var<workgroup> quadTile: array<bvec3, 128>;');
    expect(BLOOM_WGSL).toContain('cellCol = bvec3(sumCol * (0.25 / max(sumW, 1e-6)));');
    expect(BLOOM_WGSL).toContain(
      'let outCol = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv, 0.0).rgb);',
    );
    const sgF16 = buildBloomWgsl(true, true, 'rg11b10ufloat');
    expect(sgF16).toContain('alias bvec3 = vec3<f16>;');
    expect(sgF16).toContain('let pairX = cellCol + subgroupShuffleXor(cellCol, 1u);');
    expect(sgF16).toContain('let avg = pairX + subgroupShuffleXor(pairX, 16u);');
    expect(sgF16).not.toContain('var<workgroup> quadTile');
    expect(sgF16).not.toContain('quadSum * 0.25');
  });
});
