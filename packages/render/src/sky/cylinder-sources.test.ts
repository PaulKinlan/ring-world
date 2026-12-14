// Node tests for the sky passes' cylinder light-source packing and CPU light mapping (task cylinder-light-sources-shader).
import type { AxialLine, SunThroughWindows } from '@arcward/core';
import {
  axialLineIrradiance,
  sunThroughWindowsIrradiance,
  windowMirrorStateInto,
} from '@arcward/light';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_PRECOMPUTED_FLOATS,
  CYLINDER_SKY_NIGHT_FLOOR,
  CYLINDER_SOURCE_UNIFORM_FLOATS,
  CYLINDER_SOURCES_HERO,
  CYLINDER_SOURCES_LAPTOP,
  CYLINDER_SOURCES_SKY_WGSL,
  createCylinderSkyLight,
  cylinderSkyLightAt,
  cylinderSourcesModeFor,
  hasCylinderLightSources,
  packCylinderSourcePrecomputed,
  packCylinderSourceUniforms,
  reportCylinderSourcesOverCap,
} from './cylinder-sources.ts';
import { SKY_LIGHT_WGSL } from './light-compat.ts';
import { buildOneillCylinderRingSpec, ONEILL_CYLINDER_PRESETS } from './oneill.ts';
import { skyPresetById, withLightKind } from './presets.ts';

const DAY_S = 1_000;
const RADIUS_M = 3_200;
const windows: SunThroughWindows = {
  kind: 'sun-through-windows',
  bands: 6,
  dayLengthS: DAY_S,
  phase: 0,
  maxTiltRad: Math.PI / 4,
};
const lamp: AxialLine = {
  kind: 'axial-line',
  powerWPerM: CYLINDER_LAMP_DAYLIGHT_W_M2 * 2 * Math.PI * RADIUS_M,
  dayLengthS: DAY_S,
  phase: 0,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('packCylinderSourceUniforms', () => {
  it('packs one window and one lamp into three rows with times reduced to one day', () => {
    const out = new Float32Array(4 + CYLINDER_SOURCE_UNIFORM_FLOATS).fill(9);
    const dropped = packCylinderSourceUniforms([windows, lamp], RADIUS_M, 3.5 * DAY_S, out, 4);
    expect(dropped).toBe(0);
    expect([...out.slice(0, 4)]).toEqual([9, 9, 9, 9]);
    expect([...out.slice(4)]).toEqual([
      6,
      DAY_S,
      0,
      Math.fround(Math.PI / 4),
      Math.fround(lamp.powerWPerM),
      DAY_S,
      0,
      RADIUS_M,
      DAY_S / 2,
      DAY_S / 2,
      0,
      0,
    ]);
  });

  it('marks an absent kind with a zero strip count or zero power and a non-zero lamp day', () => {
    const out = new Float32Array(CYLINDER_SOURCE_UNIFORM_FLOATS);
    packCylinderSourceUniforms([lamp], RADIUS_M, 0, out, 0);
    expect(out[0]).toBe(0);
    packCylinderSourceUniforms([windows], RADIUS_M, 0, out, 0);
    expect(out[4]).toBe(0);
    expect(out[5]).toBe(1);
  });

  it('keeps the first source of each kind and counts the rest as over the cap', () => {
    const out = new Float32Array(CYLINDER_SOURCE_UNIFORM_FLOATS);
    const second: SunThroughWindows = { ...windows, bands: 4 };
    const dropped = packCylinderSourceUniforms([windows, second, lamp, lamp], RADIUS_M, 0, out, 0);
    expect(dropped).toBe(2);
    expect(out[0]).toBe(6);
  });

  it('reports an over-cap list once per ring spec through obs.error', () => {
    const spy = vi.spyOn(obs, 'error').mockImplementation(() => {});
    const ring = buildOneillCylinderRingSpec(skyPresetById('orbital').spec, 'rama');
    reportCylinderSourcesOverCap(ring, 0, 'sky');
    expect(spy).not.toHaveBeenCalled();
    reportCylinderSourcesOverCap(ring, 2, 'sky');
    reportCylinderSourcesOverCap(ring, 2, 'sky');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toMatchObject({
      kind: 'render.sky.cylinder-sources-over-cap',
      dropped: 2,
    });
  });
});

describe('cylinderSourcesModeFor', () => {
  const base = skyPresetById('orbital').spec;

  it('is 0 with the flag off, on the open ring and on a cap-less spec, whatever the quality', () => {
    const threeStrip = buildOneillCylinderRingSpec(base, 'rama');
    expect(cylinderSourcesModeFor(false, threeStrip, 'high')).toBe(0);
    expect(cylinderSourcesModeFor(true, base, 'high')).toBe(0);
    expect(cylinderSourcesModeFor(true, withLightKind(base, 'artificial'), 'low')).toBe(0);
    expect(hasCylinderLightSources(base)).toBe(false);
    expect(cylinderSourcesModeFor(true, { ...threeStrip, lightSources: [] }, 'high')).toBe(0);
  });

  it('is the hero tier on high and the laptop tier on low for every closed cylinder preset', () => {
    for (const id of Object.keys(
      ONEILL_CYLINDER_PRESETS,
    ) as (keyof typeof ONEILL_CYLINDER_PRESETS)[]) {
      const spec = buildOneillCylinderRingSpec(base, id);
      expect(cylinderSourcesModeFor(true, spec, 'high')).toBe(CYLINDER_SOURCES_HERO);
      expect(cylinderSourcesModeFor(true, spec, 'low')).toBe(CYLINDER_SOURCES_LAPTOP);
    }
  });
});

describe('cylinderSkyLightAt', () => {
  it('is dark with only the night floor when the mirrors are shut and the lamp is off', () => {
    const out = cylinderSkyLightAt([windows, lamp], RADIUS_M, 0.3, 0, createCylinderSkyLight());
    expect(out.sunVisible).toBe(0);
    expect(out.skyLight).toBeCloseTo(CYLINDER_SKY_NIGHT_FLOOR, 12);
    expect(out.warmth).toBe(0);
    // Straight down (CYLINDER_NIGHT_DIRECTION_SHARE): elevation-gated passes see night.
    expect(out.sunDirLocal).toEqual([0, 0, -1]);
  });

  it('lights at noon exactly the strip-model landing patches, straight down', () => {
    const noon = 0.5 * DAY_S;
    let lit = 0;
    for (let i = 0; i < 96; i++) {
      const sNorm = (i + 0.5) / 96;
      const out = cylinderSkyLightAt([windows], RADIUS_M, sNorm, noon, createCylinderSkyLight());
      const model = sunThroughWindowsIrradiance(windows, 2 * Math.PI * sNorm, noon);
      expect(out.sunVisible).toBeCloseTo(Math.min(model, 1), 12);
      expect(out.skyLight).toBeCloseTo(1, 12);
      if (out.sunVisible > 0.5) {
        lit++;
        expect(out.sunDirLocal[0]).toBeCloseTo(0, 12);
        expect(out.sunDirLocal[2]).toBeCloseTo(1, 12);
      }
    }
    // Three window strips each light one strip arc: half the circumference.
    expect(lit).toBe(48);
  });

  it('tilts the beam toward the spinward side before noon, by the mirror tilt', () => {
    const t = 0.375 * DAY_S;
    for (let i = 0; i < 96; i++) {
      const out = cylinderSkyLightAt(
        [windows],
        RADIUS_M,
        (i + 0.5) / 96,
        t,
        createCylinderSkyLight(),
      );
      if (out.sunVisible > 0.5) {
        // u = 0.25 of the lit half: tilt = (2u - 1) * maxTilt = -pi/8.
        expect(out.sunDirLocal[0]).toBeCloseTo(Math.sin(Math.PI / 8), 9);
        expect(out.sunDirLocal[2]).toBeCloseTo(Math.cos(Math.PI / 8), 9);
      }
    }
  });

  it('follows the lamp cycle uniformly around the wall, overhead, full at noon', () => {
    for (const f of [0, 0.28, 0.5, 0.9]) {
      const t = f * DAY_S;
      const level = Math.min(
        axialLineIrradiance(lamp, RADIUS_M, t) / CYLINDER_LAMP_DAYLIGHT_W_M2,
        1,
      );
      for (const sNorm of [0.1, 0.6]) {
        const out = cylinderSkyLightAt([lamp], RADIUS_M, sNorm, t, createCylinderSkyLight());
        expect(out.sunVisible).toBeCloseTo(level, 12);
        if (level > 0) {
          expect(Math.abs(out.sunDirLocal[0])).toBe(0);
          expect(out.sunDirLocal[2]).toBe(1);
        }
      }
    }
    expect(
      cylinderSkyLightAt([lamp], RADIUS_M, 0, 0.5 * DAY_S, createCylinderSkyLight()).sunVisible,
    ).toBeCloseTo(1, 9);
  });
});

describe('CYLINDER_SOURCES_SKY_WGSL', () => {
  it('carries the model mirror and keeps rows as separate vec4 parameters (Metal 3 safe)', () => {
    // The model mirror arrives through SKY_LIGHT_WGSL (lightWgsl), which every sky shader includes first.
    expect(SKY_LIGHT_WGSL).toContain('fn sunThroughWindowsIrradianceWgsl(');
    expect(SKY_LIGHT_WGSL).toContain('fn cylSourcesLight(');
    expect(CYLINDER_SOURCES_SKY_WGSL).not.toContain('fn sunThroughWindowsIrradianceWgsl(');
    expect(CYLINDER_SOURCES_SKY_WGSL).toContain('fn cylSkySurfaceLight(');
    expect(CYLINDER_SOURCES_SKY_WGSL).toContain('fn cylSkySurfaceLightPre(');
    expect(CYLINDER_SOURCES_SKY_WGSL).toContain('fn cylLampTube(');
    expect(CYLINDER_SOURCES_SKY_WGSL).not.toMatch(/array<vec4<f32>,\s*\d+>/);
  });

  it('packs frame-precomputed cylinder mirror, lamp, and band state without touching surrounding slots', () => {
    const out = new Float32Array(2 + CYLINDER_PRECOMPUTED_FLOATS + 2).fill(-7);
    const t = 0.375 * DAY_S;
    const cylLight = cylinderSkyLightAt(
      [windows, lamp],
      RADIUS_M,
      0.25,
      t,
      createCylinderSkyLight(),
    );
    const mirror = windowMirrorStateInto(windows, t, { tiltRad: 0, open: 0 });
    const expectedLamp = Math.min(
      axialLineIrradiance(lamp, RADIUS_M, t) / CYLINDER_LAMP_DAYLIGHT_W_M2,
      1,
    );
    packCylinderSourcePrecomputed([windows, lamp], RADIUS_M, 3, t, cylLight, out, 2);
    expect([out[0], out[1], out[10], out[11]]).toEqual([-7, -7, -7, -7]);
    expect(out[2]).toBeCloseTo(mirror.tiltRad, 6);
    expect(out[3]).toBeCloseTo(mirror.open, 6);
    expect(out[4]).toBeCloseTo(Math.sin(mirror.tiltRad), 6);
    expect(out[5]).toBeCloseTo(Math.cos(mirror.tiltRad), 6);
    expect(out[6]).toBeCloseTo(expectedLamp, 6);
    expect(out[7]).toBeCloseTo(cylLight.skyLight, 6);
    expect(out[8]).toBeCloseTo(cylLight.warmth, 6);
    expect(out[9]).toBeCloseTo(Math.tan(Math.PI / 6), 6);
  });
});
