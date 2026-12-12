// Node tests for the frame light selection under ?flags=cylinder-light-sources: `cylinderSourcesLightFill` is `skyLightFill` byte for byte on any ring without sources (the whole frame uniform block too), and on a closed cylinder fills sunDir, sunColor and the light block from its sources; `frameLightAtInto` and the shadow pass's `frameStarAt` give what the frame's sunDir holds.
import { emptyViewState, LIGHT_BLOCK_FLOATS, type RingSpec, type ViewState } from '@arcward/core';
import {
  createLightSample,
  cylinderSourcesLightInto,
  LIGHT_KIND_CYLINDER_SOURCES,
  lightAtInto,
  sampleLightMirror,
} from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { FrameUniformWriter, type LightFill } from '../frame/uniforms.ts';
import { ShadowsPass } from '../shadows/pass.ts';
import { emptyStar, frameStarAt, starAt } from '../shadows/star.ts';
import {
  AXIAL_LAMP_RGB,
  CYLINDER_LAMP_TUBE_RADIUS,
  CYLINDER_LIGHT_SOURCES_FLAG,
} from './cylinder-sources.ts';
import { cylinderSourcesLightFill, frameLightAtInto, skyLightFill } from './light-compat.ts';
import { buildOneillCylinderRingSpec } from './oneill.ts';
import { skyPresetById, withLightKind } from './presets.ts';

const base = skyPresetById('orbital').spec;
const openRings: { label: string; ring: RingSpec }[] = [
  { label: 'great', ring: skyPresetById('great').spec },
  { label: 'orbital', ring: base },
  { label: 'artificial', ring: withLightKind(base, 'artificial') },
  // An open ring that carries a source list is still lit by its scheme (no end caps).
  { label: 'open with sources', ring: { ...base, lightSources: [] } },
];
// Window strips (sun through windows) and continuous land (an axial lamp).
const banded = buildOneillCylinderRingSpec(base, 'island-three-banded');
const continuous = buildOneillCylinderRingSpec(base, 'island-three');
// Windows and a lamp together (no preset has both), so colour and radius come from the split.
const mixed: RingSpec = {
  ...banded,
  lightSources: [...(banded.lightSources ?? []), ...(continuous.lightSources ?? [])],
};

type V4 = [number, number, number, number];

interface Filled {
  sunDir: V4;
  sunColor: V4;
  light: Float32Array;
  time: V4;
}

function fill(f: LightFill, ring: RingSpec, view: ViewState): Filled {
  const out: Filled = {
    sunDir: [0, 0, 0, 0],
    sunColor: [0, 0, 0, 0],
    light: new Float32Array(LIGHT_BLOCK_FLOATS),
    time: [0, 0, 0, 0],
  };
  f(ring, view, out.sunDir, out.sunColor, out.light, out.time);
  return out;
}

function viewAt(ring: RingSpec, sNorm: number, timeS: number): ViewState {
  return { ...emptyViewState(), ts0: 0, s: sNorm * ring.circumferenceM, u: 0, h: 2, timeS };
}

function sourceDay(ring: RingSpec): { dayLengthS: number; phase: number } {
  const src = ring.lightSources?.[0];
  if (!src) throw new Error('no sources');
  return src;
}

/** Game time at which the ring's first source is at day fraction `f`. */
function timeAt(ring: RingSpec, f: number): number {
  const { dayLengthS, phase } = sourceDay(ring);
  return (((f - phase) % 1) + 1) * dayLengthS;
}

describe('cylinderSourcesLightFill', () => {
  it('is skyLightFill byte for byte on every ring without sources, and so is the frame block', () => {
    for (const { label, ring } of openRings) {
      for (let i = 0; i < 24; i++) {
        const view = viewAt(ring, (i + 0.3) / 24, i * 3_917.5);
        const a = fill(skyLightFill, ring, view);
        const b = fill(cylinderSourcesLightFill, ring, view);
        expect(b, label).toEqual(a);
        const wa = new FrameUniformWriter();
        const wb = new FrameUniformWriter();
        wb.lightFill = cylinderSourcesLightFill;
        wa.lightFill = skyLightFill;
        const input = { view, ring, toCamera: Float64Array.of(0, 0, 0), width: 64, height: 32 };
        const da = wa.write({ ...input, frameIndex: i, exposure: 1 });
        const db = wb.write({ ...input, frameIndex: i, exposure: 1 });
        expect(new Uint8Array(db.buffer.slice(0)), label).toEqual(
          new Uint8Array(da.buffer.slice(0)),
        );
      }
    }
  });

  it('fills a window-lit cylinder from its sources: kind, sunDir at the camera, the star colour', () => {
    const sample = createLightSample();
    let lit = 0;
    for (const f of [0.3, 0.4, 0.5, 0.6, 0.7]) {
      for (let i = 0; i < 48; i++) {
        const sNorm = (i + 0.5) / 48;
        const timeS = timeAt(banded, f);
        const out = fill(cylinderSourcesLightFill, banded, viewAt(banded, sNorm, timeS));
        expect(out.light[0]).toBe(LIGHT_KIND_CYLINDER_SOURCES);
        cylinderSourcesLightInto(banded.lightSources ?? [], banded.radiusM, sNorm, timeS, sample);
        expect(out.sunDir[0]).toBeCloseTo(sample.sunDirLocal[0], 6);
        expect(out.sunDir[1]).toBe(0);
        expect(out.sunDir[2]).toBeCloseTo(sample.sunDirLocal[2], 6);
        expect(out.sunDir[3]).toBeCloseTo(sample.sunVisible, 6);
        expect(out.sunColor.slice(0, 3)).toEqual([...banded.star.colorRGB]);
        expect(out.sunColor[3]).toBeCloseTo(banded.star.angularRadiusRad, 9);
        // The block every shader reads gives the same light as the camera's sunDir.
        const block = sampleLightMirror(out.light, sNorm, 0, createLightSample());
        expect(Math.abs(block.sunVisible - out.sunDir[3])).toBeLessThan(2e-3);
        if (out.sunDir[3] > 0.5) lit++;
      }
    }
    expect(lit).toBeGreaterThan(0);
  });

  it('gives zero sun intensity at night inside a window-lit cylinder', () => {
    for (const f of [0, 0.1, 0.2, 0.8, 0.95]) {
      for (let i = 0; i < 24; i++) {
        const out = fill(
          cylinderSourcesLightFill,
          banded,
          viewAt(banded, (i + 0.5) / 24, timeAt(banded, f)),
        );
        expect(out.sunDir[3]).toBe(0);
      }
    }
  });

  it('fills a lamp-lit cylinder from overhead in the lamp colour, following the lamp cycle', () => {
    const noon = fill(
      cylinderSourcesLightFill,
      continuous,
      viewAt(continuous, 0.3, timeAt(continuous, 0.5)),
    );
    expect(noon.sunDir.slice(0, 3)).toEqual([0, 0, 1]);
    // The presets size the lamp to full daylight at the wall (decision 2026-12-11-cylinder-light-scenario-sources).
    expect(noon.sunDir[3]).toBeCloseTo(1, 12);
    expect(noon.sunColor).toEqual([...AXIAL_LAMP_RGB, CYLINDER_LAMP_TUBE_RADIUS]);
    const night = fill(
      cylinderSourcesLightFill,
      continuous,
      viewAt(continuous, 0.3, timeAt(continuous, 0)),
    );
    expect(night.sunDir[3]).toBe(0);
    // skyLightFill on the same ring lights it from the base scheme instead.
    const scheme = fill(skyLightFill, continuous, viewAt(continuous, 0.3, timeAt(continuous, 0.5)));
    expect(scheme.light[0]).not.toBe(LIGHT_KIND_CYLINDER_SOURCES);
  });
});

describe('frameLightAtInto and the shadow star', () => {
  it('is lightAtInto with the flag off, and the fill sunDir with it on', () => {
    const a = createLightSample();
    const b = createLightSample();
    for (const ring of [base, banded, continuous, mixed]) {
      for (const f of [0.2, 0.45, 0.6]) {
        const timeS = ring === base ? f * 86_400 : timeAt(ring, f);
        const view = viewAt(ring, 0.37, timeS);
        frameLightAtInto(ring, view.s, 0, timeS, a, false);
        lightAtInto(ring, view.s, 0, timeS, b);
        expect(a).toEqual(b);
        const filled = fill(cylinderSourcesLightFill, ring, view);
        frameLightAtInto(ring, view.s, 0, timeS, a, true);
        expect(a.sunDirLocal[0]).toBeCloseTo(filled.sunDir[0], 6);
        expect(a.sunDirLocal[2]).toBeCloseTo(filled.sunDir[2], 6);
        expect(a.sunVisible).toBeCloseTo(filled.sunDir[3], 6);
        // The shadow pass casts from the same light.
        const ctx = { ring, view } as Parameters<typeof starAt>[0];
        const star = frameStarAt(ctx, emptyStar(), true);
        expect(star.x).toBeCloseTo(filled.sunDir[0], 6);
        expect(star.z).toBeCloseTo(filled.sunDir[2], 6);
        expect(star.visible).toBeCloseTo(filled.sunDir[3], 6);
        expect(star.angularRadius).toBeCloseTo(filled.sunColor[3], 6);
        expect(frameStarAt(ctx, emptyStar(), false)).toEqual(starAt(ctx, emptyStar()));
      }
    }
  });

  it('ShadowsPass takes the flag from the Renderer hook', () => {
    const pass = new ShadowsPass();
    expect(pass.cylinderLightSources).toBe(false);
    pass.setRenderFlags(new Set([CYLINDER_LIGHT_SOURCES_FLAG]));
    expect(pass.cylinderLightSources).toBe(true);
    pass.setRenderFlags(new Set());
    expect(pass.cylinderLightSources).toBe(false);
  });
});
