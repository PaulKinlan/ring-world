// Node tests for a closed cylinder's sources as the shared frame light: the per-point LightSample against the source model on a grid, the window beam direction against the chord geometry computed independently, night, the packed light block read back through the WGSL twin, that the scheme functions (`lightAtInto`, `lightUniforms`) ignore `lightSources` entirely, and the selection between the two (`frameLightAtInto`, `frameDayFractionAt`).
import {
  type AxialLine,
  type CylinderLightSource,
  floorMod,
  LIGHT_BLOCK_FLOATS,
  type RingSpec,
  type SunThroughWindows,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  axialLineIrradiance,
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_NIGHT_DIRECTION_SHARE,
  CYLINDER_SKY_NIGHT_FLOOR,
  createLightSample,
  cylinderSourceDayFraction,
  cylinderSourcesLightInto,
  cylinderSourcesUniforms,
  dayFractionAt,
  frameDayFractionAt,
  frameLightAtInto,
  frameTimeForDayFraction,
  hasCylinderLightSources,
  LIGHT_KIND_CYLINDER_SOURCES,
  lightAtInto,
  lightUniforms,
  sampleLightMirror,
  sunThroughWindowsIrradiance,
  timeForDayFraction,
  type WindowMirrorState,
  windowBeamCoverage,
  windowMirrorState,
  windowMirrorStateInto,
} from '../index.ts';

const DAY = 1000;
const RADIUS_M = 3200;
const TWO_PI = 2 * Math.PI;
const windows: SunThroughWindows = {
  kind: 'sun-through-windows',
  bands: 6,
  dayLengthS: DAY,
  phase: 0.125,
  maxTiltRad: Math.PI / 4,
};
const lamp: AxialLine = {
  kind: 'axial-line',
  powerWPerM: CYLINDER_LAMP_DAYLIGHT_W_M2 * TWO_PI * RADIUS_M,
  dayLengthS: DAY,
  phase: 0.125,
};
const THETA_STEPS = 96;
const TIME_STEPS = 64;

function* grid(): Generator<{ sNorm: number; timeS: number }> {
  for (let ti = 0; ti < TIME_STEPS; ti++) {
    const timeS = ((ti + 0.37) / TIME_STEPS) * DAY;
    for (let i = 0; i < THETA_STEPS; i++) yield { sNorm: (i + 0.5) / THETA_STEPS, timeS };
  }
}

describe('windowMirrorStateInto', () => {
  it('writes the same state as windowMirrorState into the caller scratch and returns it', () => {
    const scratch: WindowMirrorState = { tiltRad: 9, open: 9 };
    for (const f of [0, 0.2, 0.3, 0.375, 0.5, 0.62, 0.74, 0.9]) {
      const t = (f - windows.phase) * DAY;
      const out = windowMirrorStateInto(windows, t, scratch);
      expect(out).toBe(scratch);
      expect(out).toEqual(windowMirrorState(windows, t));
    }
  });
});

describe('cylinderSourcesLightInto', () => {
  it('gives a unit direction whose flat-floor light equals the window model on a grid', () => {
    const out = createLightSample();
    let lit = 0;
    for (const { sNorm, timeS } of grid()) {
      cylinderSourcesLightInto([windows], RADIUS_M, sNorm, timeS, out);
      const [x, y, z] = out.sunDirLocal;
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 12);
      expect(y).toBe(0);
      const model = sunThroughWindowsIrradiance(windows, TWO_PI * sNorm, timeS);
      // A flat floor (normal +z) receives sunVisible * dot(N, L): the model exactly while the
      // sources are lit; below the night share the direction sinks, so never more than the model.
      if (out.sunVisible >= CYLINDER_NIGHT_DIRECTION_SHARE) {
        expect(out.sunVisible * z).toBeCloseTo(model, 12);
      } else {
        expect(out.sunVisible * Math.max(z, 0)).toBeLessThanOrEqual(model + 1e-12);
      }
      expect(out.sunVisible).toBeGreaterThanOrEqual(0);
      expect(out.sunVisible).toBeLessThanOrEqual(1);
      if (model > 0.3) lit++;
    }
    expect(lit).toBeGreaterThan(0);
  });

  it('points the window beam along the chord from the lit window to the floor point', () => {
    const out = createLightSample();
    const state: WindowMirrorState = { tiltRad: 0, open: 0 };
    const stripArc = TWO_PI / windows.bands;
    let checked = 0;
    for (const { sNorm, timeS } of grid()) {
      cylinderSourcesLightInto([windows], RADIUS_M, sNorm, timeS, out);
      if (out.sunVisible < 0.5) continue;
      windowMirrorStateInto(windows, timeS, state);
      const theta = TWO_PI * sNorm;
      // The ray that lands here left the window at angle phi = theta - pi + 2 tilt (landing =
      // phi + pi - 2 tilt); it must start inside a window strip (odd strips are windows).
      const phi = theta - Math.PI + 2 * state.tiltRad;
      const strip = Math.floor((((phi % TWO_PI) + TWO_PI) % TWO_PI) / stripArc);
      expect(strip % 2).toBe(1);
      // Cross-section with the axis at the origin: floor point P, its spinward tangent T and up (toward the axis), and the window W, all at radius R.
      const px = RADIUS_M * Math.cos(theta);
      const py = RADIUS_M * Math.sin(theta);
      const wx = RADIUS_M * Math.cos(phi);
      const wy = RADIUS_M * Math.sin(phi);
      const len = Math.hypot(wx - px, wy - py);
      const dx = (wx - px) / len;
      const dy = (wy - py) / len;
      const along = dx * -Math.sin(theta) + dy * Math.cos(theta);
      const up = dx * -Math.cos(theta) + dy * -Math.sin(theta);
      // The beam is parallel to the chord from the window centre; points off the patch centre see the same direction (a parallel beam), so compare with the centre chord's direction.
      expect(out.sunDirLocal[0]).toBeCloseTo(along, 9);
      expect(out.sunDirLocal[2]).toBeCloseTo(up, 9);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('lights from overhead by the lamp model, uniformly round the wall', () => {
    const out = createLightSample();
    for (const { sNorm, timeS } of grid()) {
      cylinderSourcesLightInto([lamp], RADIUS_M, sNorm, timeS, out);
      const level = Math.min(
        axialLineIrradiance(lamp, RADIUS_M, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2,
        1,
      );
      // Overhead while lit; below the night share it sinks toward straight down (the lamp has
      // no lean, so it stays in the x-z plane on the spinward side).
      if (level >= CYLINDER_NIGHT_DIRECTION_SHARE) expect(out.sunDirLocal).toEqual([0, 0, 1]);
      else if (level === 0) expect(out.sunDirLocal).toEqual([0, 0, -1]);
      else expect(out.sunDirLocal[0]).toBeGreaterThanOrEqual(0);
      expect(Math.hypot(...out.sunDirLocal)).toBeCloseTo(1, 12);
      expect(out.sunVisible).toBeCloseTo(level, 12);
      expect(out.skyLight).toBeCloseTo(
        CYLINDER_SKY_NIGHT_FLOOR + (1 - CYLINDER_SKY_NIGHT_FLOOR) * level,
        12,
      );
    }
  });

  it('gives zero direct light, the night floor and a light from below the horizon at night', () => {
    const out = createLightSample();
    for (const f of [0, 0.1, 0.2, 0.25, 0.75, 0.8, 0.99]) {
      const timeS = (f - windows.phase + 1) * DAY;
      for (let i = 0; i < THETA_STEPS; i++) {
        cylinderSourcesLightInto([windows], RADIUS_M, (i + 0.5) / THETA_STEPS, timeS, out);
        expect(out.sunVisible).toBe(0);
        expect(out.skyLight).toBe(CYLINDER_SKY_NIGHT_FLOOR);
        // Straight down, so passes that read night from the light's elevation see night.
        expect(out.sunDirLocal).toEqual([0, 0, -1]);
      }
    }
  });

  it('adds a window and a lamp linearly for a flat floor', () => {
    const out = createLightSample();
    for (const { sNorm, timeS } of grid()) {
      cylinderSourcesLightInto([windows, lamp], RADIUS_M, sNorm, timeS, out);
      const sum =
        sunThroughWindowsIrradiance(windows, TWO_PI * sNorm, timeS) +
        Math.min(axialLineIrradiance(lamp, RADIUS_M, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2, 1);
      // Below the night share the direction sinks (never more light than the sum).
      if (sum < 0.7 && out.sunVisible >= CYLINDER_NIGHT_DIRECTION_SHARE) {
        expect(out.sunVisible * out.sunDirLocal[2]).toBeCloseTo(sum, 12);
      } else if (sum < 0.7) {
        expect(out.sunVisible * Math.max(out.sunDirLocal[2], 0)).toBeLessThanOrEqual(sum + 1e-12);
      }
    }
  });
});

describe('the light direction at the sources night', () => {
  /** Game time at which `src` is at day fraction `f`. */
  const at = (src: CylinderLightSource, f: number): number =>
    floorMod(f - src.phase, 1) * src.dayLengthS;

  it('points below the horizon with no direct light when the mirrors are shut or the lamp is off', () => {
    const out = createLightSample();
    const block = new Float32Array(LIGHT_BLOCK_FLOATS);
    const gpu = createLightSample();
    // A banded (window) cylinder and a lamp-lit one; both clocks share one night here.
    for (const sources of [[windows], [lamp], [windows, lamp]]) {
      for (const f of [0, 0.05, 0.1, 0.9, 0.95]) {
        const timeS = at(sources[0] as CylinderLightSource, f);
        cylinderSourcesUniforms(sources, RADIUS_M, timeS, block);
        for (let i = 0; i < THETA_STEPS; i++) {
          const sNorm = (i + 0.5) / THETA_STEPS;
          cylinderSourcesLightInto(sources, RADIUS_M, sNorm, timeS, out);
          expect(out.sunVisible, `f=${f}`).toBe(0);
          expect(out.sunDirLocal, `f=${f}`).toEqual([0, 0, -1]);
          expect(out.skyLight).toBe(CYLINDER_SKY_NIGHT_FLOOR);
          // The packed block read the shader's way agrees.
          sampleLightMirror(block, sNorm, 0, gpu);
          expect(gpu.sunVisible).toBe(0);
          expect(gpu.sunDirLocal).toEqual([0, 0, -1]);
        }
      }
    }
  });

  it('leaves the lit direction exactly V / |V| at and above the night share, at the sources day', () => {
    const out = createLightSample();
    for (const sources of [[windows], [lamp], [windows, lamp]]) {
      let lit = 0;
      for (const { sNorm, timeS } of grid()) {
        cylinderSourcesLightInto(sources, RADIUS_M, sNorm, timeS, out);
        // The source vector, recomputed from the models: the flat-floor light is its z part.
        let vx = 0;
        let vz = 0;
        for (const s of sources) {
          if (s.kind === 'sun-through-windows') {
            const st = windowMirrorState(s, timeS);
            const cov = windowBeamCoverage(s, st, TWO_PI * sNorm);
            vx -= Math.sin(st.tiltRad) * cov;
            vz += Math.cos(st.tiltRad) * cov;
          } else {
            vz += Math.min(
              axialLineIrradiance(s, RADIUS_M, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2,
              1,
            );
          }
        }
        const len = Math.hypot(vx, vz);
        if (len < CYLINDER_NIGHT_DIRECTION_SHARE) continue;
        lit++;
        expect(out.sunDirLocal[0]).toBeCloseTo(vx / len, 12);
        expect(out.sunDirLocal[2]).toBeCloseTo(vz / len, 12);
        expect(out.sunVisible).toBeCloseTo(Math.min(len, 1), 12);
      }
      expect(lit).toBeGreaterThan(0);
    }
  });

  it('sinks continuously from the lit direction to straight down as the strength goes to 0', () => {
    const out = createLightSample();
    // The lamp's ramps cross the night share at dawn and dusk.
    let prev: [number, number, number] | undefined;
    let below = 0;
    const steps = 40_000;
    for (let k = 0; k <= steps; k++) {
      const timeS = (k / steps) * DAY;
      cylinderSourcesLightInto([lamp], RADIUS_M, 0.3, timeS, out);
      const d = out.sunDirLocal;
      expect(Math.hypot(...d)).toBeCloseTo(1, 12);
      if (out.sunVisible > 0 && out.sunVisible < CYLINDER_NIGHT_DIRECTION_SHARE) below++;
      if (out.sunVisible === 0) expect(d).toEqual([0, 0, -1]);
      // No jump: one step of the lamp ramp turns the direction by a small angle.
      if (prev !== undefined) {
        expect(Math.hypot(d[0] - prev[0], d[2] - prev[2])).toBeLessThan(0.05);
      }
      prev = [d[0], d[1], d[2]];
    }
    expect(below).toBeGreaterThan(2);
  });
});

describe('cylinderSourcesUniforms', () => {
  it('packs the cylinder-sources kind, no star edge and the night floor, then the source rows', () => {
    const out = new Float32Array(LIGHT_BLOCK_FLOATS).fill(7);
    expect(cylinderSourcesUniforms([windows, lamp], RADIUS_M, 3.5 * DAY, out)).toBe(0);
    expect([...out.slice(0, 4)]).toEqual([
      LIGHT_KIND_CYLINDER_SOURCES,
      0,
      0,
      Math.fround(CYLINDER_SKY_NIGHT_FLOOR),
    ]);
    expect(out[4]).toBe(windows.bands);
    expect(out[8]).toBe(Math.fround(lamp.powerWPerM));
    expect(out[11]).toBe(RADIUS_M);
    expect(out[12]).toBe(DAY / 2);
  });

  it('reads back through the shader twin as cylinderSourcesLightInto, windows and lamp, days in', () => {
    const block = new Float32Array(LIGHT_BLOCK_FLOATS);
    const cpu = createLightSample();
    const gpu = createLightSample();
    for (const sources of [[windows], [lamp], [windows, lamp]]) {
      for (const { sNorm, timeS: t } of grid()) {
        const timeS = 41 * DAY + t;
        cylinderSourcesUniforms(sources, RADIUS_M, timeS, block);
        cylinderSourcesLightInto(sources, RADIUS_M, sNorm, timeS, cpu);
        sampleLightMirror(block, sNorm, 0, gpu);
        expect(Math.abs(gpu.sunVisible - cpu.sunVisible)).toBeLessThan(2e-3);
        expect(Math.abs(gpu.skyLight - cpu.skyLight)).toBeLessThan(2e-3);
        expect(Math.abs(gpu.sunDirLocal[0] - cpu.sunDirLocal[0])).toBeLessThan(2e-3);
        expect(Math.abs(gpu.sunDirLocal[2] - cpu.sunDirLocal[2])).toBeLessThan(2e-3);
      }
    }
  });
});

describe('the scheme functions with light sources on the spec', () => {
  it('lightAtInto and lightUniforms give exactly the bytes they give without sources', () => {
    for (const id of ['great', 'orbital', 'small']) {
      const overrides = presets[id];
      if (!overrides) throw new Error(`missing preset "${id}"`);
      const base = ringSpecFromName('amber-hollow', overrides).spec;
      const withSources: RingSpec = { ...base, lightSources: [windows, lamp] };
      const a = new Float32Array(LIGHT_BLOCK_FLOATS);
      const b = new Float32Array(LIGHT_BLOCK_FLOATS);
      const sa = createLightSample();
      const sb = createLightSample();
      for (const { sNorm, timeS } of grid()) {
        lightUniforms(base, timeS, a);
        lightUniforms(withSources, timeS, b);
        expect(b).toEqual(a);
        lightAtInto(base, sNorm * base.circumferenceM, 0, timeS, sa);
        lightAtInto(withSources, sNorm * base.circumferenceM, 0, timeS, sb);
        expect(sb).toEqual(sa);
      }
    }
  });
});

describe('the frame light selection', () => {
  const open = ringSpecFromName('amber-hollow', {}).spec;
  const closed: RingSpec = { ...open, ends: 'caps', lightSources: [lamp, windows] };

  it('selects the sources only on a closed cylinder that lists them', () => {
    expect(hasCylinderLightSources(closed)).toBe(true);
    expect(hasCylinderLightSources({ ...closed, lightSources: [] })).toBe(false);
    expect(hasCylinderLightSources({ ...closed, lightSources: undefined })).toBe(false);
    expect(hasCylinderLightSources({ ...open, lightSources: [lamp] })).toBe(false);
  });

  it('frameLightAtInto is the sources with the flag on a closed cylinder, the scheme otherwise', () => {
    const got = createLightSample();
    const want = createLightSample();
    for (const { sNorm, timeS } of grid()) {
      // Three turns on: the selection wraps the position onto the circumference.
      const absS = (sNorm + 3) * closed.circumferenceM;
      const wrapped = floorMod(absS, closed.circumferenceM) / closed.circumferenceM;
      expect(wrapped).toBeCloseTo(sNorm, 9);
      frameLightAtInto(closed, absS, 0, timeS, got, true);
      cylinderSourcesLightInto([lamp, windows], closed.radiusM, wrapped, timeS, want);
      expect(got).toEqual(want);
      frameLightAtInto(closed, absS, 0, timeS, got, false);
      lightAtInto(closed, absS, 0, timeS, want);
      expect(got).toEqual(want);
      const ring: RingSpec = { ...open, lightSources: [lamp] };
      frameLightAtInto(ring, absS, 0, timeS, got, true);
      lightAtInto(ring, absS, 0, timeS, want);
      expect(got).toEqual(want);
    }
  });

  it('frameDayFractionAt runs on the first window source, else the first lamp, with the flag', () => {
    const lampFirst: AxialLine = { ...lamp, phase: 0.6, dayLengthS: 700 };
    const both: RingSpec = { ...closed, lightSources: [lampFirst, windows] };
    const lampOnly: RingSpec = { ...closed, lightSources: [lampFirst] };
    for (const [ring, source] of [
      [both, windows],
      [lampOnly, lampFirst],
    ] as const) {
      for (const f of [-0.25, 0.5, 1.25]) {
        const t = frameTimeForDayFraction(ring, 1234, f, true);
        expect(t).toBeCloseTo(floorMod(f - source.phase, 1) * source.dayLengthS, 10);
        expect(frameDayFractionAt(ring, 1234, t, true)).toBeCloseTo(floorMod(f, 1), 10);
      }
    }
    expect(frameTimeForDayFraction(both, 1234, 0.5, false)).toBe(
      timeForDayFraction(both, 1234, 0.5),
    );
    expect(frameTimeForDayFraction(open, 1234, 0.5, true)).toBe(
      timeForDayFraction(open, 1234, 0.5),
    );
    for (const { sNorm, timeS } of grid()) {
      const absS = sNorm * closed.circumferenceM;
      expect(frameDayFractionAt(both, absS, timeS, true)).toBe(
        cylinderSourceDayFraction(windows, timeS),
      );
      expect(frameDayFractionAt(lampOnly, absS, timeS, true)).toBe(
        cylinderSourceDayFraction(lampFirst, timeS),
      );
      expect(frameDayFractionAt(both, absS, timeS, false)).toBe(dayFractionAt(both, absS, timeS));
      expect(frameDayFractionAt({ ...open, lightSources: [lampFirst] }, absS, timeS, true)).toBe(
        dayFractionAt(open, absS, timeS),
      );
    }
  });

  it('cylinderSourceDayFraction is 0.5 when the source is brightest', () => {
    // The lamp peaks where -cos(2 pi f) is 1; the window mirror is fully open at mid-day.
    const noonS = (0.5 - lamp.phase) * DAY;
    expect(cylinderSourceDayFraction(lamp, noonS)).toBeCloseTo(0.5, 12);
    expect(windowMirrorState(windows, noonS).open).toBe(1);
  });
});
