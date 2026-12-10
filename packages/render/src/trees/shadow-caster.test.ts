import { describe, expect, it } from 'vitest';
import { createCascadeFrame } from '../shadows/cascades.ts';
import { PLANT_TILE_EDGE_M } from './residency.ts';
import {
  buildTreeShadowCullShaderWgsl,
  MAX_TREE_SHADOW_CASCADES,
  SHADOW_CASCADE_MAX_INSTANCES,
  SHADOW_CASCADE_MAX_RANK,
  SHADOW_MIN_BOUND_TEXELS,
  TREE_SHADOW_CULL_SHADER_F16_WGSL,
  TREE_SHADOW_CULL_SHADER_WGSL,
  TREE_SHADOW_DRAW_SHADER_WGSL,
  TreeShadowCaster,
  type TreeShadowSources,
  tileCascadeOverlapMask,
  treeShadowReachM,
} from './shadow-caster.ts';

describe('TreeShadowCaster tileCascadeOverlapMask (#1067)', () => {
  function makeCascades() {
    const f = createCascadeFrame();
    f.count = 2;
    f.sun[0] = Math.SQRT1_2; // +s
    f.sun[1] = 0;
    f.sun[2] = Math.SQRT1_2; // +z (45 deg elevation)
    // Cascade 0: sphere at (30, 0, 0), radius 40 m
    f.sphere[0] = 30;
    f.sphere[1] = 0;
    f.sphere[2] = 0;
    f.sphere[3] = 40;
    // Cascade 1: sphere at (180, 0, 0), radius 200 m
    f.sphere[4] = 180;
    f.sphere[5] = 0;
    f.sphere[6] = 0;
    f.sphere[7] = 200;
    return f;
  }

  it('includes tiles overlapping cascade spheres and tiles behind the camera on the star ray', () => {
    const cascades = makeCascades();
    // Directly inside cascade 0 and cascade 1.
    expect(tileCascadeOverlapMask(30, 0, 0, 10, cascades)).toBe(0b11);
    // Offset along +sun (towards the star) from cascade 0 center by 200 m: still projects onto cascade 0!
    const distSun = 200;
    const tx = 30 + distSun * Math.SQRT1_2;
    const tz = 0 + distSun * Math.SQRT1_2;
    expect(tileCascadeOverlapMask(tx, 0, tz, 10, cascades) & 0b01).toBe(0b01);

    // Camera-behind tree at (-120, 0, 0) casting into cascade 0 when sun comes from -s:
    cascades.sun[0] = -Math.SQRT1_2;
    const bx = 30 - 150 * Math.SQRT1_2;
    const bz = 0 + 150 * Math.SQRT1_2;
    expect(tileCascadeOverlapMask(bx, 0, bz, 20, cascades) & 0b01).toBe(0b01);
  });

  it('rejects tiles outside the perpendicular sun cylinder, behind the sphere away from the star, or at night', () => {
    const cascades = makeCascades();
    // Far perpendicular in +u: misses both cascade 0 (r=40) and cascade 1 (r=200).
    expect(tileCascadeOverlapMask(30, 500, 0, 20, cascades)).toBe(0);
    // Far away from the star (negative projection past -rSum).
    expect(tileCascadeOverlapMask(-400, 0, -400, 20, cascades)).toBe(0);
    // Below horizon star returns 0.
    cascades.sun[2] = -0.1;
    expect(tileCascadeOverlapMask(30, 0, 0, 20, cascades)).toBe(0);
    // Zero active cascades returns 0.
    cascades.sun[2] = 1;
    cascades.count = 0;
    expect(tileCascadeOverlapMask(30, 0, 0, 20, cascades)).toBe(0);
  });

  it('bounds tree shadow upstream reach and per-cascade budgets for grazing dawn sun (#1198)', () => {
    // At night / non-finite sun elevation, reach is 0.
    expect(treeShadowReachM(0)).toBe(0);
    expect(treeShadowReachM(-0.2)).toBe(0);
    expect(treeShadowReachM(Number.NaN)).toBe(0);
    // High sun stays compact (64 m); low dawn sun expands up to 240 m (not 1000 m mountain reach).
    expect(treeShadowReachM(1.0)).toBe(64);
    expect(treeShadowReachM(Math.SQRT1_2)).toBe(64);
    expect(treeShadowReachM(0.2)).toBeCloseTo(180, 6);
    expect(treeShadowReachM(0.05)).toBe(240);

    // Cascade 3 tree shadows are disabled; Cascades 0..2 tighten rank & instance caps monotonically.
    expect(MAX_TREE_SHADOW_CASCADES).toBe(3);
    expect(SHADOW_CASCADE_MAX_RANK[0]).toBe(1.0);
    expect(SHADOW_CASCADE_MAX_RANK[1]).toBeLessThan(SHADOW_CASCADE_MAX_RANK[0]);
    expect(SHADOW_CASCADE_MAX_RANK[2]).toBeLessThan(SHADOW_CASCADE_MAX_RANK[1]);
    expect(SHADOW_CASCADE_MAX_RANK[3]).toBe(0);
    expect(SHADOW_CASCADE_MAX_INSTANCES[3]).toBe(0);
  });

  it('uses workgroup histogramming, sub-texel filtering, and precomputed vertex transforms (#1067)', () => {
    expect(SHADOW_MIN_BOUND_TEXELS[0]).toBe(0);
    expect(SHADOW_MIN_BOUND_TEXELS[1]).toBeGreaterThan(0);
    expect(SHADOW_MIN_BOUND_TEXELS[2]).toBeGreaterThan(0);
    expect(SHADOW_MIN_BOUND_TEXELS[3]).toBe(0);

    // Shadow cull shader uses LOD 1 whenever available and workgroup-local histogramming.
    expect(TREE_SHADOW_CULL_SHADER_WGSL).toContain('let useLod1 = vInfo.lods.w > 0u;');
    expect(TREE_SHADOW_CULL_SHADER_WGSL).toContain('var<workgroup> wgCounts');

    // Shadow depth vertex shader consumes precomputed cos/sin(yaw) and primary wind sway (no per-vertex trig).
    const vsBody = TREE_SHADOW_DRAW_SHADER_WGSL.slice(
      TREE_SHADOW_DRAW_SHADER_WGSL.indexOf('fn vsShadow'),
    );
    expect(vsBody).toContain('inst.yawAndSway');
    expect(vsBody).not.toContain('cos(');
    expect(vsBody).not.toContain('sin(');
  });

  it('builds shader-f16 shadow-cull WGSL, falls back to f32 cleanly, skips inactive cascades, and keeps binary16 sway parity (#736)', async () => {
    expect(TREE_SHADOW_CULL_SHADER_WGSL).not.toContain('enable f16;');
    expect(TREE_SHADOW_CULL_SHADER_WGSL).toContain('alias sf16 = f32;');
    expect(TREE_SHADOW_CULL_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(TREE_SHADOW_CULL_SHADER_F16_WGSL).toContain('alias sf16 = f16;');
    expect(TREE_SHADOW_CULL_SHADER_F16_WGSL).not.toContain('alias sf16 = f32;');
    expect(buildTreeShadowCullShaderWgsl(false)).toBe(TREE_SHADOW_CULL_SHADER_WGSL);
    expect(buildTreeShadowCullShaderWgsl(true)).toBe(TREE_SHADOW_CULL_SHADER_F16_WGSL);

    for (const wgsl of [TREE_SHADOW_CULL_SHADER_WGSL, TREE_SHADOW_CULL_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('let tileCascMask = tile.slotInfo.z & ((1u << cCount) - 1u);');
      expect(wgsl).toContain('if (dot(rel, rel) <= proj * proj + rSum * rSum)');
      expect(wgsl).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    const makeMockDev = (hasF16: boolean, failF16: boolean) => {
      const labels: string[] = [];
      const dev = {
        features: new Set<string>(hasF16 ? ['shader-f16'] : []),
        limits: { minUniformBufferOffsetAlignment: 256 },
        queue: { writeBuffer: () => {} },
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroupLayout: () => ({}),
        createBindGroup: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: (desc: { label?: string }) => {
          labels.push(desc.label ?? '');
          return { label: desc.label };
        },
        createComputePipelineAsync: (desc: { compute?: { module?: { label?: string } } }) => {
          if (failF16 && (desc.compute?.module?.label ?? '').endsWith('.f16')) {
            return Promise.reject(new Error('simulated shadow-cull f16 rejection'));
          }
          return Promise.resolve({} as GPUComputePipeline);
        },
        createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
      } as unknown as GPUDevice;
      return { dev, labels };
    };

    const f32Run = makeMockDev(false, false);
    const casterF32 = await TreeShadowCaster.create(f32Run.dev, { syncForShadow: () => null });
    expect(casterF32.usingF16).toBe(false);
    expect(casterF32.lastUsedF16).toBe(false);
    expect(f32Run.labels).toContain('trees shadow cull');
    expect(f32Run.labels).not.toContain('trees shadow cull.f16');
    casterF32.destroy();

    const f16Run = makeMockDev(true, false);
    const casterF16 = await TreeShadowCaster.create(f16Run.dev, { syncForShadow: () => null });
    expect(casterF16.usingF16).toBe(true);
    expect(casterF16.lastUsedF16).toBe(true);
    expect(f16Run.labels).toContain('trees shadow cull.f16');
    casterF16.destroy();
    expect(casterF16.usingF16).toBe(false);

    const fbRun = makeMockDev(true, true);
    const casterFb = await TreeShadowCaster.create(fbRun.dev, { syncForShadow: () => null });
    expect(casterFb.usingF16).toBe(false);
    expect(casterFb.lastUsedF16).toBe(false);
    expect(fbRun.labels).toContain('trees shadow cull.f16');
    expect(fbRun.labels).toContain('trees shadow cull');
    casterFb.destroy();

    // Binary16 + FTZ parity check for shadow primary wind sway (finite under extreme inputs).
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
    let seed = 0x7365a11d;
    const next01 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let maxErr = 0;
    let maxRelErr = 0;
    for (let i = 0; i < 2000; i++) {
      const extreme = i < 20;
      const windStr = extreme ? 1e6 : next01() * 3.0;
      const scale = extreme ? 16.0 : 0.25 + next01() * 3.75;
      const baseH = extreme ? 1e5 : 2.0 + next01() * 60.0;
      const phase = next01() * Math.PI * 2;
      const windT = next01() * 1024;
      const sinV = Math.sin(windT * 1.15 + phase);
      const baseHCap = f16(Math.min(Math.max(baseH, 0), 256));
      const ampH = f16(
        f16(Math.min(windStr, 200)) *
          Math.max(f16(0.4), f16(f16(scale) * f16(baseHCap * f16(0.06)))),
      );
      const sway16 = f16(f16(sinV) * f16(f16(0.28) * ampH));
      expect(Number.isFinite(sway16)).toBe(true);
      if (!extreme) {
        const amp32 = windStr * Math.max(0.4, scale * (baseH * 0.06));
        const sway32 = sinV * (0.28 * amp32);
        const err = Math.abs(sway32 - sway16);
        maxErr = Math.max(maxErr, err);
        maxRelErr = Math.max(maxRelErr, err / Math.max(1, Math.abs(sway32)));
      }
    }
    expect(maxErr).toBeLessThan(2e-2);
    expect(maxRelErr).toBeLessThan(2e-3);
  });

  it('skips culling for cascades left out of drawHint while still reporting the full activeCascadeMask', async () => {
    const dev = {
      features: new Set<string>(),
      limits: { minUniformBufferOffsetAlignment: 256 },
      queue: { writeBuffer: () => {} },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: { label?: string }) => ({ label: desc.label }),
      createComputePipelineAsync: () => Promise.resolve({} as GPUComputePipeline),
      createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
    } as unknown as GPUDevice;

    // One tile next to the camera (overlaps all 4 cascades) and four far tiles that only the two
    // wide far cascades reach. Sun straight up, so overlap is the horizontal distance only.
    const E = PLANT_TILE_EDGE_M;
    const makeSlot = (slot: number, ts: number, tu: number) => ({
      slot,
      occupied: true,
      keyStr: `${ts}/${tu}`,
      ringKey: 'rk',
      ts,
      tu,
      count: 256,
      minH: 0,
      maxH: 20,
      variantMaskLo: 0b1,
      variantMaskHi: 0,
      lastUsedFrame: 0,
      prev: -1,
      next: -1,
    });
    const slots = [
      makeSlot(0, 0, 0),
      makeSlot(1, 0, 6),
      makeSlot(2, 0, -6),
      makeSlot(3, 0, 8),
      makeSlot(4, 0, -8),
    ];
    const src = {
      ringKey: 'rk',
      slots,
      meshes: {
        loadedCount: 1,
        atlas: { slots: [{ ready: true, lod0IndexCount: 12, lod1IndexCount: 6 }] },
        vertexBuffer: {},
        indexBuffer: {},
      },
      packedPoolBuffer: {},
      poolGen: 1,
      variantTableBuffer: {},
      windTimeS: 0,
      windStrength: 0,
      variantCount: 1,
      bucketHeightsM: new Float32Array([12]),
    };
    const caster = await TreeShadowCaster.create(dev, {
      syncForShadow: () => src as unknown as TreeShadowSources,
    });

    const frame = createCascadeFrame();
    frame.count = 4;
    frame.sun[0] = 0;
    frame.sun[1] = 0;
    frame.sun[2] = 1;
    const radii = [E * 0.9, E * 1.4, E * 12, E * 24];
    for (let c = 0; c < 4; c++) {
      frame.sphere[c * 4 + 3] = radii[c] as number;
      frame.texelM[c] = (radii[c] as number) / 1024;
    }

    let dispatched: number[] = [];
    let computePasses = 0;
    const encoder = {
      beginComputePass: () => {
        computePasses++;
        return {
          setBindGroup: () => {},
          setPipeline: () => {},
          dispatchWorkgroups: (n: number) => dispatched.push(n),
          end: () => {},
        };
      },
    };
    const ctx = {
      view: { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.2, timeS: 0 },
      ring: { circumferenceM: 1e7, radiusM: 1.6e6 },
      encoder,
      frameUniforms: {},
    } as unknown as Parameters<TreeShadowCaster['prepareShadow']>[0];

    const draws: number[] = [];
    const pass = {
      setPipeline: () => {},
      setBindGroup: () => {},
      setVertexBuffer: () => {},
      setIndexBuffer: () => {},
      drawIndexedIndirect: (_b: unknown, off: number) => draws.push(off),
    } as unknown as GPURenderPassEncoder;

    // Full hint (default): every overlapping tile is culled. Trees cast into cascades 0..2 only
    // (MAX_TREE_SHADOW_CASCADES), so Cascade 2 is the reusable far cascade here.
    expect(MAX_TREE_SHADOW_CASCADES).toBe(3);
    caster.prepareShadow(ctx, frame);
    expect(caster.activeCascadeMask).toBe(0b0111);
    expect(caster.lastCulledCascadeMask).toBe(0b0111);
    const fullChunks = caster.lastCulledChunkCount;
    expect(fullChunks).toBe(5 * 4);
    expect(dispatched).toEqual([expect.any(Number), fullChunks, 1, fullChunks]);

    // Cascade 2 reused: only the near tile is culled, but cascades 0..2 all stay active.
    dispatched = [];
    frame.drawHint = 0b0011;
    caster.prepareShadow(ctx, frame);
    expect(caster.activeCascadeMask).toBe(0b0111);
    expect(caster.lastCulledCascadeMask).toBe(0b0011);
    expect(caster.lastCulledChunkCount).toBe(4);
    expect(dispatched).toEqual([expect.any(Number), 4, 1, 4]);
    draws.length = 0;
    caster.drawShadow(pass, 2, ctx);
    expect(draws).toEqual([]);
    caster.drawShadow(pass, 0, ctx);
    caster.drawShadow(pass, 1, ctx);
    expect(draws.length).toBe(2);

    // Every overlapping cascade reused: still active, but no compute pass at all and nothing drawn.
    computePasses = 0;
    dispatched = [];
    frame.drawHint = 0;
    caster.prepareShadow(ctx, frame);
    expect(caster.activeCascadeMask).toBe(0b0111);
    expect(caster.lastCulledCascadeMask).toBe(0);
    expect(caster.lastCulledChunkCount).toBe(0);
    expect(computePasses).toBe(0);
    draws.length = 0;
    for (let c = 0; c < 4; c++) caster.drawShadow(pass, c, ctx);
    expect(draws).toEqual([]);

    caster.destroy();
  });
});
