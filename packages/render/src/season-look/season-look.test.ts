// Node tests for the season look in the renderer (#5207): the setter, the uniform bytes, the
// CPU mirrors at neutral and the preview channel.
import {
  createSeasonLook,
  emptyViewState,
  NEUTRAL_SEASON_LOOK,
  FRAME_UNIFORM_OFFSETS as O,
  type RingSpec,
  type SeasonLook,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { Renderer } from '../frame/renderer.ts';
import { FrameUniformWriter, type UniformInputs } from '../frame/uniforms.ts';
import { blendSeasonLook, seasonLookChannel } from '../season-preview/channel.ts';
import { SeasonPreview } from '../season-preview/preview.ts';
import {
  seasonBloomCpu,
  seasonDryTintCpu,
  seasonLeafCpu,
  seasonPhaseCpu,
  seasonSnowLineMCpu,
  seasonSnowOnFlatCpu,
  seasonTurnTintCpu,
} from './cpu.ts';
import { SEASON_LOOK_WGSL } from './wgsl.ts';

const ring = {
  radiusM: 1e6,
  widthM: 5e4,
  circumferenceM: 2 * Math.PI * 1e6,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.9, 0.8], angularRadiusRad: 0.01 },
} as unknown as RingSpec;

function inputs(extra: Partial<UniformInputs> = {}): UniformInputs {
  return {
    view: { ...emptyViewState(), ts0: 0, s: 32, u: 4, h: 1.7, timeS: 12 },
    ring,
    toCamera: Float64Array.of(5, 6, 7),
    width: 200,
    height: 100,
    frameIndex: 3,
    exposure: 2,
    ...extra,
  };
}

const AUTUMN: SeasonLook = {
  leaf: 0.4,
  turn: 0.8,
  snow: 0.3,
  dry: 0.5,
  bloom: 0.1,
  phaseSin: -0.6,
  phaseCos: -0.8,
  snowLineShiftM: -900,
};

function makeRenderer(): Renderer {
  return new Renderer({
    canvas: {} as unknown as HTMLCanvasElement,
    flags: new Set(),
    quality: 'low',
    passes: [],
  });
}

describe('season look uniforms', () => {
  it('writes exactly the bytes of a frame without a season when the look is neutral', () => {
    const a = new FrameUniformWriter().write(inputs()).slice();
    const b = new FrameUniformWriter().write(inputs({ season: NEUTRAL_SEASON_LOOK })).slice();
    expect([...b]).toEqual([...a]);
    expect([...a.subarray(O.season, O.season + 4)]).toEqual([1, 0, 0, 0]);
    expect([...a.subarray(O.seasonExtra, O.seasonExtra + 4)]).toEqual([0, 0, 1, 0]);
  });

  it('writes a given look into season and seasonExtra and nowhere else', () => {
    const base = new FrameUniformWriter().write(inputs()).slice();
    const d = new FrameUniformWriter().write(inputs({ season: AUTUMN }));
    expect([...d.subarray(O.season, O.season + 4)]).toEqual([0.4, 0.8, 0.3, 0.5].map(Math.fround));
    expect([...d.subarray(O.seasonExtra, O.seasonExtra + 4)]).toEqual(
      [0.1, -0.6, -0.8, -900].map(Math.fround),
    );
    expect([...d.subarray(0, O.season)]).toEqual([...base.subarray(0, O.season)]);
  });
});

describe('Renderer.setSeasonLook', () => {
  it('starts neutral, sanitises what it is given, and goes back to neutral on null', () => {
    const r = makeRenderer();
    expect(r.seasonLook).toEqual(NEUTRAL_SEASON_LOOK);
    r.setSeasonLook(AUTUMN);
    expect(r.seasonLook.leaf).toBe(0.4);
    expect(r.seasonLook.snowLineShiftM).toBe(-900);
    r.setSeasonLook({ ...AUTUMN, leaf: Number.NaN, snow: 7, snowLineShiftM: -1e9 });
    expect(r.seasonLook.leaf).toBe(1);
    expect(r.seasonLook.snow).toBe(1);
    expect(r.seasonLook.snowLineShiftM).toBe(-3000);
    r.setSeasonLook(null);
    expect(r.seasonLook).toEqual(NEUTRAL_SEASON_LOOK);
  });

  it('keeps one object: the setter allocates nothing', () => {
    const r = makeRenderer();
    const held = r.seasonLook;
    r.setSeasonLook(AUTUMN);
    expect(r.seasonLook).toBe(held);
  });
});

describe('season look helpers (CPU mirrors)', () => {
  const green = [0.1, 0.45, 0.08] as const;
  const autumn = [0.78, 0.36, 0.06] as const;

  it('return today’s value exactly at neutral', () => {
    const n = NEUTRAL_SEASON_LOOK;
    expect(seasonLeafCpu(n)).toBe(1);
    expect(seasonTurnTintCpu(n, green, autumn)).toEqual([...green]);
    expect(seasonDryTintCpu(n, green)).toEqual([...green]);
    for (const up of [-1, 0, 0.8, 1]) {
      for (const slope of [0, 0.3, 1]) expect(seasonSnowOnFlatCpu(n, up, slope)).toBe(0);
    }
    expect(seasonSnowLineMCpu(n, 2400)).toBe(2400);
    expect(seasonBloomCpu(n)).toBe(0);
    expect(seasonPhaseCpu(n)).toEqual([0, 1]);
  });

  it('turn reaches the autumn colour, dry keeps brightness, snow stays off cliffs', () => {
    const full = { ...NEUTRAL_SEASON_LOOK, turn: 1, dry: 1, snow: 1 };
    expect(seasonTurnTintCpu(full, green, autumn)).toEqual([...autumn]);
    const luma = (c: readonly number[]) =>
      (c[0] as number) * 0.2126 + (c[1] as number) * 0.7152 + (c[2] as number) * 0.0722;
    const dry = seasonDryTintCpu(full, green);
    expect(luma(dry)).toBeCloseTo(luma(green), 9);
    expect(dry[0]).toBeGreaterThan(green[0]); // toward straw: redder
    expect(seasonSnowOnFlatCpu(full, 1, 0)).toBe(1);
    expect(seasonSnowOnFlatCpu(full, 0.5, 0.9)).toBe(0);
    expect(seasonSnowOnFlatCpu(full, 1, 0.8)).toBe(0);
  });

  it('names only the frame uniform fields that exist', () => {
    for (const m of SEASON_LOOK_WGSL.matchAll(/frame\.(\w+)/g)) {
      expect(['season', 'seasonExtra']).toContain(m[1]);
    }
  });
});

describe('season look channel', () => {
  it('blends numbers straight and the phase the short way round the circle', () => {
    const a = {
      ...NEUTRAL_SEASON_LOOK,
      leaf: 1,
      phaseSin: Math.sin(-0.2),
      phaseCos: Math.cos(-0.2),
    };
    const b = { ...NEUTRAL_SEASON_LOOK, leaf: 0, phaseSin: Math.sin(0.2), phaseCos: Math.cos(0.2) };
    const out = blendSeasonLook(a, b, 0.5, createSeasonLook());
    expect(out.leaf).toBeCloseTo(0.5, 12);
    expect(out.phaseSin).toBeCloseTo(0, 12);
    expect(out.phaseCos).toBeCloseTo(1, 12);
    // Across the back of the circle: from just below pi to just above -pi stays near pi.
    const c = { ...a, phaseSin: Math.sin(3), phaseCos: Math.cos(3) };
    const d = { ...a, phaseSin: Math.sin(-3), phaseCos: Math.cos(-3) };
    const back = blendSeasonLook(c, d, 0.5, createSeasonLook());
    expect(back.phaseCos).toBeCloseTo(-1, 9);
  });

  it('holds normal pushes during a preview and gives the latest back on leave', () => {
    const r = makeRenderer();
    const days: Record<number, SeasonLook> = {
      0: { ...NEUTRAL_SEASON_LOOK },
      180: { ...AUTUMN },
    };
    const ch = seasonLookChannel(r, (d) => days[d]);
    r.setSeasonLook({ ...NEUTRAL_SEASON_LOOK, leaf: 0.9 }); // a normal push before the preview
    expect(r.seasonLook.leaf).toBe(0.9);
    const preview = new SeasonPreview({ daysPerYear: 360, channels: [ch] });
    preview.prepare(180);
    for (let i = 0; i < 4 && preview.pump(); i++);
    preview.show(180, 180, 0);
    expect(r.seasonLook.turn).toBeCloseTo(0.8, 12);
    r.setSeasonLook({ ...NEUTRAL_SEASON_LOOK, leaf: 0.7 }); // held back while previewing
    expect(r.seasonLook.turn).toBeCloseTo(0.8, 12);
    preview.leave();
    expect(ch.holding).toBe(false);
    expect(r.seasonLook.leaf).toBe(0.7);
    expect(r.seasonLook.turn).toBe(0);
    preview.destroy();
    ch.dispose();
  });
});
