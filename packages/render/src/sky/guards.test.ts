import { emptyViewState, type FrameContext, type OverviewData, type RingSpec } from '@arcward/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  SKY_FRUSTUM_PLATES_BIT,
  SKY_FRUSTUM_WALL_BIT,
  skyFrustumVisibilityMask,
  writeSkyCameraUniforms,
} from './geometry.ts';
import { skyLightFill } from './light-compat.ts';
import { buildOneillCylinderRingSpec } from './oneill.ts';
import {
  buildAlbedoMipLevels,
  generateStandInOverview,
  overviewMipCount,
  prepareOverviewBand,
} from './overview.ts';
import { buildSkyShaderWgsl, createSkyPass, SKY_SHADER_WGSL } from './pass.ts';
import { skyPresetById } from './presets.ts';
import skyWgsl from './sky.wgsl?raw';

beforeAll(() => {
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 0x40, COPY_DST: 0x08 });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 0x1, FRAGMENT: 0x2 });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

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

describe('render/sky shadow-plate u-band pre-reject (#4929)', () => {
  // f64 mirror of sky.wgsl's plate u-band test: returns true when the near or far plate hit can
  // pass `abs(ppY) < zp + uAA` (the only way nearPlateCov / farPlateCov become non-zero).
  function plateBandCandidate(
    dir: readonly [number, number, number],
    rc: number,
    u0OverR: number,
    pOverR: number,
    zp: number,
    pixAng: number,
  ): boolean {
    const a = dir[0] * dir[0] + dir[2] * dir[2];
    const b = rc * dir[2];
    if (!(a > 1e-12) || !(b > 0 || rc <= pOverR)) return false;
    const dp = b * b - a * (rc * rc - pOverR * pOverR);
    if (!(dp > 0)) return false;
    const sd = Math.sqrt(dp);
    for (const t of [(b - sd) / a, (b + sd) / a]) {
      if (!(t > 0)) continue;
      const ppY = u0OverR + t * dir[1];
      const uAA = Math.max(pixAng * t * 1.1, 1e-5);
      if (Math.abs(ppY) < zp + uAA) return true;
    }
    return false;
  }

  function plateBandReject(
    dirY: number,
    rc: number,
    u0OverR: number,
    pOverR: number,
    zp: number,
    pixAng: number,
  ): boolean {
    return (
      (Math.abs(dirY) - 1.1 * pixAng) * Math.max(rc - pOverR, 0) > zp + 1e-5 + Math.abs(u0OverR)
    );
  }

  it('is wired into sky.wgsl ahead of sqrt(dp)', () => {
    const rejectAt = skyWgsl.indexOf('let plateBandReject =');
    const gateAt = skyWgsl.indexOf('if (dp > 0.0 && !plateBandReject) {');
    const sqrtAt = skyWgsl.indexOf('let sd = sqrt(dp);', gateAt);
    expect(rejectAt).toBeGreaterThan(0);
    expect(gateAt).toBeGreaterThan(rejectAt);
    expect(sqrtAt).toBeGreaterThan(gateAt);
  });

  it('never rejects a ray whose near or far plate hit could be covered (randomised, all presets)', () => {
    let seed = 0x2929;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let rejected = 0;
    let candidates = 0;
    for (const id of ['great', 'orbital', 'tuned', 'small', 'bishop'] as const) {
      const ring = skyPresetById(id).spec;
      const halfWOverR = (0.5 * ring.widthM) / ring.radiusM;
      for (let i = 0; i < 20_000; i++) {
        const eh = rnd() < 0.5 ? rnd() * 1e-4 : rnd() * 0.9;
        const rc = 1 - eh;
        const u0OverR = (rnd() * 2 - 1) * halfWOverR;
        const pOverR = 0.05 + rnd() * 0.9;
        const starAlpha = 1e-3 + rnd() * 0.02;
        const zp = halfWOverR * pOverR + 1.6 * starAlpha * Math.max(0, 1 - pOverR);
        const pixAng = 1e-5 + rnd() * 2e-3;
        // Bias half the rays toward the plate plane (small |dir.y|) where the bound is tight.
        const y = rnd() < 0.5 ? (rnd() * 2 - 1) * 0.02 : rnd() * 2 - 1;
        const phi = rnd() * Math.PI * 2;
        const r = Math.sqrt(Math.max(1 - y * y, 0));
        const dir: [number, number, number] = [r * Math.cos(phi), y, r * Math.sin(phi)];
        const reject = plateBandReject(dir[1], rc, u0OverR, pOverR, zp, pixAng);
        const cand = plateBandCandidate(dir, rc, u0OverR, pOverR, zp, pixAng);
        if (reject) rejected++;
        if (cand) candidates++;
        if (reject) expect(cand).toBe(false);
      }
    }
    // The pre-reject must actually skip work, and the sampling must hit real plate-band candidates.
    expect(rejected).toBeGreaterThan(10_000);
    expect(candidates).toBeGreaterThan(100);
  });
});

describe('render/sky rim-wall azimuth deferral (#4929)', () => {
  it('evaluates the wall atan2 only in wall shading, from tWall, never inside the hit loops', () => {
    expect(skyWgsl).not.toContain('var wallPhi');
    expect(skyWgsl).not.toContain('wallPhi = skySafeAtan2(wqx, -wqz);');
    const shadeAt = skyWgsl.indexOf('if (hitWall) {\n');
    const phiAt = skyWgsl.indexOf('let wallPhi = skySafeAtan2(tWall * dir.x, -wallQz);');
    const qzAt = skyWgsl.indexOf('let wallQz = tWall * dir.z - rc;');
    expect(shadeAt).toBeGreaterThan(0);
    expect(qzAt).toBeGreaterThan(shadeAt);
    expect(phiAt).toBeGreaterThan(qzAt);
    // The hit loops still record the hit distance the shading recomputes the azimuth from.
    expect(skyWgsl.match(/tWall = t[pw];/g)?.length).toBe(2);
  });
});

describe('render/sky Phase 2 specialization & early-out guards (#736)', () => {
  it('declares specialization overrides and squared-distance/tau1/corona early exits in sky.wgsl', () => {
    expect(skyWgsl).toContain('override SKY_CAM_INSIDE: bool = true;');
    expect(skyWgsl).toContain('override SKY_HAS_WALL: bool = true;');
    expect(skyWgsl).toContain('override SKY_HAS_ATMOS: bool = true;');
    expect(skyWgsl).toContain('override SKY_HAS_PLATES: bool = true;');

    const dist2At = skyWgsl.indexOf('let dist2 = dot(delta, delta);');
    const dist2GateAt = skyWgsl.indexOf('if (dist2 >= radius * radius) {');
    const distSqrtAt = skyWgsl.indexOf('let dist = sqrt(dist2);', dist2GateAt);
    expect(dist2At).toBeGreaterThan(0);
    expect(dist2GateAt).toBeGreaterThan(dist2At);
    expect(distSqrtAt).toBeGreaterThan(dist2GateAt);

    expect(skyWgsl).toContain('if (hitInnerOrWall || tGap < gapSpan) {');
    expect(skyWgsl).toContain('if (corona > 0.0) {');
  });

  it('specializes SKY_CAM_INSIDE, SKY_HAS_WALL, SKY_HAS_ATMOS, and SKY_HAS_PLATES across ring & camera states', async () => {
    const great = skyPresetById('great').spec;
    const vacuumWallLess: RingSpec = {
      ...great,
      rimWallHeightM: 0,
      atmosphere: { ...great.atmosphere, density: 0, haze: 0 },
      light: {
        kind: 'squares',
        plates: {
          count: 0,
          plateRadiusM: 0,
          angularLength: 0,
          periodS: 108_000,
          phase: 0,
        },
      },
    };
    const pipeCalls: Array<Record<string, number> | undefined> = [];
    const usedPipelines: GPURenderPipeline[] = [];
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
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        pipeCalls.push(desc.fragment?.constants as Record<string, number> | undefined);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeCalls.push(desc.fragment?.constants as Record<string, number> | undefined);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      queue: { writeTexture() {}, writeBuffer() {} },
    } as unknown as GPUDevice;
    const encoder = {
      beginRenderPass: () => ({
        setPipeline: (p: GPURenderPipeline) => usedPipelines.push(p),
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;

    const pass = createSkyPass();
    await pass.init(device, great);
    expect(pipeCalls[0]).toEqual({
      SKY_LIGHT_KIND: 0,
      SKY_CAM_INSIDE: 1,
      SKY_HAS_WALL: 1,
      SKY_HAS_ATMOS: 1,
      SKY_HAS_PLATES: 1,
    });

    const makeCtx = (ring: RingSpec, h: number): FrameContext =>
      ({
        ring,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h },
        timeS: 54_000,
      }) as unknown as FrameContext;

    pass.encode(makeCtx(great, 100));
    const afterInitCount = pipeCalls.length;
    pass.encode(makeCtx(great, 100));
    expect(pipeCalls.length).toBe(afterInitCount);

    // Camera outside ring cylinder lazily compiles SKY_CAM_INSIDE: 0 specialization.
    pass.encode(makeCtx(great, great.radiusM * 0.5));
    expect(pipeCalls.at(-1)).toEqual({
      SKY_LIGHT_KIND: 0,
      SKY_CAM_INSIDE: 0,
      SKY_HAS_WALL: 1,
      SKY_HAS_ATMOS: 1,
      SKY_HAS_PLATES: 1,
    });

    // Vacuum / wall-less / plate-less ring specializes all optional flags to 0.
    pass.setRing(vacuumWallLess);
    pass.encode(makeCtx(vacuumWallLess, 100));
    expect(pipeCalls.at(-1)).toEqual({
      SKY_LIGHT_KIND: 0,
      SKY_CAM_INSIDE: 1,
      SKY_HAS_WALL: 0,
      SKY_HAS_ATMOS: 0,
      SKY_HAS_PLATES: 0,
    });
    expect(usedPipelines.length).toBe(4);
    pass.destroy();
  });

  it('toggles shader-f16 conditionally in buildSkyShaderWgsl and specializes SKY_IS_CAPPED per ring', async () => {
    expect(buildSkyShaderWgsl(false)).toBe(SKY_SHADER_WGSL);
    expect(SKY_SHADER_WGSL).toContain('alias hf = f32;');
    expect(SKY_SHADER_WGSL).toContain('override SKY_IS_CAPPED: bool = false;');
    expect(SKY_SHADER_WGSL).toContain('let isCapped = SKY_IS_CAPPED && wallOverR < -0.5;');
    expect(SKY_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildSkyShaderWgsl(true);
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias hf = f16;');
    expect(f16Wgsl).not.toContain('alias hf = f32;');
    // Keep starLayer cell jitter lattice and galactic band normal dot exact in f32.
    expect(f16Wgsl).toContain('let delta = f - vec3<f32>(jx, jy, jz);');
    expect(f16Wgsl).toContain('let galLat = abs(dot(dIn, SKY_GAL_NORMAL));');

    const great = skyPresetById('great').spec;
    const capped = buildOneillCylinderRingSpec(great, 'island-three');
    const shaderCodes: string[] = [];
    const pipeConstants: Array<Record<string, number> | undefined> = [];

    const makeDev = (withF16: boolean) =>
      ({
        features: new Set(withF16 ? ['shader-f16'] : []),
        limits: { maxTextureDimension2D: 4096 },
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createShaderModule: (desc: { code: string }) => {
          shaderCodes.push(desc.code);
          return {} as GPUShaderModule;
        },
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
        createSampler: () => ({}) as GPUSampler,
        createTexture: () =>
          ({
            createView: () => ({}) as GPUTextureView,
            destroy() {},
          }) as unknown as GPUTexture,
        createBindGroup: () => ({}) as GPUBindGroup,
        createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
          pipeConstants.push(desc.fragment?.constants as Record<string, number> | undefined);
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
        createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
          pipeConstants.push(desc.fragment?.constants as Record<string, number> | undefined);
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
        queue: { writeTexture() {}, writeBuffer() {} },
      }) as unknown as GPUDevice;

    const pass = createSkyPass();
    await pass.init(makeDev(false), great);
    expect(shaderCodes[0]).not.toContain('enable f16;');
    expect(pipeConstants[0]?.SKY_IS_CAPPED).toBeUndefined();

    await pass.init(makeDev(true), great);
    expect(shaderCodes[1]?.startsWith('enable f16;\n')).toBe(true);

    // Switching to closed O'Neill cylinder ring triggers SKY_IS_CAPPED: 1 specialization.
    const encoder = {
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;
    pass.setRing(capped);
    pass.encode({
      ring: capped,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 100 },
      timeS: 54_000,
    } as unknown as FrameContext);
    expect(pipeConstants.at(-1)?.SKY_IS_CAPPED).toBe(1);

    // Option B banded O'Neill cylinder (bands = 6, ends = 'caps') also specializes SKY_IS_CAPPED: 1.
    const cappedBanded = buildOneillCylinderRingSpec(great, 'island-three-banded');
    const prevCount = pipeConstants.length;
    pass.setRing(cappedBanded);
    pass.encode({
      ring: cappedBanded,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 100 },
      timeS: 54_000,
    } as unknown as FrameContext);
    expect(pipeConstants.at(-1)?.SKY_IS_CAPPED).toBe(1);
    expect(pipeConstants.length).toBeGreaterThanOrEqual(prevCount);
    expect(f16Wgsl).toContain(
      'let bandPairs = select(0.0, floor(max(-wallOverR - 1.0 + 0.5, 0.0)), isCapped);',
    );
    expect(f16Wgsl).toContain('vec3<f32>(surfaceCol)');
    expect(f16Wgsl).toContain('surfaceCol = vec3<hf>(winEval.col);');
    pass.destroy();
  });

  it('conservatively specializes SKY_HAS_WALL and SKY_HAS_PLATES via skyFrustumVisibilityMask with zero false negatives (#736)', async () => {
    // 1. Randomized frustum fuzzing across all presets: whenever a bit is cleared, NO ray inside the
    //    camera frustum (including jittered edges) may hit a rim wall or shadow plate candidate.
    let seed = 0x7361;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let culledWall = 0;
    let culledPlates = 0;
    let culledBoth = 0;
    const width = 1280;
    const height = 720;
    const aspect = width / height;

    for (const id of ['great', 'orbital', 'tuned', 'small', 'bishop'] as const) {
      const ring = skyPresetById(id).spec;
      const halfWOverR = (0.5 * ring.widthM) / ring.radiusM;
      const wallOverR = ring.rimWallHeightM / ring.radiusM;
      const pOverR =
        ring.light.kind === 'squares' ? ring.light.plates.plateRadiusM / ring.radiusM : 0.3;
      const starAlpha = Math.max(ring.star.angularRadiusRad, 1e-5);
      const zp = halfWOverR * pOverR + 1.6 * starAlpha * Math.max(0, 1 - pOverR);

      for (let c = 0; c < 400; c++) {
        const yaw = (rnd() * 2 - 1) * Math.PI;
        const pitch = (rnd() * 2 - 1) * 1.45;
        const fovRad = 0.5 + rnd() * 0.9;
        const eh = rnd() < 0.7 ? rnd() * 1e-4 : rnd() * 0.1;
        const rc = 1 - eh;
        const cCyl = eh * (2 - eh);
        const u0Norm = (rnd() * 2 - 1) * 0.95;
        const u0OverR = u0Norm * halfWOverR;

        const mask = skyFrustumVisibilityMask(
          yaw,
          pitch,
          fovRad,
          width,
          height,
          true,
          false,
          rc,
          cCyl,
          u0Norm,
          u0OverR,
          halfWOverR,
          wallOverR,
          pOverR,
          starAlpha,
        );
        const hasWall = (mask & SKY_FRUSTUM_WALL_BIT) !== 0;
        const hasPlates = (mask & SKY_FRUSTUM_PLATES_BIT) !== 0;
        if (!hasWall) culledWall++;
        if (!hasPlates) culledPlates++;
        if (!hasWall && !hasPlates) culledBoth++;
        if (hasWall && hasPlates) continue;

        const cy = Math.cos(yaw);
        const sy = Math.sin(yaw);
        const cp = Math.cos(pitch);
        const sp = Math.sin(pitch);
        const fx = cp * cy;
        const fy = cp * sy;
        const fz = sp;
        const rx = -sy;
        const ry = cy;
        const ux = -sp * cy;
        const uy = -sp * sy;
        const uz = cp;
        const tanY = Math.tan(fovRad * 0.5);
        const tanX = tanY * aspect;
        const pixAng = (2 * tanY) / height;

        // Sample 5x5 grid across full frustum (including corners) and assert zero hits on culled features.
        for (let gy = -2; gy <= 2; gy++) {
          for (let gx = -2; gx <= 2; gx++) {
            const nx = gx * 0.5;
            const ny = gy * 0.5;
            const vx = fx + nx * tanX * rx + ny * tanY * ux;
            const vy = fy + nx * tanX * ry + ny * tanY * uy;
            const vz = fz + ny * tanY * uz;
            const invL = 1 / Math.hypot(vx, vy, vz);
            const dx = vx * invL;
            const dy = vy * invL;
            const dz = vz * invL;
            const a = dx * dx + dz * dz;
            const b = rc * dz;

            if (!hasWall && Math.abs(dy) > 1e-9 && wallOverR > 0) {
              const outSign = dy > 0 ? 1 : -1;
              const tp = ((outSign - u0Norm) * halfWOverR) / dy;
              if (tp > 0) {
                const wallAA = Math.max(tp * pixAng * 0.75, wallOverR * 1e-4);
                const oneMinusRq2 = cCyl + tp * (2 * b - a * tp);
                expect(oneMinusRq2 >= 0 && oneMinusRq2 <= 2 * (wallOverR + wallAA)).toBe(false);
              }
            }
            if (!hasPlates && pOverR > 0 && a > 1e-12 && (b > 0 || rc <= pOverR)) {
              const dp = b * b - a * (rc * rc - pOverR * pOverR);
              if (dp > 0) {
                const sd = Math.sqrt(dp);
                for (const t of [(b - sd) / a, (b + sd) / a]) {
                  if (t > 0) {
                    const ppY = u0OverR + t * dy;
                    const uAA = Math.max(pixAng * t * 1.1, 1e-5);
                    expect(Math.abs(ppY) < zp + uAA).toBe(false);
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(culledWall).toBeGreaterThan(20);
    expect(culledPlates).toBeGreaterThan(100);
    expect(culledBoth).toBeGreaterThan(20);

    // Non-finite, ultra-wide, and capped inputs stay strictly conservative.
    const full = SKY_FRUSTUM_WALL_BIT | SKY_FRUSTUM_PLATES_BIT;
    expect(
      skyFrustumVisibilityMask(
        Number.NaN,
        0.7,
        1.1,
        1280,
        720,
        true,
        false,
        1,
        0,
        0,
        0,
        0.005,
        1e-5,
        0.3,
        0.005,
      ),
    ).toBe(full);
    expect(
      skyFrustumVisibilityMask(
        1.57,
        0.72,
        1.1,
        1280,
        720,
        true,
        true,
        1,
        0,
        0,
        0,
        0.005,
        1e-5,
        0.3,
        0.005,
      ) & SKY_FRUSTUM_WALL_BIT,
    ).toBe(SKY_FRUSTUM_WALL_BIT);

    // 2. SkyPass.encode() specializes SKY_HAS_WALL=0 & SKY_HAS_PLATES=0 on high off-plate sky views
    //    and applies 5-arg viewport/scissor on standalone render passes.
    const great = skyPresetById('great').spec;
    const pipeConstants: Array<Record<string, number> | undefined> = [];
    const viewports: Array<readonly number[]> = [];
    const scissors: Array<readonly number[]> = [];
    const device = {
      limits: { maxTextureDimension2D: 4096 },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createShaderModule: () => ({}) as GPUShaderModule,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createSampler: () => ({}) as GPUSampler,
      createTexture: () =>
        ({ createView: () => ({}) as GPUTextureView, destroy() {} }) as unknown as GPUTexture,
      createBindGroup: () => ({}) as GPUBindGroup,
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        pipeConstants.push(desc.fragment?.constants as Record<string, number> | undefined);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeConstants.push(desc.fragment?.constants as Record<string, number> | undefined);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      queue: { writeTexture() {}, writeBuffer() {} },
    } as unknown as GPUDevice;
    const encoder = {
      beginRenderPass: () => ({
        setViewport: (...args: number[]) => viewports.push(args),
        setScissorRect: (...args: number[]) => scissors.push(args),
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;

    const pass = createSkyPass();
    await pass.init(device, great);
    pass.encode({
      ring: great,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 100, yaw: 1.57, pitch: 0.72, fovRad: 1.1 },
      width: 2560,
      height: 1440,
      timeS: 28_080,
    } as unknown as FrameContext);
    expect(pipeConstants.at(-1)).toEqual({
      SKY_LIGHT_KIND: 0,
      SKY_CAM_INSIDE: 1,
      SKY_HAS_WALL: 0,
      SKY_HAS_ATMOS: 1,
      SKY_HAS_PLATES: 0,
    });
    expect(viewports.at(-1)).toEqual([0, 0, 2560, 1440, 0, 1]);
    expect(scissors.at(-1)).toEqual([0, 0, 2560, 1440]);
    pass.destroy();
  });

  it('runs sky far-atmosphere, limb darkening, and near-slab composite in FTZ-safe hf/vec3<hf> with binary16 parity (#736)', () => {
    const f16Wgsl = buildSkyShaderWgsl(true);
    for (const wgsl of [SKY_SHADER_WGSL, f16Wgsl]) {
      expect(wgsl).toContain('fn limbDarkening(rNorm: hf) -> hf {');
      expect(wgsl).toContain('fn skyFarAtmosphereH(');
      expect(wgsl).toContain(
        'let farAtmos = skyFarAtmosphereH(tau2, tintH, starColH, hf(surfaceLit));',
      );
      expect(wgsl).toContain('var finalColH = min(col, vec3<hf>(hf(2048.0)));');
      expect(wgsl).toContain('let nearAirSafe = min(nearAir, vec3<hf>(hf(2048.0)));');
      expect(wgsl).toContain('return vec4<f32>(skyHdrClamp(vec3<f32>(finalColH)), 1.0);');
    }

    const roundF16 = (x: number): number => {
      if (!Number.isFinite(x) || x === 0) return x;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax > 65504) return sign * Number.POSITIVE_INFINITY;
      if (ax < 2 ** -24) return sign * 0;
      const exp = Math.max(-14, Math.floor(Math.log2(ax)));
      const scale = 2 ** (10 - exp);
      const scaled = ax * scale;
      const fl = Math.floor(scaled);
      const frac = scaled - fl;
      const rounded = frac > 0.5 || (frac === 0.5 && fl % 2 === 1) ? fl + 1 : fl;
      const out = rounded / scale;
      return out > 65504 ? sign * Number.POSITIVE_INFINITY : sign * out;
    };
    const hFtz = (x: number): number => {
      const y = roundF16(x);
      return Math.abs(y) < 2 ** -14 ? 0 : y;
    };

    for (const h of [roundF16, hFtz]) {
      // 1. Limb darkening binary16 parity across [0, 1].
      let maxLdErr = 0;
      for (let i = 0; i <= 32; i++) {
        const r = i / 32;
        const mu32 = Math.sqrt(Math.max(1 - r * r, 0));
        const om32 = 1 - mu32;
        const ref = Math.max(0.18, 1 - 0.45 * om32 - 0.2 * om32 * om32);
        const rH = h(r);
        const muH = h(Math.sqrt(Math.max(h(h(1) - h(rH * rH)), 0)));
        const omH = h(h(1) - muH);
        const got = Math.max(h(0.18), h(h(h(1) - h(h(0.45) * omH)) - h(h(0.2) * h(omH * omH))));
        expect(Number.isFinite(got)).toBe(true);
        maxLdErr = Math.max(maxLdErr, Math.abs(ref - got));
      }
      expect(maxLdErr).toBeLessThan(0.002);

      // 2. skyFarAtmosphereH parity & overflow immunity across tau2 in [0, 50] & extreme tint/star bounds.
      let maxFarErr = 0;
      for (const tau2 of [0, 0.05, 0.4, 1.5, 8.0, 50.0]) {
        const t2 = Math.exp(-tau2);
        const hm = 1 - Math.exp(-tau2 * 0.65);
        const refR = (0.72 * 0.45 * (1 - hm) + 0.42 * hm) * 1.2 * 0.8 * 0.22 * (1 - t2);
        const t2H = h(t2);
        const hmH = h(hm);
        const baseR = h(h(0.45) * h(0.72));
        const limbR = h(baseR + h(h(h(0.42) - baseR) * hmH));
        const scatH = h(h(h(0.8) * h(0.22)) * h(h(1) - t2H));
        const gotR = h(h(limbR * h(1.2)) * scatH);
        expect(Number.isFinite(gotR)).toBe(true);
        maxFarErr = Math.max(maxFarErr, Math.abs(refR - gotR));
        // Extreme cap check (tint=16, star=64, farLit=1) stays far below 65504.
        const maxScatter = h(h(h(h(16) * h(1)) * h(64)) * h(h(0.22) * h(h(1) - t2H)));
        expect(Number.isFinite(maxScatter)).toBe(true);
        expect(maxScatter).toBeLessThan(512);
      }
      expect(maxFarErr).toBeLessThan(0.002);

      // 3. Warmth t075 = sqrt(T1) * sqrt(sqrt(T1)) stays FTZ-safe across T1 in [0, 1].
      for (const tau1 of [0, 0.01, 0.5, 4, 20, 100]) {
        const t1H = h(Math.exp(-tau1));
        const s1 = h(Math.sqrt(t1H));
        const t075 = h(s1 * h(Math.sqrt(s1)));
        expect(Number.isFinite(t075)).toBe(true);
        expect(Math.abs(Math.exp(-tau1 * 0.75) - t075)).toBeLessThan(0.003);
      }
    }
  });
});
