// Pure-Node unit tests for TreePass conservative Hi-Z occlusion culling helpers (#5376, #5374).
import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { treeBandDistances } from './bands.ts';
import {
  computeTreeCamRelAabb,
  createFallbackHiZTexture,
  packTreeCullHiZConfig,
  TREE_CULL_CONFIG_BYTES,
  TREE_HIZ_DEFAULT_BIAS,
  TREE_HIZ_FLAG_ENABLED,
  TREE_HIZ_FLAG_PREV_VIEW_PROJ,
  writeTreeCullConfig,
} from './hiz-cull.ts';
import {
  buildTreeCullShaderWgsl,
  TREE_CULL_SHADER_F16_WGSL,
  TREE_CULL_SHADER_WGSL,
  TreePass,
} from './pass.ts';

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

describe('TreePass conservative Hi-Z culling helpers (#5376, #5374)', () => {
  it('encloses 3D crowns, wind sway, #5432 root skirts, impostor spheres, and cylinder curvature conservatively', () => {
    // 1. Straight-ahead tree at scale=2 with flared subterranean root skirt (-1.8 m) & wind sway
    const heightM = 12;
    const radiusM = 4.2;
    const boundRadiusM = Math.hypot(radiusM, heightM * 0.5) * 1.04;
    const swayPadM = 2.0;
    const nearBox = computeTreeCamRelAabb({
      ds: 40,
      du: -6,
      h: 15,
      camH: 10,
      ringRadiusM: 50_000,
      heightM,
      radiusM,
      boundRadiusM,
      windSwayPadM: swayPadM,
    });

    // Camera-relative ground point is around (40, -6, 5). Verify vertical span covers both root skirt & crown+sway.
    expect(nearBox.min[0]).toBeLessThan(40 - radiusM - swayPadM);
    expect(nearBox.max[0]).toBeGreaterThan(40 + radiusM + swayPadM);
    expect(nearBox.min[1]).toBeLessThan(-6 - boundRadiusM - swayPadM);
    expect(nearBox.max[1]).toBeGreaterThan(-6 + boundRadiusM + swayPadM);
    // Must strictly cover subterranean root skirt at cylinder base height (baseH=15, camH=10, +arcZ curvature ~0.016 m)
    const theta = 40 / 50_000;
    const baseCamZ = 15 - 10 + 40 * ((1 - Math.cos(theta)) / theta) - 15 * (1 - Math.cos(theta));
    expect(nearBox.min[2]).toBeLessThanOrEqual(baseCamZ - Math.max(1.0, heightM * 0.15));
    // Must strictly cover crown top + impostor sphere
    expect(nearBox.max[2]).toBeGreaterThanOrEqual(baseCamZ + heightM + 0.5);

    // 2. Curved ring tree at large ds (theta = ds / R > 0) stays conservative after tangent-to-world rotation
    const curvedBox = computeTreeCamRelAabb({
      ds: 2500,
      du: 0,
      h: 0,
      camH: 50,
      ringRadiusM: 10_000,
      heightM: 18,
      radiusM: 5,
      boundRadiusM: Math.hypot(5, 9) * 1.04,
      windSwayPadM: 1.5,
    });
    const spanX = curvedBox.max[0] - curvedBox.min[0];
    const spanZ = curvedBox.max[2] - curvedBox.min[2];
    expect(spanX).toBeGreaterThan(20);
    expect(spanZ).toBeGreaterThan(20);
    expect(Number.isFinite(curvedBox.min[0]) && Number.isFinite(curvedBox.max[2])).toBe(true);
  });

  it('packs 192-byte CullConfig with safe Hi-Z enable/prevViewProj/bias clamping and fallback gating', () => {
    expect(TREE_CULL_CONFIG_BYTES).toBe(192);
    const buf = new ArrayBuffer(TREE_CULL_CONFIG_BYTES);
    const f32 = new Float32Array(buf);
    const u32 = new Uint32Array(buf);
    const fakeView = {} as GPUTextureView;

    // Null or disabled source leaves flags = 0 (zero Hi-Z culling)
    packTreeCullHiZConfig(u32, f32, true, null, 1.0);
    expect(u32[40]).toBe(0);
    expect(u32[41]).toBe(0);
    expect(f32[44]).toBeCloseTo(TREE_HIZ_DEFAULT_BIAS, 7);

    packTreeCullHiZConfig(
      u32,
      f32,
      false,
      { textureView: fakeView, mipCount: 8, mip0Width: 640, mip0Height: 360 },
      1.0,
    );
    expect(u32[40]).toBe(0);

    // Invalid dims (0 / NaN) also safely disable Hi-Z
    packTreeCullHiZConfig(
      u32,
      f32,
      true,
      { textureView: fakeView, mipCount: 0, mip0Width: 640, mip0Height: 360 },
      1.0,
    );
    expect(u32[40]).toBe(0);

    // Enabled source with prevViewProj + negative/NaN bias sanitization
    writeTreeCullConfig(f32, u32, {
      yaw: 0.25,
      pitch: -0.1,
      fovRad: 1.1,
      aspect: 16 / 9,
      nearM: 0.5,
      variantCount: 12,
      chunkCount: 40,
      maxVisibleMesh: 32_768,
      maxVisibleImpostor: 131_072,
      frustumCull: true,
      bands: treeBandDistances('high'),
      hizEnabled: true,
      hizSource: {
        textureView: fakeView,
        mipCount: 10,
        mip0Width: 960,
        mip0Height: 540,
        usePrevViewProj: true,
        biasEpsilon: Number.NaN,
      },
      windStrength: 1.5,
    });
    expect(u32[32]).toBe(12);
    expect(u32[33]).toBe(40);
    expect(u32[36]).toBe(1);
    expect(u32[40]).toBe(TREE_HIZ_FLAG_ENABLED | TREE_HIZ_FLAG_PREV_VIEW_PROJ);
    expect(u32[41]).toBe(10);
    expect(u32[42]).toBe(960);
    expect(u32[43]).toBe(540);
    expect(f32[44]).toBeCloseTo(TREE_HIZ_DEFAULT_BIAS, 7);
    expect(f32[45]).toBeCloseTo(1.5, 6);
  });

  it('composes HIZ_OCCLUSION_WGSL into f32 and f16 cull shaders and manages fallback texture lifecycle', async () => {
    for (const wgsl of [TREE_CULL_SHADER_WGSL, TREE_CULL_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn isAabbOccludedByHiZ(');
      expect(wgsl).toContain('fn isTreeOccludedByHiZ(');
      expect(wgsl).toContain('@group(0) @binding(11) var hizTex: texture_2d<f32>;');
      expect(wgsl).toContain('hizControl: vec4<u32>');
      expect(wgsl).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }
    expect(buildTreeCullShaderWgsl(false)).toBe(TREE_CULL_SHADER_WGSL);
    expect(buildTreeCullShaderWgsl(true)).toBe(TREE_CULL_SHADER_F16_WGSL);

    stubGpuGlobals();
    try {
      let nextTex = 0;
      const destroyedTex: number[] = [];
      let bglEntries: readonly GPUBindGroupLayoutEntry[] = [];
      const device = {
        features: new Set<string>(),
        limits: { maxTextureArrayLayers: 16, minUniformBufferOffsetAlignment: 256 },
        createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
          if (desc.label === 'trees cull') bglEntries = [...desc.entries];
          return {};
        },
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createComputePipelineAsync: () => Promise.resolve({}),
        createRenderPipelineAsync: () => Promise.resolve({}),
        createBuffer: () => ({ destroy: () => {} }),
        createTexture: () => {
          const id = ++nextTex;
          return {
            id,
            createView: () => ({ id }),
            destroy: () => destroyedTex.push(id),
          };
        },
        queue: { writeBuffer: () => {}, writeTexture: () => {}, submit: () => {} },
      } as unknown as GPUDevice;

      const fb = createFallbackHiZTexture(device);
      expect(fb.texture).toBeDefined();
      fb.texture.destroy();
      expect(destroyedTex).toEqual([1]);

      const pass = new TreePass({ hizCull: false });
      expect(pass.order).toBe(PASS_ORDER.trees);
      expect(pass.hizCullEnabled).toBe(false);
      pass.setHiZCullEnabled(true);
      expect(pass.hizCullEnabled).toBe(true);

      await pass.init(device, debugRing());
      expect(bglEntries.some((e) => e.binding === 11)).toBe(true);
      const texCountAfterInit = nextTex;
      pass.destroy();
      expect(destroyedTex.length).toBeGreaterThanOrEqual(texCountAfterInit);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
