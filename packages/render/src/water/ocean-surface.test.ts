// Unit tests for unified ocean shading, live reflectionProbe lookup, and altitude handoff (#7162).
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  createFallbackOceanProbe,
  findLiveOceanProbe,
  OCEAN_SURFACE_WGSL,
  TERRAIN_OCEAN_ALT_LIFT_END_M,
  TERRAIN_OCEAN_ALT_LIFT_START_M,
  terrainOceanAltFloorLift,
  terrainOceanAltUnifiedWeight,
  WATER_ALT_FADE_END_M,
  WATER_ALT_FADE_START_M,
  waterAltitudeFade,
} from './ocean-surface.ts';
import { createWaterPass, type WaterFrameContext } from './pass.ts';
import { generateSyntheticWaterTile } from './synthetic.ts';

describe('unified ocean surface & altitude handoff (#7162)', () => {
  it('keeps WaterPass altitude fade and TerrainPass floor lift strictly disjoint (zero Z-fighting)', () => {
    expect(WATER_ALT_FADE_START_M).toBe(1200);
    expect(WATER_ALT_FADE_END_M).toBe(2600);
    expect(TERRAIN_OCEAN_ALT_LIFT_START_M).toBeGreaterThanOrEqual(WATER_ALT_FADE_END_M);
    expect(TERRAIN_OCEAN_ALT_LIFT_END_M).toBe(3200);

    // Eye-level and low flight: WaterPass fully opaque, TerrainPass floor stays suppressed.
    expect(waterAltitudeFade(0)).toBe(1);
    expect(waterAltitudeFade(-20)).toBe(1);
    expect(waterAltitudeFade(Number.NaN)).toBe(1);
    expect(waterAltitudeFade(1200)).toBe(1);
    expect(terrainOceanAltUnifiedWeight(600)).toBe(0);
    expect(terrainOceanAltFloorLift(1200)).toBe(0);

    // Mid-transition (1800 m): WaterPass fading out, TerrainPass unified ocean active, floor STILL at -10 m.
    const fade1800 = waterAltitudeFade(1800);
    expect(fade1800).toBeGreaterThan(0.1);
    expect(fade1800).toBeLessThan(0.9);
    expect(terrainOceanAltUnifiedWeight(1800)).toBeGreaterThan(0.8);
    expect(terrainOceanAltFloorLift(1800)).toBe(0);
    expect(terrainOceanAltFloorLift(WATER_ALT_FADE_END_M)).toBe(0);

    // High altitude (>= 2600 m): WaterPass completely off; TerrainPass lifts to exact h = 0 m by 3200 m.
    expect(waterAltitudeFade(2600)).toBe(0);
    expect(waterAltitudeFade(5800)).toBe(0);
    expect(terrainOceanAltUnifiedWeight(2600)).toBe(1);
    expect(terrainOceanAltFloorLift(2900)).toBeCloseTo(0.5, 4);
    expect(terrainOceanAltFloorLift(3200)).toBe(1);
    expect(terrainOceanAltFloorLift(5800)).toBe(1);
  });

  it('resolves baked ReflectionsPass probeView only after probeRebuildCount > 0 and builds 1x1 fallback safely', () => {
    expect(findLiveOceanProbe(undefined)).toBeNull();
    expect(findLiveOceanProbe([])).toBeNull();

    const probeView = { label: 'live-probe' } as unknown as GPUTextureView;
    const probeSampler = { label: 'live-sampler' } as unknown as GPUSampler;
    const unbakedPass = {
      name: 'reflections',
      order: PASS_ORDER.reflections,
      probeView,
      probeSampler,
      probeRebuildCount: 0,
    } as unknown as RenderPass;
    expect(findLiveOceanProbe([unbakedPass])).toBeNull();

    const bakedPass = {
      ...unbakedPass,
      probeRebuildCount: 1,
    } as unknown as RenderPass;
    expect(findLiveOceanProbe([bakedPass])).toEqual({ view: probeView, sampler: probeSampler });

    const writeTexture = vi.fn();
    const fallbackTex = { createView: vi.fn(() => ({ label: 'fb-view' })) };
    const fallbackSampler = { label: 'fb-sampler' };
    const device = {
      createTexture: vi.fn(() => fallbackTex),
      createSampler: vi.fn(() => fallbackSampler),
      queue: { writeTexture },
    } as unknown as GPUDevice;
    const fb = createFallbackOceanProbe(device);
    expect(fb.texture).toBe(fallbackTex);
    expect(fb.sampler).toBe(fallbackSampler);
    expect(writeTexture).toHaveBeenCalledTimes(1);
  });

  it('keeps shared ocean-surface.wgsl pow-free with isotropic value-noise swells and ordered finite clamps', () => {
    expect(OCEAN_SURFACE_WGSL).not.toContain('pow(');
    expect(OCEAN_SURFACE_WGSL).toContain('fn evaluateUnifiedOceanSurface(');
    expect(OCEAN_SURFACE_WGSL).toContain('fn oceanPeriodicNoiseGrad(');
    expect(OCEAN_SURFACE_WGSL).toContain('fn oceanSampleProbe(');
    expect(OCEAN_SURFACE_WGSL).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(cap))');
  });

  it('skips WaterPass tile draws at h >= 2600 m AGL while still drawing at h = 1950 m AGL', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });
    try {
      const ring = debugRing();
      const litDraws: number[] = [];
      const rp = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn((_ic: number, instCount: number) => litDraws.push(instCount)),
        draw: vi.fn(),
        end: vi.fn(),
      };
      const encoder = { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder;
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        createTexture: vi.fn(
          () => ({ createView: vi.fn(() => ({})), destroy: vi.fn() }) as unknown as GPUTexture,
        ),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({
        cacheCapacity: 8,
        farFadeStartM: 14_000,
        farFadeEndM: 16_100,
      });
      await pass.init(device, ring);
      pass.setUnderwaterDepth(0);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );

      const mkCtx = (h: number, frameSeq: number): WaterFrameContext =>
        ({
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 800,
          quality: 'low',
          timeS: 1,
          frameSeq,
          ring,
          origin: { absS: 32, u: 32, h },
          view: { ts0: 0, s: 32, u: 32, h, yaw: 0, pitch: -1.45, fovRad: 1.0 },
        }) as unknown as WaterFrameContext;

      // At 1950 m AGL (< 2600 m), WaterPass still renders the crossfading tile.
      pass.encode(mkCtx(1950, 1));
      expect(litDraws).toEqual([1]);

      // At 5800 m AGL (>= 2600 m), WaterPass skips all tiles completely (0 draws, 0 L6/L7 seam).
      litDraws.length = 0;
      pass.encode(mkCtx(5800, 2));
      expect(litDraws).toEqual([]);
      expect(pass.stats.drawnTiles).toBe(0);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
