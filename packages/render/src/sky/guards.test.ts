import { emptyViewState, type FrameContext, type OverviewData, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  atmosTransmittance,
  evalFarAtmosphere,
  evalNearAtmosphere,
  skyAtmosParams,
  skyVerticalTau,
} from './atmosphere.ts';
import {
  airPathAirmasses,
  airPathAirmassesF32,
  centralStarVector,
  intersectPlateRing,
  intersectRimWalls,
  intersectRing,
  intersectRingF32,
  localToInertial,
  makeSkyCameraSetup,
  ringAirThicknessM,
  writeSkyCameraUniforms,
} from './geometry.ts';
import { skyLightFill } from './light-compat.ts';
import {
  buildAlbedoMipLevels,
  generateStandInOverview,
  overviewMipCount,
  prepareOverviewBand,
} from './overview.ts';
import { createSkyPass } from './pass.ts';
import { skyPresetById } from './presets.ts';

if (typeof globalThis.GPUBufferUsage === 'undefined') {
  (globalThis as unknown as Record<string, unknown>).GPUBufferUsage = {
    UNIFORM: 0x40,
    COPY_DST: 0x08,
  };
}
if (typeof globalThis.GPUTextureUsage === 'undefined') {
  (globalThis as unknown as Record<string, unknown>).GPUTextureUsage = {
    TEXTURE_BINDING: 0x04,
    COPY_DST: 0x02,
  };
}
if (typeof globalThis.GPUShaderStage === 'undefined') {
  (globalThis as unknown as Record<string, unknown>).GPUShaderStage = {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
  };
}

describe('render/sky non-finite, overflow, and lifecycle guards (#1011)', () => {
  const great = skyPresetById('great').spec;

  describe('geometry.ts', () => {
    it('returns null from intersectRing and intersectRingF32 on NaN or overflow ray inputs', () => {
      const setup = makeSkyCameraSetup(great, 0, 0, 0, 100, 0);
      expect(intersectRing(setup, Number.NaN, 0, 1)).toBeNull();
      expect(intersectRing(setup, 0, Number.NaN, 1)).toBeNull();
      expect(intersectRing(setup, 1e200, 0, 1e200)).toBeNull();
      expect(intersectRingF32(setup, Number.NaN, 0, 1)).toBeNull();
      expect(intersectRingF32(setup, 0, Number.NaN, 1)).toBeNull();
      expect(intersectRingF32(setup, 1e200, 0, 1e200)).toBeNull();
    });

    it('returns null from intersectRimWalls on NaN or overflow ray inputs', () => {
      const setup = makeSkyCameraSetup(great, 0, 0, 0, 100, 0);
      expect(intersectRimWalls(setup, Number.NaN, 1, 0)).toBeNull();
      expect(intersectRimWalls(setup, 0, 1, Number.NaN)).toBeNull();
      expect(intersectRimWalls(setup, 1e200, 1e-6, 1e200)).toBeNull();
    });

    it('guards airPathAirmasses and airPathAirmassesF32 against NaN while keeping +Infinity misses', () => {
      const setup = makeSkyCameraSetup(great, 0, 0, 0, 100, 0);
      const bad = airPathAirmasses(
        setup,
        Number.NaN,
        0,
        1,
        Number.POSITIVE_INFINITY,
        Number.POSITIVE_INFINITY,
        false,
      );
      expect(bad).toEqual({ m1: 0, m2: 0 });
      const badF32 = airPathAirmassesF32(
        setup,
        Number.NaN,
        1,
        Number.POSITIVE_INFINITY,
        Number.POSITIVE_INFINITY,
        false,
      );
      expect(badF32).toEqual({ m1: 0, m2: 0 });
      const badWall = airPathAirmasses(
        setup,
        0,
        0,
        1,
        1,
        Number.POSITIVE_INFINITY,
        true,
        Number.NaN,
      );
      expect(Number.isFinite(badWall.m1)).toBe(true);
      expect(Number.isFinite(badWall.m2)).toBe(true);
      // Legitimate +Infinity miss still yields finite positive near airmass.
      const skyRay = airPathAirmasses(
        setup,
        0,
        0,
        1,
        Number.POSITIVE_INFINITY,
        Number.POSITIVE_INFINITY,
        false,
      );
      expect(skyRay.m1).toBeGreaterThan(0);
      expect(Number.isFinite(skyRay.m1)).toBe(true);
    });

    it('guards intersectPlateRing, ringAirThicknessM, camera setup, centralStarVector, and localToInertial', () => {
      const setup = makeSkyCameraSetup(great, 0, 0, 0, 100, 0);
      const miss = intersectPlateRing(setup, 0, 0, 1, Number.NaN, 0.01, 0, 12, 0.1);
      expect(miss.nearHit).toBe(false);
      expect(miss.farHit).toBe(false);
      const nanCount = intersectPlateRing(setup, 0, 0, 1, 0.3, 0.01, 0, Number.NaN, 0.1);
      expect(nanCount.nearHit).toBe(false);
      expect(nanCount.farHit).toBe(false);

      const badRing: RingSpec = {
        ...great,
        gravityG: Number.NaN,
        rimWallHeightM: Number.NaN,
        rotationS: Number.POSITIVE_INFINITY,
        atmosphere: {
          ...great.atmosphere,
          tintRGB: [Number.NaN, Number.POSITIVE_INFINITY, -1],
        },
      };
      expect(Number.isFinite(ringAirThicknessM(badRing))).toBe(true);
      expect(ringAirThicknessM(badRing)).toBeGreaterThan(0);

      const cam = makeSkyCameraSetup(badRing, 0, 0, 0, 100, Number.NaN);
      expect(Number.isFinite(cam.spinPhaseRad)).toBe(true);
      expect(Number.isFinite(cam.inertialAngleRad)).toBe(true);

      const out = new Float32Array(16);
      writeSkyCameraUniforms(badRing, 0, 0, 0, 100, Number.NaN, Number.NaN, out, 0);
      for (let i = 0; i < 16; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
      }

      const star = centralStarVector({ ...setup, u0OverR: 1e200, rc: 1e200 });
      expect(Number.isFinite(star.dir[1])).toBe(true);
      expect(Number.isFinite(star.dir[2])).toBe(true);
      expect(Number.isFinite(star.distRadius)).toBe(true);

      const rot = localToInertial(1, 0, 0, Number.NaN);
      expect(rot.every(Number.isFinite)).toBe(true);
    });
  });

  describe('atmosphere.ts', () => {
    it('guards non-finite density/haze/airmass and 0 * Infinity NaN hazards', () => {
      const nanRing: RingSpec = {
        ...great,
        atmosphere: {
          ...great.atmosphere,
          density: Number.NaN,
          haze: 0.4,
          tintRGB: [Number.NaN, Number.POSITIVE_INFINITY, 0.5],
        },
      };
      expect(skyVerticalTau(nanRing)).toBe(0);
      const infZeroRing: RingSpec = {
        ...great,
        atmosphere: { ...great.atmosphere, density: 0, haze: Number.POSITIVE_INFINITY },
      };
      expect(skyVerticalTau(infZeroRing)).toBe(0);
      const params = skyAtmosParams(nanRing);
      expect(params.verticalTau).toBe(0);
      expect(params.tintRGB.every(Number.isFinite)).toBe(true);

      expect(atmosTransmittance(Number.POSITIVE_INFINITY, 0)).toBe(1);
      expect(atmosTransmittance(Number.NaN, 0.5)).toBe(1);
      expect(atmosTransmittance(2, Number.NaN)).toBe(1);

      const near = evalNearAtmosphere(
        Number.NaN,
        [Number.NaN, 0.5, 1],
        [1, Number.POSITIVE_INFINITY, 1],
        0,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      );
      expect(Number.isFinite(near.transmittance)).toBe(true);
      expect(near.inScatter.every(Number.isFinite)).toBe(true);

      const nearInfSun = evalNearAtmosphere(
        1,
        [0.2, 0.4, 1],
        [1, 1, 1],
        0,
        0,
        Number.POSITIVE_INFINITY,
      );
      expect(nearInfSun.inScatter.every(Number.isFinite)).toBe(true);

      const far = evalFarAtmosphere(
        Number.NaN,
        [Number.NaN, 0.5, 1],
        [1, 1, Number.NaN],
        Number.POSITIVE_INFINITY,
      );
      expect(Number.isFinite(far.transmittance)).toBe(true);
      expect(far.inScatter.every(Number.isFinite)).toBe(true);
    });
  });

  describe('overview.ts', () => {
    it('guards generateStandInOverview, prepareOverviewBand NaN heights, and mip helpers', () => {
      const badRing: RingSpec = {
        ...great,
        oceanFraction: Number.NaN,
        widthM: Number.NaN,
        circumferenceM: Number.NaN,
      };
      const ov = generateStandInOverview(badRing, 16, 4);
      expect(ov.width).toBe(16);
      expect(ov.height).toBe(4);
      for (let i = 0; i < ov.heights.length; i++) {
        expect(Number.isFinite(ov.heights[i])).toBe(true);
      }

      const tiny = generateStandInOverview(great, Number.NaN, -4);
      expect(tiny.width).toBeGreaterThanOrEqual(1);
      expect(tiny.height).toBeGreaterThanOrEqual(1);

      // Single NaN height texel inside a downsampled block must not poison finite neighbor heights.
      const heights = new Float32Array(16).fill(1000);
      heights[0] = Number.NaN;
      const band = prepareOverviewBand(
        {
          ringKey: 'nan-h',
          width: 16,
          height: 1,
          rows: [0, 1],
          albedo: new Uint8Array(16 * 4).fill(100),
          heights,
        },
        8,
      );
      expect(band.heightsF16[0]).toBeGreaterThan(0);

      expect(overviewMipCount(1.5, 1)).toBe(1);
      expect(overviewMipCount(Number.NaN, -2)).toBe(1);
      expect(buildAlbedoMipLevels(new Uint8Array(4), 1.5, 1)).toEqual([]);
      expect(buildAlbedoMipLevels(new Uint8Array(4), Number.NaN, -2)).toEqual([]);
    });
  });

  describe('light-compat.ts', () => {
    it('writes finite outputs in skyLightFill even on non-finite view or star properties', () => {
      const sunDir: [number, number, number, number] = [0, 0, 0, 0];
      const sunColor: [number, number, number, number] = [0, 0, 0, 0];
      const light = new Float32Array(16);
      const time: [number, number, number, number] = [0, 0, 0, 0];
      const badRing: RingSpec = {
        ...great,
        star: {
          ...great.star,
          colorRGB: [Number.NaN, Number.POSITIVE_INFINITY, -2],
          angularRadiusRad: Number.NaN,
        },
      };
      skyLightFill(
        badRing,
        {
          ...emptyViewState(),
          ts0: Number.NaN,
          s: Number.NaN,
          u: Number.NaN,
          h: 10,
          fovRad: 1,
          timeS: Number.NaN,
        },
        sunDir,
        sunColor,
        light,
        time,
      );
      for (const arr of [sunDir, sunColor, light, time]) {
        for (let i = 0; i < arr.length; i++) {
          expect(Number.isFinite(arr[i])).toBe(true);
        }
      }
    });
  });

  describe('pass.ts', () => {
    it('closes render pass in finally when draw throws, sanitizes uniforms, and skips uploadOverview before init', async () => {
      let endCount = 0;
      let lastWritten: Float32Array | null = null;
      const device = {
        limits: { maxTextureDimension2D: 4096 },
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createShaderModule: () => ({}) as GPUShaderModule,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
        createSampler: () => ({}) as GPUSampler,
        createTexture: () =>
          ({
            createView: () => ({}) as GPUTextureView,
            destroy() {},
          }) as unknown as GPUTexture,
        createBindGroup: () => ({}) as GPUBindGroup,
        createRenderPipeline: () => ({}) as GPURenderPipeline,
        createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
        queue: {
          writeTexture() {},
          writeBuffer(
            _buf: GPUBuffer,
            _off: number,
            data: ArrayBufferLike,
            byteOffset = 0,
            byteLength?: number,
          ) {
            const len = (byteLength ?? data.byteLength) / 4;
            lastWritten = new Float32Array(data.slice(byteOffset, byteOffset + len * 4));
          },
        },
      } as unknown as GPUDevice;

      const pass = createSkyPass();
      const emptyBand: OverviewData = {
        ringKey: 'empty',
        width: 16,
        height: 4,
        rows: [0, 0],
        albedo: new Uint8Array(0),
        heights: new Float32Array(0),
      };
      // Pre-init uploadOverview must not throw.
      expect(() => pass.uploadOverview(emptyBand)).not.toThrow();

      await pass.init(device, great);
      const throwingCtx = {
        device,
        encoder: {
          beginRenderPass: () =>
            ({
              setPipeline() {},
              setBindGroup() {},
              draw() {
                throw new Error('draw failure');
              },
              end() {
                endCount++;
              },
            }) as unknown as GPURenderPassEncoder,
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        ring: {
          ...great,
          condition: 'unknown' as RingSpec['condition'],
          star: {
            ...great.star,
            angularRadiusRad: Number.NaN,
            colorRGB: [1e200, 1e200, 1e200],
          },
          atmosphere: {
            ...great.atmosphere,
            density: Number.NaN,
            tintRGB: [Number.NaN, Number.POSITIVE_INFINITY, 0.5],
          },
        },
        view: { ts0: 0, s: 0, u: 0, h: 100, yaw: 0, pitch: 0, fovRad: 1, timeS: 0 },
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      } as unknown as FrameContext;

      expect(() => pass.encode(throwingCtx)).toThrow(/draw failure/);
      expect(endCount).toBe(1);
      expect(lastWritten).not.toBeNull();
      if (lastWritten) {
        for (let i = 0; i < (lastWritten as Float32Array).length; i++) {
          expect(Number.isFinite((lastWritten as Float32Array)[i])).toBe(true);
        }
      }
      pass.destroy();
    });

    it('rolls back replacement GPU textures and preserves prior overview on resize shadow OOM', async () => {
      const created: { destroyed: boolean }[] = [];
      const device = {
        limits: { maxTextureDimension2D: 4096 },
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createShaderModule: () => ({}) as GPUShaderModule,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
        createSampler: () => ({}) as GPUSampler,
        createTexture: () => {
          const rec = { destroyed: false };
          created.push(rec);
          return {
            createView: () => ({}) as GPUTextureView,
            destroy() {
              rec.destroyed = true;
            },
          } as unknown as GPUTexture;
        },
        createBindGroup: () => ({}) as GPUBindGroup,
        createRenderPipeline: () => ({}) as GPURenderPipeline,
        createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
        queue: {
          writeTexture() {},
          writeBuffer() {},
        },
      } as unknown as GPUDevice;

      const pass = createSkyPass();
      await pass.init(device, great);
      expect(created).toHaveLength(2);
      expect(created[0]?.destroyed).toBe(false);
      expect(created[1]?.destroyed).toBe(false);

      // Prepare resized OverviewData BEFORE intercepting Uint8Array so only #albedoShadow alloc fails.
      const resized: OverviewData = {
        ringKey: 'oom-shadow',
        width: 128,
        height: 32,
        rows: [0, 1],
        albedo: new Uint8Array(128 * 1 * 4),
        heights: new Float32Array(128 * 1),
      };
      const OrigU8 = globalThis.Uint8Array;
      const shadowBytes = 128 * 32 * 4;
      globalThis.Uint8Array = new Proxy(OrigU8, {
        construct(target, args, newTarget) {
          if (args[0] === shadowBytes) throw new RangeError('shadow OOM');
          return Reflect.construct(target, args, newTarget);
        },
      });
      try {
        expect(() => pass.uploadOverview(resized)).toThrow(/shadow OOM/);
      } finally {
        globalThis.Uint8Array = OrigU8;
      }

      // Replacement albedo + heights textures (indices 2, 3) must be rolled back; originals (0, 1) stay live.
      expect(created).toHaveLength(4);
      expect(created[0]?.destroyed).toBe(false);
      expect(created[1]?.destroyed).toBe(false);
      expect(created[2]?.destroyed).toBe(true);
      expect(created[3]?.destroyed).toBe(true);

      pass.destroy();
      expect(created.every((t) => t.destroyed)).toBe(true);
    });
  });
});
