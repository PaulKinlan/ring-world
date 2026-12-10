import { describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import { cameraStateFromAbsS, cullWaterfallsInto, type VisibleWaterfall } from './cull.ts';
import { buildWaterfallPreset } from './features.ts';
import {
  buildBillboardQuadMesh,
  buildUnitBoxMesh,
  computeMistVolumeBounds,
  evaluateMistRainbowRgb,
  fillMistBillboardsInto,
  fillMistVolumesInto,
  MAX_MIST_BILLBOARDS,
  MIST_BILLBOARD_INSTANCE_FLOATS,
  MIST_RAINBOW_COS_CENTER,
  MIST_RAINBOW_COS_INNER,
  MIST_RAINBOW_COS_OUTER,
  MIST_RAINBOW_MIN_SUN_VIS,
  MIST_VOLUME_INSTANCE_FLOATS,
  mistLifecycleAlpha,
} from './mist.ts';

describe('waterfall mist billboards and hero ray-marched volumes', () => {
  const tuned = skyPresetById('tuned').spec;

  it('produces continuous periodic mist density envelopes with zero boundary pop', () => {
    expect(mistLifecycleAlpha(0)).toBeCloseTo(0, 8);
    expect(mistLifecycleAlpha(0.5)).toBeCloseTo(1, 8);
    expect(mistLifecycleAlpha(1)).toBeCloseTo(0, 8);
    expect(Math.abs(mistLifecycleAlpha(0.999) - mistLifecycleAlpha(1.001))).toBeLessThan(0.001);
  });

  it('builds a box mesh whose triangle cross products match outward face directions for cw culling', () => {
    const box = buildUnitBoxMesh();
    expect(box.indexCount).toBe(36);
    for (let t = 0; t < box.indexCount; t += 3) {
      const i0 = box.indices[t] ?? 0;
      const i1 = box.indices[t + 1] ?? 0;
      const i2 = box.indices[t + 2] ?? 0;
      const x0 = box.vertices[i0 * 4] ?? 0;
      const y0 = box.vertices[i0 * 4 + 1] ?? 0;
      const z0 = box.vertices[i0 * 4 + 2] ?? 0;
      const x1 = box.vertices[i1 * 4] ?? 0;
      const y1 = box.vertices[i1 * 4 + 1] ?? 0;
      const z1 = box.vertices[i1 * 4 + 2] ?? 0;
      const x2 = box.vertices[i2 * 4] ?? 0;
      const y2 = box.vertices[i2 * 4 + 1] ?? 0;
      const z2 = box.vertices[i2 * 4 + 2] ?? 0;
      const ax = x1 - x0;
      const ay = y1 - y0;
      const az = z1 - z0;
      const bx = x2 - x0;
      const by = y2 - y0;
      const bz = z2 - z0;
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      const cx = (x0 + x1 + x2) / 3;
      const cy = (y0 + y1 + y2) / 3;
      const cz = (z0 + z1 + z2) / 3;
      expect(nx * cx + ny * cy + nz * cz).toBeGreaterThan(0);
    }

    const quad = buildBillboardQuadMesh();
    expect(quad.indexCount).toBe(6);
  });

  it('generates laptop base billboards, rim-cascade tall mist columns, and hero volumes', () => {
    const p300 = buildWaterfallPreset('cataract-300m', tuned).features[0];
    const p5k = buildWaterfallPreset('rim-cascade-5km', tuned).features[0];
    if (!p300 || !p5k) throw new Error('missing presets');

    const cam300 = cameraStateFromAbsS(
      p300.ts0 * 64 + p300.s - 350,
      p300.u,
      60,
      0,
      0.2,
      Math.PI / 3,
      16 / 9,
      1080,
      tuned.circumferenceM,
    );
    const pool: VisibleWaterfall[] = [];
    const visible: VisibleWaterfall[] = [];
    cullWaterfallsInto(
      [p300],
      cam300,
      tuned.circumferenceM,
      tuned.radiusM,
      false,
      32,
      pool,
      visible,
    );

    const bbBuf = new Float32Array(MAX_MIST_BILLBOARDS * MIST_BILLBOARD_INSTANCE_FLOATS);
    const bbCount = fillMistBillboardsInto(
      visible,
      60,
      tuned.radiusM,
      1.5,
      4,
      1,
      MAX_MIST_BILLBOARDS,
      bbBuf,
    );
    expect(bbCount).toBeGreaterThanOrEqual(6);

    cullWaterfallsInto(
      [p300],
      cam300,
      tuned.circumferenceM,
      tuned.radiusM,
      true,
      32,
      pool,
      visible,
    );
    const volBuf = new Float32Array(16 * MIST_VOLUME_INSTANCE_FLOATS);
    const volCount = fillMistVolumesInto(visible, 60, tuned.radiusM, 16, volBuf);
    expect(volCount).toBe(1);
    const bounds = computeMistVolumeBounds(p300);
    expect(bounds.steps).toBeGreaterThanOrEqual(8);
    expect(bounds.halfVerticalM).toBeGreaterThan(20);

    const camRim = cameraStateFromAbsS(
      p5k.ts0 * 64 + p5k.s,
      p5k.u - 200_000,
      500,
      Math.PI / 2,
      0.01,
      Math.PI / 3,
      16 / 9,
      1080,
      tuned.circumferenceM,
    );
    cullWaterfallsInto(
      [p5k],
      camRim,
      tuned.circumferenceM,
      tuned.radiusM,
      false,
      32,
      pool,
      visible,
    );
    const rimBbCount = fillMistBillboardsInto(
      visible,
      500,
      tuned.radiusM,
      3.0,
      2,
      -1,
      MAX_MIST_BILLBOARDS,
      bbBuf,
    );
    expect(rimBbCount).toBeGreaterThanOrEqual(10);
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < rimBbCount; i++) {
      const z = bbBuf[i * MIST_BILLBOARD_INSTANCE_FLOATS + 2] ?? 0;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    expect(maxZ - minZ).toBeGreaterThan(2500);
  });

  it('evaluates physical 42° antisolar mist rainbow spectral ordering and daylight gating', () => {
    // Strictly zero when sunVis <= 0.15 (night/eclipse), sun below horizon, facing sun, or non-finite.
    expect(evaluateMistRainbowRgb(MIST_RAINBOW_COS_CENTER, MIST_RAINBOW_MIN_SUN_VIS, 0.5)).toEqual([
      0, 0, 0,
    ]);
    expect(evaluateMistRainbowRgb(MIST_RAINBOW_COS_CENTER, 0.9, 0.01)).toEqual([0, 0, 0]);
    expect(evaluateMistRainbowRgb(-0.5, 1.0, 0.5)).toEqual([0, 0, 0]);
    expect(evaluateMistRainbowRgb(MIST_RAINBOW_COS_OUTER - 0.01, 1.0, 0.5)).toEqual([0, 0, 0]);
    expect(evaluateMistRainbowRgb(MIST_RAINBOW_COS_INNER + 0.01, 1.0, 0.5)).toEqual([0, 0, 0]);
    expect(evaluateMistRainbowRgb(Number.NaN, 1.0, 0.5)).toEqual([0, 0, 0]);

    // Spectral dispersion across the 42° bow: outer (~42.5°) red -> mid (~41.4°) green -> inner (~40.3°) blue/violet.
    const outerRed = evaluateMistRainbowRgb(0.737, 1.0, 0.45);
    const midGreen = evaluateMistRainbowRgb(0.75, 1.0, 0.45);
    const innerViolet = evaluateMistRainbowRgb(0.763, 1.0, 0.45);
    expect(outerRed[0]).toBeGreaterThan(0.4);
    expect(outerRed[0]).toBeGreaterThan(outerRed[1]);
    expect(outerRed[1]).toBeGreaterThan(outerRed[2]);

    expect(midGreen[1]).toBeGreaterThan(0.4);
    expect(midGreen[1]).toBeGreaterThan(midGreen[0]);
    expect(midGreen[1]).toBeGreaterThan(midGreen[2]);

    expect(innerViolet[2]).toBeGreaterThan(0.35);
    expect(innerViolet[2]).toBeGreaterThan(innerViolet[1]);
  });
});
