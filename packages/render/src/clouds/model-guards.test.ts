// Non-finite and huge-magnitude overflow guard tests for pure cloud math helpers (#984).
import { describe, expect, it, vi } from 'vitest';
import {
  aboveLevel,
  heightAboveFloor,
  henyeyGreenstein,
  historyValid,
  reprojectUv,
  shellConstantM,
  shellSegment,
  starLightEnergy,
} from './model.ts';
import type { CloudNoise } from './noise.ts';
import { CLOUD_SHADOW_COMPUTE_WGSL, CloudShadowMap } from './shadowmap.ts';
import { CLOUD_MATH_WGSL } from './wgsl-common.ts';

const SMALL_RING_R = 1.0e6;
const LOOK_ALONG_Z = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];

describe('cloud model NaN and overflow guards (#984)', () => {
  it('rejects NaN and non-finite UV or depth values in historyValid and reprojectUv', () => {
    expect(historyValid([Number.NaN, 0.5], 100, 100)).toBe(false);
    expect(historyValid([0.5, Number.NaN], 100, 100)).toBe(false);
    expect(historyValid([Number.POSITIVE_INFINITY, 0.5], 100, 100)).toBe(false);
    expect(historyValid([0.5, 0.5], Number.NaN, 100)).toBe(false);
    expect(historyValid([0.5, 0.5], 100, Number.NaN)).toBe(false);

    const nanMat = [Number.NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];
    expect(reprojectUv(nanMat, 1, 0, 10)).toBeNull();
    expect(reprojectUv(LOOK_ALONG_Z, Number.NaN, 0, 10)).toBeNull();
    expect(reprojectUv(LOOK_ALONG_Z, 0, Number.POSITIVE_INFINITY, 10)).toBeNull();
  });

  it('guards non-finite, non-positive R, and huge finite inputs in heightAboveFloor, shellConstantM, aboveLevel, and shellSegment', () => {
    expect(heightAboveFloor(Number.NaN, 0, 2, SMALL_RING_R)).toBe(0);
    expect(heightAboveFloor(0, 0, 2, 0)).toBe(0);
    expect(heightAboveFloor(0, 0, 2, -SMALL_RING_R)).toBe(0);
    const hugeHeight = heightAboveFloor(1e200, 0, 2, SMALL_RING_R);
    expect(Number.isFinite(hugeHeight)).toBe(true);
    expect(hugeHeight).toBeLessThan(0);

    expect(shellConstantM(Number.NaN, 0, SMALL_RING_R)).toBe(0);
    expect(shellConstantM(1500, 0, 0)).toBe(0);

    expect(aboveLevel(1, 0, 1500, 2, 0)).toBeNull();
    expect(aboveLevel(Number.NaN, 1, 1500, 2, SMALL_RING_R)).toBeNull();
    const hugeRay = aboveLevel(0, 1e200, 1500, 0, SMALL_RING_R);
    expect(hugeRay).not.toBeNull();
    expect(Number.isFinite(hugeRay?.[0] ?? Number.NaN)).toBe(true);
    expect(Number.isFinite(hugeRay?.[1] ?? Number.NaN)).toBe(true);

    const layer = { baseM: 1500, topM: 4000 };
    expect(shellSegment(0, 1, layer, 0, SMALL_RING_R, Number.NaN)).toBeNull();
    expect(shellSegment(0, 1, layer, 0, SMALL_RING_R, 0)).toBeNull();
    expect(shellSegment(0, 1, layer, 0, -1, 70_000)).toBeNull();
  });

  it('guards non-finite and extreme inputs in henyeyGreenstein and starLightEnergy', () => {
    expect(henyeyGreenstein(Number.NaN, 0.5)).toBe(0);
    expect(henyeyGreenstein(0.5, Number.NaN)).toBe(0);
    expect(Number.isFinite(henyeyGreenstein(0.5, 1e200))).toBe(true);
    expect(henyeyGreenstein(0.5, 1e200)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(henyeyGreenstein(1e200, 0.75))).toBe(true);

    expect(starLightEnergy(Number.NaN, 0.5)).toBe(0);
    expect(starLightEnergy(10, Number.NaN)).toBe(0);
    expect(Number.isFinite(starLightEnergy(-100, 0.5))).toBe(true);
    expect(starLightEnergy(-100, 0.5)).toBeCloseTo(starLightEnergy(0, 0.5), 10);
  });

  it('guards CLOUD_MATH_WGSL and CLOUD_SHADOW_COMPUTE_WGSL against eager-select div-by-zero and smoothstep UB (#1749)', () => {
    expect(CLOUD_MATH_WGSL).toContain('let denom = max(sqrt(px * px + a * a) + a, 1e-6);');
    expect(CLOUD_MATH_WGSL).toContain('let safeQ = select(1.0, q, hasQ);');
    expect(CLOUD_MATH_WGSL).not.toContain('select(0.0, (cOverR / q) * R, q != 0.0)');
    expect(CLOUD_SHADOW_COMPUTE_WGSL).toContain('smoothstep(min(su.bounds.w * 0.6,');
  });

  it('retries CloudShadowMap compute pass after transient throw and isolates lost-device destroy() (#1749)', () => {
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 0x04, FRAGMENT: 0x02 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 0x08,
      TEXTURE_BINDING: 0x04,
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
    });
    try {
      let uniformDestroyed = 0;
      let shadowTexDestroyed = 0;
      const mockDevice = {
        createBuffer: (desc: GPUBufferDescriptor) => ({
          destroy() {
            if (desc.label === 'clouds shadow compute uniforms') uniformDestroyed++;
          },
        }),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => ({}),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: GPUTextureDescriptor) => ({
          createView: () => ({}),
          destroy() {
            if (desc.label?.startsWith('clouds shadow map')) {
              shadowTexDestroyed++;
              throw new Error('injected lost-device texture destroy failure');
            }
          },
        }),
        queue: { writeBuffer() {}, writeTexture() {} },
      } as unknown as GPUDevice;

      const map = new CloudShadowMap(mockDevice, { size: 16 });
      const fakeNoise = {
        shapeView: {},
        weatherView: {},
        repeatSampler: {},
        clampSampler: {},
        centreRelS: 0,
        centreRelU: 0,
        weatherExtentM: 160_000,
        weatherUpdates: 1,
      } as unknown as CloudNoise;

      const input = {
        noise: fakeNoise,
        layer: { baseM: 1500, topM: 4000, coverage: 0.5, density: 1.0 },
        level: 'laptop' as const,
        sunDir: [0, 0, 1] as const,
        enabled: true,
        camAbsSM: 0,
        camUM: 0,
        camHM: 10,
        shapeOffsetU: 0,
        shapeOffsetV: 0,
      };

      let dispatches = 0;
      let throwOnce = true;
      const enc = {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              dispatches++;
              if (throwOnce) {
                throwOnce = false;
                throw new Error('injected compute dispatch failure');
              }
            },
            end() {},
          };
        },
      } as unknown as GPUCommandEncoder;

      expect(() => map.encode(enc, input)).toThrow('injected compute dispatch failure');
      expect(dispatches).toBe(1);

      // Identical inputs on the next frame MUST retry because dirty state was not prematurely committed.
      map.encode(enc, input);
      expect(dispatches).toBe(2);

      // Third frame with identical inputs now cleanly skips the compute pass.
      map.encode(enc, input);
      expect(dispatches).toBe(2);

      // Lost-device texture.destroy() throw must not prevent destroying the uniform buffer.
      expect(() => map.destroy()).not.toThrow();
      expect(shadowTexDestroyed).toBe(1);
      expect(uniformDestroyed).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
