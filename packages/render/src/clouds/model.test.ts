import { emptyViewState, type FrameContext } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  aboveLevel,
  CLOUD_CYLINDER_MAX_TOP_FRAC,
  CLOUD_EMPTY_CLOUD_MAX_JUMP_M,
  CLOUD_EMPTY_FAST_MAX_JUMP_M,
  CLOUD_FLY_MAX_DISTANCE_M,
  CLOUD_MAX_DISTANCE_M,
  CLOUD_SHADOW_SAMPLES,
  type CloudLayer,
  clamp01,
  clampCloudCoverage,
  cloudDensity,
  cloudHorizonRange,
  cloudMarchStepConfig,
  cloudShadowMatrix,
  coverageRemap,
  type DensityField,
  fitCloudLayerToRadius,
  heightAboveFloor,
  heightProfile,
  henyeyGreenstein,
  historyValid,
  marchOpticalDepth,
  reprojectUv,
  STAND_IN_LAYER,
  shadowOpticalDepth,
  shellConstantM,
  shellSegment,
  smoothstep,
  starLightEnergy,
  transformPoint,
} from './model.ts';
import { CloudNoise } from './noise.ts';
import { CLOUD_MARCH_WGSL, CloudsPass } from './pass.ts';
import { CloudShadowMap, cloudShadowAtWgsl } from './shadowmap.ts';

/** Radii of a small ring and of the largest great ring the game allows, metres. */
const SMALL_RING_R = 1.0e6;
const GREAT_RING_R = 9.6e11;

describe('cloud coverage', () => {
  it('remap never falls when shape or coverage rises, and spans 0 to 1', () => {
    const n = 64;
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n; j++) {
        const shape = i / n;
        const coverage = j / n;
        const d = coverageRemap(shape, coverage);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(1);
        if (i < n) expect(coverageRemap((i + 1) / n, coverage)).toBeGreaterThanOrEqual(d);
        if (j < n) expect(coverageRemap(shape, (j + 1) / n)).toBeGreaterThanOrEqual(d);
      }
    }
    expect(coverageRemap(1, 0)).toBe(0);
    expect(coverageRemap(1, 0.5)).toBe(1);
    expect(coverageRemap(0.05, 1)).toBe(0);
    expect(coverageRemap(0.2, 1)).toBeGreaterThan(0);
  });

  it('puts more cloud in a column when coverage rises, except in the densest cores', () => {
    // The height profile also reads coverage (heavier cover is flatter on top, as in the
    // demo), so a monotonic remap does not make the whole column monotonic. Measured: for
    // shape noise at its very maximum the column peaks near coverage 0.4 and then gives
    // back about 1.5%; below that it only rises.
    const column = (shape: number, coverage: number): number => {
      const layer: CloudLayer = { ...STAND_IN_LAYER, coverage };
      let sum = 0;
      const steps = 400;
      for (let k = 0; k < steps; k++) {
        const h = layer.baseM + ((k + 0.5) / steps) * (layer.topM - layer.baseM);
        sum += cloudDensity(layer, h, shape, null);
      }
      return sum / steps;
    };
    let worstGiveBack = 0;
    for (const shape of [0.3, 0.5, 0.7, 0.8, 0.9, 0.95, 1]) {
      let peak = 0;
      let last = 0;
      for (let j = 0; j <= 100; j++) {
        const c = column(shape, j / 100);
        if (shape <= 0.9)
          expect(c, `shape ${shape} coverage ${j / 100}`).toBeGreaterThanOrEqual(last);
        if (peak > 0) worstGiveBack = Math.max(worstGiveBack, (peak - c) / peak);
        peak = Math.max(peak, c);
        last = c;
      }
      expect(column(shape, 1)).toBeGreaterThan(column(shape, 0.1));
    }
    console.log(
      `[clouds] most column density given back as coverage rises: ${(worstGiveBack * 100).toFixed(2)}%`,
    );
    expect(worstGiveBack).toBeLessThan(0.02);
  });

  it('keeps the height profile inside the layer', () => {
    expect(heightProfile(0, 0.5)).toBe(0);
    expect(heightProfile(1, 0.5)).toBe(0);
    expect(heightProfile(-0.1, 0.5)).toBe(0);
    expect(heightProfile(0.2, 0.5)).toBeGreaterThan(0.9);
    expect(cloudDensity(STAND_IN_LAYER, STAND_IN_LAYER.baseM - 1, 1, null)).toBe(0);
    expect(cloudDensity(STAND_IN_LAYER, STAND_IN_LAYER.topM + 1, 1, null)).toBe(0);
  });
});

describe('cloud shell on the ring', () => {
  it('measures height above the floor exactly, also in 32-bit floats on a great ring', () => {
    const f = Math.fround;
    for (const R of [SMALL_RING_R, 4.0e7, GREAT_RING_R]) {
      for (const h0 of [2, 1700, 9000]) {
        for (const [px, pz] of [
          [0, 0],
          [30_000, 800],
          [-65_000, 3000],
          [500, -h0],
        ] as const) {
          const got = heightAboveFloor(px, pz, h0, R);
          // The direct form, in 64 bits: fine on a small ring, coarse on a great one.
          const direct = R - Math.hypot(px, R - h0 - pz);
          const directOk = R < 1e9 ? 1e-6 : 1e-3;
          expect(Math.abs(got - direct)).toBeLessThan(directOk);

          // The same steps rounded to 32 bits, as the shader runs them.
          const a = f(f(f(R) - f(h0)) - f(pz));
          const xx = f(f(px) * f(px));
          const got32 = f(f(f(h0) + f(pz)) - f(xx / f(f(Math.sqrt(f(xx + f(a * a)))) + a)));
          expect(Math.abs(got32 - got)).toBeLessThan(0.05);
        }
      }
    }
  });

  it('finds the first stretch of a ray inside the layer', () => {
    const layer = { baseM: 1500, topM: 4000 };
    const limit = 70_000;
    let checked = 0;
    for (const R of [SMALL_RING_R, 4.0e7, GREAT_RING_R]) {
      for (const h0 of [2, 1499, 2600, 4001, 9000]) {
        for (let k = 0; k < 41; k++) {
          const elevation = ((k - 20) / 20) * (Math.PI / 2) * 0.999;
          for (const dy of [0, 0.6]) {
            const horizontal = Math.cos(elevation) * Math.sqrt(1 - dy * dy);
            const dx = horizontal;
            const dz = Math.sin(elevation) * Math.sqrt(1 - dy * dy);
            const seg = shellSegment(dx, dz, layer, h0, R, limit);
            const height = (t: number): number => heightAboveFloor(dx * t, dz * t, h0, R);
            const inside = (t: number): boolean => {
              const h = height(t);
              return h > layer.baseM && h < layer.topM;
            };
            // Brute force: the first run of samples inside the layer.
            let first = -1;
            let last = -1;
            const n = 7000;
            for (let i = 0; i <= n; i++) {
              const t = (i / n) * limit;
              if (inside(t)) {
                if (first < 0) first = t;
                last = t;
              } else if (first >= 0) {
                break;
              }
            }
            const step = limit / n;
            if (first < 0) {
              // Nothing found by sampling: any segment must be thinner than two samples.
              if (seg) expect(seg[1] - seg[0]).toBeLessThan(2 * step);
              continue;
            }
            expect(seg, `R ${R} h0 ${h0} elevation ${elevation} dy ${dy}`).not.toBeNull();
            if (!seg) continue;
            expect(Math.abs(seg[0] - first)).toBeLessThanOrEqual(step * 1.01);
            expect(Math.abs(seg[1] - last)).toBeLessThanOrEqual(step * 1.01);
            const mid = (seg[0] + seg[1]) / 2;
            expect(inside(mid)).toBe(true);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(400);
  });

  it('handles the edges: along the axis, never reaching the layer, and the cut-off', () => {
    const layer = { baseM: 1500, topM: 4000 };
    // Straight across the ring: height does not change.
    expect(shellSegment(0, 0, layer, 2000, SMALL_RING_R, 500)).toEqual([0, 500]);
    expect(shellSegment(0, 0, layer, 10, SMALL_RING_R, 500)).toBeNull();
    // Level on a small ring, from the ground: the floor comes up to meet the ray first.
    expect(shellSegment(1, 0, layer, 2, SMALL_RING_R, 70_000)).toBeNull();
    expect(aboveLevel(1, 0, 1500, 2, SMALL_RING_R)).toBeNull();
    // Straight up from the ground: in at the base, out at the top.
    const up = shellSegment(0, 1, layer, 0, SMALL_RING_R, 70_000);
    expect(up?.[0]).toBeCloseTo(1500, 6);
    expect(up?.[1]).toBeCloseTo(4000, 6);
    // The cut-off shortens the segment, and removes it when it comes first.
    expect(shellSegment(0, 1, layer, 0, SMALL_RING_R, 2000)?.[1]).toBe(2000);
    expect(shellSegment(0, 1, layer, 0, SMALL_RING_R, 1000)).toBeNull();
    // The shader's constant: metres, and about twice the height difference.
    expect(shellConstantM(1500, 500, GREAT_RING_R)).toBeCloseTo(2000, 3);
  });
});

/** The shape "noise" of the test volumes: smooth waves 5 to 14 km long. */
function waves(x: number, y: number, z: number): number {
  return (
    0.55 +
    0.3 * Math.sin(x / 1900 + 0.4) * Math.cos(y / 2300 - 1.1) +
    0.15 * Math.sin((x + y) / 800 + z / 1200)
  );
}

/** A volume with no hard edges: the waves under a smooth bump in height. */
function smoothVolume(baseZ: number, topZ: number): DensityField {
  return (x, y, z) => {
    const hf = (z - baseZ) / (topZ - baseZ);
    if (hf <= 0 || hf >= 1) return 0;
    return waves(x, y, z) * Math.sin(Math.PI * hf) ** 2;
  };
}

/** The production density over the same waves: cut off at a threshold, as real clouds are. */
function cloudVolume(baseZ: number, topZ: number, coverage: number): DensityField {
  const layer: CloudLayer = { baseM: baseZ, topM: topZ, coverage, density: 1 };
  return (x, y, z) => cloudDensity(layer, z, waves(x, y, z), null);
}

function sunAt(elevationDeg: number): [number, number, number] {
  const el = (elevationDeg * Math.PI) / 180;
  const az = 0.7;
  return [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
}

/** Map against a 2,048-step march along the same rays of the star, over a 24 by 24 grid of texels. */
function compareShadow(
  field: DensityField,
  sun: [number, number, number],
): { worst: number; mean: number; totalMap: number; totalMarch: number; rays: number } {
  const baseZ = 1500;
  const topZ = 4000;
  const refZ = 0;
  let worst = 0;
  let sum = 0;
  let rays = 0;
  let totalMap = 0;
  let totalMarch = 0;
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < 24; j++) {
      const x = (i - 12) * 650;
      const y = (j - 12) * 650;
      const map = shadowOpticalDepth(field, x, y, refZ, baseZ, topZ, sun);
      const march = marchOpticalDepth(
        field,
        sun,
        (baseZ - refZ) / sun[2],
        (topZ - refZ) / sun[2],
        2048,
        0.5,
        [x, y, refZ],
      );
      totalMap += map;
      totalMarch += march;
      if (march > 0.5) {
        const e = Math.abs(map - march) / march;
        worst = Math.max(worst, e);
        sum += e;
        rays++;
      }
    }
  }
  return { worst, mean: sum / Math.max(1, rays), totalMap, totalMarch, rays };
}

describe('cloud shadow map', () => {
  it('agrees with the march on every ray of a smooth volume within 5%', () => {
    const field = smoothVolume(1500, 4000);
    for (const elevationDeg of [90, 60, 35, 15, 8]) {
      const r = compareShadow(field, sunAt(elevationDeg));
      console.log(
        `[clouds] smooth volume, star at ${elevationDeg} deg: worst ray ${(r.worst * 100).toFixed(2)}% over ${r.rays} rays`,
      );
      expect(r.rays).toBeGreaterThan(500);
      expect(r.worst, `star at ${elevationDeg} deg`).toBeLessThan(0.05);
    }
  });

  it('agrees with the march on a cloud volume within 5% on average, not on every edge ray', () => {
    // Density is cut off at a threshold, so a ray that grazes a cloud edge can miss a thin
    // sliver between two of the map's samples. Those single rays are far out at any
    // affordable sample count; what is held here is the average and the total.
    const field = cloudVolume(1500, 4000, 0.6);
    for (const elevationDeg of [90, 60, 35, 15, 8]) {
      const r = compareShadow(field, sunAt(elevationDeg));
      console.log(
        `[clouds] cloud volume, star at ${elevationDeg} deg, ${CLOUD_SHADOW_SAMPLES} samples: mean ${(r.mean * 100).toFixed(2)}%, worst single ray ${(r.worst * 100).toFixed(1)}%, total ${((r.totalMap / r.totalMarch - 1) * 100).toFixed(2)}% over ${r.rays} rays`,
      );
      expect(r.rays).toBeGreaterThan(350);
      expect(r.mean, `star at ${elevationDeg} deg`).toBeLessThan(0.05);
      expect(Math.abs(r.totalMap / r.totalMarch - 1)).toBeLessThan(0.02);
    }
  });

  it('does not use the map when the star is on the horizon', () => {
    expect(shadowOpticalDepth(() => 1, 0, 0, 0, 1500, 4000, sunAt(2))).toBe(0);
    expect(shadowOpticalDepth(() => 1, 0, 0, 0, 1500, 4000, sunAt(4))).toBeGreaterThan(0);
  });

  it('gives one texel to every point along one ray of the star', () => {
    const sun: [number, number, number] = [0.5, -0.3, Math.sqrt(1 - 0.25 - 0.09)];
    const m = cloudShadowMatrix(sun, 1500, 200, -100, 16_000);
    const centre = transformPoint(m, 200, -100, 1500);
    expect(centre[0]).toBeCloseTo(0.5, 6);
    expect(centre[1]).toBeCloseTo(0.5, 6);
    expect(centre[3]).toBe(1);
    const p: [number, number, number] = [3100, 2200, 40];
    const a = transformPoint(m, ...p);
    for (const k of [-900, 700, 5000]) {
      const b = transformPoint(m, p[0] + sun[0] * k, p[1] + sun[1] * k, p[2] + sun[2] * k);
      expect(b[0]).toBeCloseTo(a[0], 5);
      expect(b[1]).toBeCloseTo(a[1], 5);
    }
    // One extent across is one unit of uv.
    const q = transformPoint(m, 200 + 16_000, -100, 1500);
    expect(q[0] - centre[0]).toBeCloseTo(1, 6);
  });
});

describe('cloud reprojection', () => {
  // clip = (x, y, 1, z): looking along +z, 90 degrees field of view, y up.
  const lookAlongZ = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];

  it('finds where a point was on screen last frame', () => {
    expect(reprojectUv(lookAlongZ, 0, 0, 10)).toEqual([0.5, 0.5]);
    expect(reprojectUv(lookAlongZ, 5, 0, 10)).toEqual([0.75, 0.5]);
    // Up on screen is smaller v.
    expect(reprojectUv(lookAlongZ, 0, 5, 10)).toEqual([0.5, 0.25]);
    expect(reprojectUv(lookAlongZ, 0, 0, -10)).toBeNull();
    // Last frame the camera stood 2 m to the left: the point was further right on screen.
    const movedLeft = [...lookAlongZ];
    movedLeft[12] = 2;
    expect(reprojectUv(movedLeft, 0, 0, 10)).toEqual([0.6, 0.5]);
  });

  it('rejects history for disoccluded, newly hidden and off-screen pixels', () => {
    const onScreen: [number, number] = [0.4, 0.6];
    // Nothing changed.
    expect(historyValid(onScreen, 20_000, 20_000)).toBe(true);
    expect(historyValid(onScreen, 20_000, 19_000)).toBe(true);
    // A ridge 500 m away hid this cloud last frame and has moved aside: disoccluded.
    expect(historyValid(onScreen, 20_000, 500)).toBe(false);
    // A tree 30 m away now stands in front of cloud that history saw to 20 km.
    expect(historyValid(onScreen, 30, 20_000)).toBe(false);
    // Small changes close up are within the slack; larger ones are not.
    expect(historyValid(onScreen, 120, 160)).toBe(true);
    expect(historyValid(onScreen, 120, 200)).toBe(false);
    // Off screen last frame, or behind the camera.
    expect(historyValid([1.01, 0.5], 20_000, 20_000)).toBe(false);
    expect(historyValid([0.5, -0.01], 20_000, 20_000)).toBe(false);
    expect(historyValid(null, 20_000, 20_000)).toBe(false);
  });
});

describe('cloud light', () => {
  it('uses phase functions that integrate to one over the sphere', () => {
    for (const g of [0.75, -0.2, 0]) {
      let sum = 0;
      const n = 200_000;
      for (let i = 0; i < n; i++) {
        const mu = -1 + ((i + 0.5) / n) * 2;
        sum += henyeyGreenstein(mu, g) * 2 * Math.PI * (2 / n);
      }
      expect(sum).toBeCloseTo(1, 3);
    }
  });

  it('dims with depth into the cloud and brightens towards the star', () => {
    let last = Number.POSITIVE_INFINITY;
    for (const od of [0, 5, 20, 80, 300]) {
      const e = starLightEnergy(od, 0.3);
      expect(e).toBeLessThan(last);
      expect(e).toBeGreaterThan(0);
      last = e;
    }
    expect(starLightEnergy(10, 1)).toBeGreaterThan(starLightEnergy(10, 0));
    // The later octaves keep deep cloud from going black: more light than Beer's law alone.
    const beerOnly = henyeyGreenstein(0.3, 0.75) * Math.exp(-0.045 * 300);
    expect(starLightEnergy(300, 0.3)).toBeGreaterThan(beerOnly * 10);
  });
});

describe('clouds lifecycle and non-finite guards (#705)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('guards non-finite and unbounded inputs in cloud math helpers', () => {
    expect(clamp01(Number.NaN)).toBe(0);
    expect(smoothstep(Number.NaN, 1, 0.5)).toBe(0);
    expect(
      cloudDensity({ baseM: 1500, topM: 4000, coverage: 0.5, density: Number.NaN }, 2000, 1, null),
    ).toBe(0);
    expect(marchOpticalDepth(() => 1, [0, 0, 1], 0, 100, Number.POSITIVE_INFINITY)).toBe(0);
    expect(
      shadowOpticalDepth(() => 1, 0, 0, 0, 1500, 4000, [0, 0, 1], Number.POSITIVE_INFINITY),
    ).toBe(0);
    const mat = cloudShadowMatrix(
      [Number.NaN, Number.NaN, Number.NaN],
      Number.NaN,
      Number.NaN,
      Number.NaN,
      0,
    );
    for (const v of mat) expect(Number.isFinite(v)).toBe(true);
    expect(cloudShadowAtWgsl(Number.NaN)).toContain('@group(0)');
  });

  it('destroys prior GPU resources on re-init, cancels mid-init destroy, frees VRAM when disabled, and guards noise/shadow post-destroy', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });

    const buffers: Array<{ destroyed: boolean; destroy(): void }> = [];
    const textures: Array<{ destroyed: boolean; destroy(): void; createView(): object }> = [];
    let releasePipe!: () => void;
    const gate = new Promise<void>((r) => {
      releasePipe = r;
    });
    let waitPipe = true;

    let clearCalls = 0;
    let scissorCalls = 0;
    let drawIndirectCalls = 0;
    let drawDirectCalls = 0;
    const makeEncoder = () =>
      ({
        clearBuffer() {
          clearCalls++;
        },
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        beginRenderPass: () => ({
          setScissorRect() {
            scissorCalls++;
          },
          setVertexBuffer() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {
            drawDirectCalls++;
          },
          drawIndirect() {
            drawIndirectCalls++;
          },
          end() {},
        }),
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder;

    const device = {
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createComputePipelineAsync: async () => {
        if (waitPipe) await gate;
        return {};
      },
      createRenderPipelineAsync: async () => ({}),
      createBindGroup: () => ({}),
      createCommandEncoder: makeEncoder,
      createBuffer: () => {
        const b = {
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
        };
        buffers.push(b);
        return b;
      },
      createTexture: (desc: { size: { width: number; height: number } }) => {
        expect(Number.isFinite(desc.size.width)).toBe(true);
        expect(Number.isFinite(desc.size.height)).toBe(true);
        const t = {
          destroyed: false,
          destroy() {
            this.destroyed = true;
          },
          createView: () => ({}),
        };
        textures.push(t);
        return t;
      },
      queue: {
        writeBuffer() {},
        writeTexture() {},
        submit() {},
      },
    } as unknown as GPUDevice;

    const ring = ringSpecFromSeed(1n, 'clouds-guard', presets.orbital).spec;
    const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });

    // Destroy mid-init: zero buffers/textures allocated, pass stays null/destroyed.
    const pending = pass.init(device, ring);
    pass.destroy();
    releasePipe();
    await pending;
    expect(buffers.length).toBe(0);
    expect(textures.length).toBe(0);
    expect(pass.noise).toBeNull();

    // First full init -> encode active -> re-init destroys every prior buffer and texture cleanly.
    waitPipe = false;
    await pass.init(device, ring);
    const prevPassBuffers = buffers.slice();
    const enc = makeEncoder();
    const fakeView = {} as GPUTextureView;
    const ctx: FrameContext = {
      device,
      encoder: enc,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width: 64,
      height: 64,
      quality: 'high',
      ring,
      view: { ...emptyViewState(), h: 10 },
      origin: { absS: 0, u: 0, h: 10 },
      timeS: 0,
    };
    pass.encode(ctx);
    expect(pass.stats.active).toBe(true);
    expect(pass.stats.quarterWidth).toBeGreaterThan(0);
    expect(clearCalls).toBe(2);
    // applySharedColorViewport full scissor + horizon clip scissor when pitch = 0 (< fullH).
    expect(scissorCalls).toBe(2);
    expect(drawIndirectCalls).toBe(1);
    expect(drawDirectCalls).toBe(0);

    // Enabling shadowOverlay switches composite cleanly to fullscreen draw(4, 1) fallback.
    pass.shadowOverlay = true;
    pass.encode(ctx);
    expect(clearCalls).toBe(2);
    expect(drawDirectCalls).toBe(1);
    pass.shadowOverlay = false;

    // Disabling clouds frees quarter-res march/history textures immediately.
    const countBeforeDisable = textures.length;
    pass.enabled = false;
    pass.encode(ctx);
    expect(pass.stats.active).toBe(false);
    expect(pass.stats.quarterWidth).toBe(0);
    expect(
      textures.slice(countBeforeDisable - 6, countBeforeDisable).every((t) => t.destroyed),
    ).toBe(true);

    // Re-init destroys all buffers owned by the previous init() cleanly.
    await pass.init(device, ring);
    expect(prevPassBuffers.length).toBeGreaterThan(0);
    expect(prevPassBuffers.every((b) => b.destroyed)).toBe(true);
    pass.destroy();

    // CloudNoise guards NaN inputs (does not endlessly re-bake) and post-destroy calls.
    const noise = new CloudNoise(device, {
      shapeSize: Number.NaN,
      detailSize: 4,
      weatherSize: 8,
      weatherExtentM: -10,
    });
    expect(noise.weatherExtentM).toBeGreaterThan(0);
    expect(
      noise.updateWeather(enc, {
        camAbsSM: Number.NaN,
        camUM: Number.NaN,
        windOffsetSM: Number.NaN,
        windOffsetUM: Number.NaN,
        coverage: Number.NaN,
        seed: 1,
      }),
    ).toBe(true);
    expect(
      noise.updateWeather(enc, {
        camAbsSM: Number.NaN,
        camUM: Number.NaN,
        windOffsetSM: Number.NaN,
        windOffsetUM: Number.NaN,
        coverage: Number.NaN,
        seed: 1,
      }),
    ).toBe(false);
    noise.destroy();
    expect(
      noise.updateWeather(enc, {
        camAbsSM: 1000,
        camUM: 0,
        windOffsetSM: 0,
        windOffsetUM: 0,
        coverage: 0.5,
        seed: 2,
      }),
    ).toBe(false);

    // CloudShadowMap sanitizes non-positive extentM/size and non-finite inputs.
    const sm = new CloudShadowMap(device, { extentM: 0, size: Number.NaN });
    expect(sm.extentM).toBeGreaterThan(0);
    sm.destroy();
  });

  it('preparePreComposite runs march/reproject once per frameSeq and coalesces composite onto sharedColorPass (#736)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });
    try {
      let computePasses = 0;
      let renderPasses = 0;
      let sharedViewportCalls = 0;
      let sharedScissorCalls = 0;
      let sharedDrawIndirectCalls = 0;
      const enc = {
        clearBuffer() {},
        beginComputePass() {
          computePasses++;
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          };
        },
        beginRenderPass() {
          renderPasses++;
          return {
            setScissorRect() {},
            setVertexBuffer() {},
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            drawIndirect() {},
            end() {},
          };
        },
        finish: () => ({}),
      } as unknown as GPUCommandEncoder;
      const sharedEncoder = {
        setViewport() {
          sharedViewportCalls++;
        },
        setScissorRect() {
          sharedScissorCalls++;
        },
        setVertexBuffer() {},
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        drawIndirect() {
          sharedDrawIndirectCalls++;
        },
      } as unknown as GPURenderPassEncoder;

      const device = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createComputePipelineAsync: async () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBindGroup: () => ({}),
        createCommandEncoder: () => enc,
        createBuffer: () => ({ destroyed: false, destroy() {} }),
        createTexture: () => ({ destroyed: false, destroy() {}, createView: () => ({}) }),
        queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
      } as unknown as GPUDevice;

      const ring = ringSpecFromSeed(1n, 'clouds-precomp', presets.orbital).spec;
      const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
      await pass.init(device, ring);

      const fakeView = {} as GPUTextureView;
      const baseCtx: HifiFrameContext = {
        device,
        encoder: enc,
        colorView: fakeView,
        depthView: fakeView,
        frameUniforms: {} as GPUBuffer,
        width: 64,
        height: 64,
        quality: 'high',
        ring,
        view: { ...emptyViewState(), h: 10 },
        origin: { absS: 0, u: 0, h: 10 },
        timeS: 0,
      };

      const preCtx: HifiFrameContext = { ...baseCtx, frameSeq: 1 };
      pass.preparePreComposite(preCtx);
      const computeAfterPre = computePasses;
      expect(computeAfterPre).toBeGreaterThanOrEqual(2);
      expect(renderPasses).toBe(0);

      // Matching frameSeq + depthless sharedColorPass skips compute and draws into sharedEncoder.
      pass.encode({
        ...preCtx,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      } as HifiFrameContext);
      expect(computePasses).toBe(computeAfterPre);
      expect(renderPasses).toBe(0);
      expect(sharedViewportCalls).toBe(1);
      // applySharedColorViewport full scissor + horizon clip scissor + finally restore.
      expect(sharedScissorCalls).toBe(3);
      expect(sharedDrawIndirectCalls).toBe(1);

      // Un-prepared frameSeq without sharedColorPass falls back to running compute + standalone pass.
      const fallbackCtx: HifiFrameContext = { ...baseCtx, frameSeq: 2 };
      pass.encode(fallbackCtx);
      expect(computePasses).toBeGreaterThan(computeAfterPre);
      expect(renderPasses).toBe(1);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rolls back OOM in CloudNoise/CloudShadowMap, guards non-finite inputs, and restores shared scissor on throw (#977)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4, FRAGMENT: 2, VERTEX: 1 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      COPY_DST: 8,
      STORAGE: 128,
      INDIRECT: 256,
      VERTEX: 32,
    });
    vi.stubGlobal('GPUTextureUsage', {
      STORAGE_BINDING: 8,
      TEXTURE_BINDING: 4,
      COPY_SRC: 1,
      COPY_DST: 2,
    });
    try {
      // 1. CloudNoise constructor OOM on weather uniform destroys weatherTexture and releases 3D baked volumes.
      const noiseTextures: Array<{ destroyed: boolean }> = [];
      const noiseDevice = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createBindGroup: () => ({}),
        createCommandEncoder: () => ({
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          finish: () => ({}),
        }),
        createBuffer() {
          throw new Error('OOM on weather uniform');
        },
        createTexture() {
          const rec = { destroyed: false };
          noiseTextures.push(rec);
          return {
            createView: () => ({}),
            destroy() {
              rec.destroyed = true;
            },
          };
        },
        queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
      } as unknown as GPUDevice;

      expect(
        () => new CloudNoise(noiseDevice, { shapeSize: 4, detailSize: 4, weatherSize: 8 }),
      ).toThrow('OOM on weather uniform');
      expect(noiseTextures).toHaveLength(3); // shape + detail + weather
      expect(noiseTextures.every((t) => t.destroyed)).toBe(true);

      // 2. CloudShadowMap constructor OOM destroys #uniform, and #ensure() OOM on resize preserves live texture.
      const shadowBuffers: Array<{ destroyed: boolean }> = [];
      const failShadowDev = {
        createBuffer() {
          const rec = { destroyed: false };
          shadowBuffers.push(rec);
          return {
            destroy() {
              rec.destroyed = true;
            },
          };
        },
        createShaderModule() {
          throw new Error('OOM on shadow shader');
        },
      } as unknown as GPUDevice;
      expect(() => new CloudShadowMap(failShadowDev)).toThrow('OOM on shadow shader');
      expect(shadowBuffers).toHaveLength(1);
      expect(shadowBuffers[0]?.destroyed).toBe(true);

      // 3. CloudsPass guards non-finite view/radiusM and restores shared scissor in finally when draw throws.
      const scissorRects: Array<[number, number, number, number]> = [];
      const enc = {
        clearBuffer() {},
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        beginRenderPass: () => ({
          setScissorRect() {},
          setVertexBuffer() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          drawIndirect() {},
          end() {},
        }),
        finish: () => ({}),
      } as unknown as GPUCommandEncoder;
      const dev = {
        createSampler: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createComputePipelineAsync: async () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBindGroup: () => ({}),
        createCommandEncoder: () => enc,
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ destroy() {}, createView: () => ({}) }),
        queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
      } as unknown as GPUDevice;

      const ring = ringSpecFromSeed(2n, 'clouds-guard', presets.orbital).spec;
      const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
      await pass.init(dev, ring);

      // Non-finite view in prepareFrameUniforms must still write a finite matrix (zero NaN).
      const ui = { cloudShadow: undefined as Float32Array | undefined };
      pass.sunDirOverride = [0, 0, 1];
      pass.prepareFrameUniforms(
        ring,
        { ...emptyViewState(), s: Number.NaN, u: Number.POSITIVE_INFINITY, h: Number.NaN },
        Number.NaN,
        'high',
        ui as never,
      );
      expect(ui.cloudShadow).toBeDefined();
      for (const v of ui.cloudShadow ?? []) expect(Number.isFinite(v)).toBe(true);

      // Throwing drawIndirect inside sharedColorPass still restores full-FB scissor in finally.
      const fakeView = {} as GPUTextureView;
      const preCtx: HifiFrameContext = {
        device: dev,
        encoder: enc,
        colorView: fakeView,
        depthView: fakeView,
        frameUniforms: {} as GPUBuffer,
        width: 64,
        height: 64,
        quality: 'high',
        ring,
        view: { ...emptyViewState(), h: 10 },
        origin: { absS: 0, u: 0, h: 10 },
        timeS: 0,
        frameSeq: 1,
      };
      pass.preparePreComposite(preCtx);
      const throwingShared = {
        setViewport() {},
        setScissorRect(x: number, y: number, w: number, h: number) {
          scissorRects.push([x, y, w, h]);
        },
        setVertexBuffer() {},
        setPipeline() {},
        setBindGroup() {},
        draw() {
          throw new Error('draw boom');
        },
        drawIndirect() {
          throw new Error('drawIndirect boom');
        },
      } as unknown as GPURenderPassEncoder;
      expect(() =>
        pass.encode({
          ...preCtx,
          sharedColorPass: { encoder: throwingShared, hasDepth: false },
        } as HifiFrameContext),
      ).toThrow('drawIndirect boom');
      expect(scissorRects.at(-1)).toEqual([0, 0, 64, 64]);

      // Invalid radiusM (0 / NaN) skips cleanly without marking active.
      pass.encode({ ...preCtx, frameSeq: 2, ring: { ...ring, radiusM: 0 } } as HifiFrameContext);
      expect(pass.stats.active).toBe(false);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('cloudMarchStepConfig & grazing empty-space stride caps (#1207)', () => {
  it('utilizes the hero step budget on grazing rays and caps empty-space jump distances physically', () => {
    // Grazing horizon ray (t0 = 25 km, t1 = 65 km, segLen = 40 km) on hero (96 steps, maxStride 4)
    const grazingHero = cloudMarchStepConfig(25_000, 65_000, 96, 4);
    expect(grazingHero.effectiveSteps).toBe(96);
    expect(grazingHero.dtM).toBeCloseTo(40_000 / 96, 3);
    // Inside cloudy weather: dt ≈ 417 m -> stride 1 (never skips over a cumulus lobe)
    expect(grazingHero.maxCloudEmptyStride).toBe(1);
    // Outside weather/height envelope: stride * dt <= 900 m (< 1 weather texel = 1.25 km)
    expect(grazingHero.maxFastSkipStride * grazingHero.dtM).toBeLessThanOrEqual(
      CLOUD_EMPTY_FAST_MAX_JUMP_M,
    );

    // Far grazing ray (t0 = 35 km, t1 = 70 km) on hero & laptop: stride collapses to 1
    const farHero = cloudMarchStepConfig(35_000, 70_000, 96, 4);
    expect(farHero.maxCloudEmptyStride).toBe(1);
    expect(farHero.maxFastSkipStride).toBe(1);
    const farLaptop = cloudMarchStepConfig(25_000, 65_000, 32, 2);
    expect(farLaptop.effectiveSteps).toBe(32);
    expect(farLaptop.maxCloudEmptyStride).toBe(1);
    expect(farLaptop.maxFastSkipStride).toBe(1);

    // Overhead ray (t0 = 1.5 km, t1 = 4 km): keeps fast empty-sky skipping while respecting metre caps
    const overheadHero = cloudMarchStepConfig(1_500, 4_000, 96, 4);
    expect(overheadHero.effectiveSteps).toBe(20);
    expect(overheadHero.dtM).toBeCloseTo(125, 6);
    expect(overheadHero.maxCloudEmptyStride).toBe(2);
    expect(overheadHero.maxCloudEmptyStride * overheadHero.dtM).toBeLessThanOrEqual(
      CLOUD_EMPTY_CLOUD_MAX_JUMP_M,
    );
    expect(overheadHero.maxFastSkipStride).toBe(4);
    expect(overheadHero.maxFastSkipStride * overheadHero.dtM).toBeLessThanOrEqual(
      CLOUD_EMPTY_FAST_MAX_JUMP_M,
    );
  });

  it('handles degenerate, zero-length, and non-finite inputs safely', () => {
    expect(cloudMarchStepConfig(10_000, 10_000, 96, 4).effectiveSteps).toBe(0);
    expect(cloudMarchStepConfig(20_000, 10_000, 96, 4).effectiveSteps).toBe(0);
    expect(cloudMarchStepConfig(Number.NaN, 10_000, 96, 4).effectiveSteps).toBeGreaterThan(0);
    expect(cloudMarchStepConfig(1_500, Number.NaN, 96, 4).effectiveSteps).toBe(0);
  });

  it('keeps CLOUD_MARCH_WGSL empty-space stride caps and phase jitter wired', () => {
    expect(CLOUD_MARCH_WGSL).toContain('maxCloudEmptyStride');
    expect(CLOUD_MARCH_WGSL).toContain('maxFastSkipStride');
    expect(CLOUD_MARCH_WGSL).toContain('var skipPhased = false;');
    expect(CLOUD_MARCH_WGSL).toContain('cu.range.x');
    expect(CLOUD_MARCH_WGSL).toContain('cu.range.w');
  });

  it('keeps cloudHorizonRange bit-exact at eye level (<= 20 m) and expands smoothly up to 150 km while flying', () => {
    const smallR = 7_930_000;
    const greatR = 1.53e11;

    // Eye level & low walking altitudes stay 100% invariant (zero golden diff).
    for (const h of [-5, 0, 1.7, 20]) {
      const hr = cloudHorizonRange(h, smallR);
      expect(hr.maxDistM).toBe(CLOUD_MAX_DISTANCE_M);
      expect(hr.fadeStartM).toBeCloseTo(CLOUD_MAX_DISTANCE_M * 0.48, 6);
      expect(hr.fadeEndM).toBeCloseTo(CLOUD_MAX_DISTANCE_M * 0.96, 6);
      expect(hr.horizonDissolve).toBe(0);
      expect(hr.weatherExtentM).toBe(160_000);
      expect(hr.flyFactor).toBe(0);
    }

    // Flying altitudes monotonically expand march reach, fade window, dissolve, and quantized weather extent.
    const h150 = cloudHorizonRange(150, smallR);
    const h400 = cloudHorizonRange(400, smallR);
    const h1500 = cloudHorizonRange(1_500, greatR);
    expect(h150.maxDistM).toBeGreaterThan(CLOUD_MAX_DISTANCE_M);
    expect(h400.maxDistM).toBeGreaterThan(h150.maxDistM);
    expect(h1500.maxDistM).toBeCloseTo(CLOUD_FLY_MAX_DISTANCE_M, 6);
    expect(h1500.fadeStartM).toBeGreaterThan(CLOUD_MAX_DISTANCE_M);
    expect(h1500.fadeEndM).toBeGreaterThan(h1500.fadeStartM);
    expect(h1500.horizonDissolve).toBeGreaterThan(0);
    expect(h1500.weatherExtentM).toBeGreaterThanOrEqual(h1500.maxDistM * 2.05);

    // Small ringlets cap at 0.12 * R (or 70 km floor) to keep parabolic shell height accurate.
    const ringlet = cloudHorizonRange(1_500, 200_000);
    expect(ringlet.maxDistM).toBe(CLOUD_MAX_DISTANCE_M);
    const bishop = cloudHorizonRange(1_500, 1_000_000);
    expect(bishop.maxDistM).toBeCloseTo(120_000, 6);

    // Non-finite inputs fall back cleanly to eye-level defaults.
    const bad = cloudHorizonRange(Number.NaN, Number.NaN, Number.NaN);
    expect(bad.maxDistM).toBe(CLOUD_MAX_DISTANCE_M);
    expect(bad.weatherExtentM).toBe(160_000);
  });

  it('scales cloud baseM/topM proportionally inside compact O’Neill cylinders while leaving Rama & open rings bit-exact', () => {
    const out = { baseM: 0, topM: 0 };

    // Open rings & Rama (R = 8,000 m => 0.5 * R = 4,000 m == STAND_IN_LAYER.topM): bit-exact unchanged.
    for (const r of [8_000, 200_000, SMALL_RING_R, GREAT_RING_R]) {
      fitCloudLayerToRadius(STAND_IN_LAYER.baseM, STAND_IN_LAYER.topM, r, out);
      expect(out.baseM).toBe(STAND_IN_LAYER.baseM);
      expect(out.topM).toBe(STAND_IN_LAYER.topM);
    }

    // Island Three (R = 3,200 m): scales 1,500..4,000 m proportionally to 600..1,600 m (<= 0.5 * R),
    // clearing the central axial corridor (h = 2,200 m) instead of filling the spin axis with fog.
    fitCloudLayerToRadius(STAND_IN_LAYER.baseM, STAND_IN_LAYER.topM, 3_200, out);
    expect(out.topM).toBeCloseTo(3_200 * CLOUD_CYLINDER_MAX_TOP_FRAC, 6);
    expect(out.baseM).toBeCloseTo(600, 6);
    expect(out.topM).toBeLessThan(2_200);
    expect(out.baseM / out.topM).toBeCloseTo(STAND_IN_LAYER.baseM / STAND_IN_LAYER.topM, 6);

    // Invalid / degenerate inputs pass through unchanged without producing NaN.
    fitCloudLayerToRadius(1_500, 4_000, 0, out);
    expect(out.baseM).toBe(1_500);
    expect(out.topM).toBe(4_000);
    fitCloudLayerToRadius(1_500, 4_000, Number.NaN, out);
    expect(out.baseM).toBe(1_500);
    expect(out.topM).toBe(4_000);
    expect(clampCloudCoverage(-0.2)).toBe(0);
    expect(clampCloudCoverage(1.7)).toBe(1);
    expect(clampCloudCoverage(0.45)).toBe(0.45);
  });
});
