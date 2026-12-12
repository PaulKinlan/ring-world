import { describe, expect, it } from 'vitest';
import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  type FrameUniformValues,
  LIGHT_BLOCK_FLOATS,
  writeFrameUniforms,
} from './frame-uniforms.ts';
import {
  copySeasonLook,
  createSeasonLook,
  NEUTRAL_SEASON_LOOK,
  SEASON_EXTRA_LANE,
  SEASON_LANE,
  SEASON_SNOW_LINE_SHIFT_MAX_M,
  type SeasonLook,
  sanitizeSeasonLook,
} from './season-look.ts';

const ID = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
function base(): FrameUniformValues {
  return {
    viewProj: ID,
    invViewProj: ID,
    originToCamera: [0, 0, 0, 0],
    ring: [1, 1, 1, 1],
    cameraRing: [0, 0, 0, 0],
    sunDir: [0, 0, 1, 1],
    sunColor: [1, 1, 1, 0.005],
    light: new Float32Array(LIGHT_BLOCK_FLOATS),
    viewport: [8, 8, 0.125, 0.125],
    time: [0, 0, 0, 1],
  };
}

describe('season look in the frame uniforms', () => {
  it('sits at the end of the block, 16-byte aligned, 140 floats in all', () => {
    expect(FRAME_UNIFORM_OFFSETS.season).toBe(132);
    expect(FRAME_UNIFORM_OFFSETS.seasonExtra).toBe(136);
    expect((FRAME_UNIFORM_OFFSETS.season * 4) % 16).toBe(0);
    expect((FRAME_UNIFORM_OFFSETS.seasonExtra * 4) % 16).toBe(0);
    expect(FRAME_UNIFORM_FLOATS).toBe(140);
    expect(FRAME_UNIFORMS_BYTES).toBe(560);
  });

  it('writes the neutral look when a writer leaves it out', () => {
    const out = new Float32Array(FRAME_UNIFORM_FLOATS).fill(-7);
    writeFrameUniforms(base(), out);
    const O = FRAME_UNIFORM_OFFSETS;
    expect([...out.subarray(O.season, O.season + 4)]).toEqual([1, 0, 0, 0]);
    expect([...out.subarray(O.seasonExtra, O.seasonExtra + 4)]).toEqual([0, 0, 1, 0]);
  });

  it('leaves every earlier float exactly as it was without a season', () => {
    const a = new Float32Array(FRAME_UNIFORM_FLOATS);
    const b = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(base(), a);
    writeFrameUniforms({ ...base(), season: NEUTRAL_SEASON_LOOK }, b);
    expect([...b]).toEqual([...a]);
  });

  it('writes each value to its lane', () => {
    const look: SeasonLook = {
      leaf: 0.25,
      turn: 0.5,
      snow: 0.75,
      dry: 0.125,
      bloom: 0.375,
      phaseSin: 0.6,
      phaseCos: 0.8,
      snowLineShiftM: -1200,
    };
    const out = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms({ ...base(), season: look }, out);
    const S = FRAME_UNIFORM_OFFSETS.season;
    const X = FRAME_UNIFORM_OFFSETS.seasonExtra;
    expect(out[S + SEASON_LANE.leaf]).toBe(0.25);
    expect(out[S + SEASON_LANE.turn]).toBe(0.5);
    expect(out[S + SEASON_LANE.snow]).toBe(0.75);
    expect(out[S + SEASON_LANE.dry]).toBe(0.125);
    expect(out[X + SEASON_EXTRA_LANE.bloom]).toBe(0.375);
    expect(out[X + SEASON_EXTRA_LANE.phaseSin]).toBeCloseTo(0.6, 6);
    expect(out[X + SEASON_EXTRA_LANE.phaseCos]).toBeCloseTo(0.8, 6);
    expect(out[X + SEASON_EXTRA_LANE.snowLineShiftM]).toBe(-1200);
  });
});

describe('sanitizeSeasonLook', () => {
  it('gives neutral for null, undefined and an empty object', () => {
    for (const input of [null, undefined, {}]) {
      expect(sanitizeSeasonLook(input, createSeasonLook())).toEqual(NEUTRAL_SEASON_LOOK);
    }
  });

  it('clamps every field to its range', () => {
    const out = sanitizeSeasonLook(
      {
        leaf: 2,
        turn: -1,
        snow: 9,
        dry: -0.5,
        bloom: 1.5,
        phaseSin: 0,
        phaseCos: 1,
        snowLineShiftM: -1e6,
      },
      createSeasonLook(),
    );
    expect(out).toEqual({
      leaf: 1,
      turn: 0,
      snow: 1,
      dry: 0,
      bloom: 1,
      phaseSin: 0,
      phaseCos: 1,
      snowLineShiftM: -SEASON_SNOW_LINE_SHIFT_MAX_M,
    });
    expect(sanitizeSeasonLook({ snowLineShiftM: 5000 }, out).snowLineShiftM).toBe(3000);
  });

  it('replaces non-finite values with neutral ones', () => {
    const out = sanitizeSeasonLook(
      {
        leaf: Number.NaN,
        turn: Number.POSITIVE_INFINITY,
        snow: Number.NEGATIVE_INFINITY,
        dry: Number.NaN,
        bloom: Number.NaN,
        phaseSin: Number.NaN,
        phaseCos: 0.5,
        snowLineShiftM: Number.NaN,
      },
      createSeasonLook(),
    );
    expect(out).toEqual(NEUTRAL_SEASON_LOOK);
  });

  it('puts the phase back on the unit circle', () => {
    const out = sanitizeSeasonLook({ phaseSin: 0.3, phaseCos: 0.4 }, createSeasonLook());
    expect(out.phaseSin).toBeCloseTo(0.6, 12);
    expect(out.phaseCos).toBeCloseTo(0.8, 12);
    const zero = sanitizeSeasonLook({ phaseSin: 0, phaseCos: 0 }, createSeasonLook());
    expect([zero.phaseSin, zero.phaseCos]).toEqual([0, 1]);
  });

  it('keeps a valid look unchanged and writes into the given object', () => {
    const look: SeasonLook = {
      leaf: 0.2,
      turn: 0.9,
      snow: 0.1,
      dry: 0.4,
      bloom: 0,
      phaseSin: -1,
      phaseCos: 0,
      snowLineShiftM: 800,
    };
    const out = createSeasonLook();
    expect(sanitizeSeasonLook(look, out)).toBe(out);
    expect(out).toEqual(look);
  });

  it('copySeasonLook copies all eight fields', () => {
    const src = sanitizeSeasonLook(
      { leaf: 0.3, snow: 0.6, phaseSin: 1, phaseCos: 0 },
      createSeasonLook(),
    );
    expect(copySeasonLook(src, createSeasonLook())).toEqual(src);
  });

  it('the neutral value cannot be changed by accident', () => {
    expect(Object.isFrozen(NEUTRAL_SEASON_LOOK)).toBe(true);
  });
});
