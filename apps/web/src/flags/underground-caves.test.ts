import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import flag, {
  computeCaveAcousticCoupling,
  probeCaveEnclosure,
  UNDERGROUND_CAVES_FLAG,
} from './underground-caves.ts';

function sampleSpec(name = 'cavern-audio') {
  return buildRing(name, { ringClass: 'tuned' }).spec;
}

describe('underground-caves acoustic coupling and flag (#1111)', () => {
  it('registers under ?flags=underground-caves and returns zero acoustics above ground', () => {
    expect(flag.name).toBe(UNDERGROUND_CAVES_FLAG);
    const spec = sampleSpec('cavern-audio');

    const surface = computeCaveAcousticCoupling({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 15 },
      groundH: 10,
      probe: { enclosure: 0, ceilingCover: 0, wallCover: 0 },
    });
    expect(surface.depthBelowM).toBe(0);
    expect(surface.enclosure).toBe(0);
    expect(surface.caveDepth).toBe(0);
    expect(surface.dripActivity).toBe(0);
    expect(surface.caveGain).toBe(0);
    expect(surface.rt60EstS).toBe(0);
  });

  it('distinguishes open sky, walled canyon/trench, and enclosed cavern via probeCaveEnclosure', () => {
    const pos = { ts0: 0, s: 10, u: 0, h: 0 };

    // Open sky everywhere (negative SDF = open air)
    const open = probeCaveEnclosure(() => -10, pos);
    expect(open).toEqual({ enclosure: 0, ceilingCover: 0, wallCover: 0 });

    // Open canyon/trench: walls on ±s and ±u, but open sky overhead
    const canyon = probeCaveEnclosure(
      (_ts0, s, u, h) => (h > 0.5 ? -5 : Math.abs(s - 10) > 1 || Math.abs(u) > 1 ? 5 : -5),
      pos,
    );
    expect(canyon.ceilingCover).toBe(0);
    expect(canyon.wallCover).toBe(1);
    expect(canyon.enclosure).toBeCloseTo(0.2, 6);

    // Enclosed deep chamber: rock roof + all four walls solid
    const cavern = probeCaveEnclosure(() => 5, pos);
    expect(cavern.ceilingCover).toBe(1);
    expect(cavern.wallCover).toBe(1);
    expect(cavern.enclosure).toBe(1);

    // Non-finite position returns safe zeroes without throwing
    const badPos = probeCaveEnclosure(() => 5, {
      ts0: Number.NaN,
      s: 0,
      u: 0,
      h: Number.POSITIVE_INFINITY,
    });
    expect(badPos).toEqual({ enclosure: 0, ceilingCover: 0, wallCover: 0 });
  });

  it('scales CaveReverb caveDepth, dripActivity, caveGain, and RT60 monotonically with depth and edits', () => {
    const spec = sampleSpec('cavern-audio');
    const probe = { enclosure: 0.9, ceilingCover: 1, wallCover: 0.75 };

    const shallow = computeCaveAcousticCoupling({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 6 },
      groundH: 10,
      probe,
      editCount: 0,
    });
    const deep = computeCaveAcousticCoupling({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: -35 },
      groundH: 10,
      probe,
      editCount: 4,
    });

    expect(shallow.caveDepth).toBeGreaterThan(0.1);
    expect(deep.caveDepth).toBeGreaterThan(shallow.caveDepth);
    expect(deep.rt60EstS).toBeGreaterThan(shallow.rt60EstS);
    expect(deep.caveGain).toBeGreaterThan(shallow.caveGain);
    expect(deep.dripActivity).toBeGreaterThan(0);
  });

  it('silences CaveReverb cleanly on vacuum rings and guards NaN/Infinity inputs', () => {
    const base = sampleSpec('vacuum-cavern');
    const vacuum = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const vac = computeCaveAcousticCoupling({
      spec: vacuum,
      pos: { ts0: 0, s: 0, u: 0, h: -40 },
      groundH: 10,
      probe: { enclosure: 1, ceilingCover: 1, wallCover: 1 },
    });
    expect(vac.caveDepth).toBe(0);
    expect(vac.caveGain).toBe(0);
    expect(vac.rt60EstS).toBe(0);

    const nanState = computeCaveAcousticCoupling({
      spec: base,
      pos: { ts0: Number.NaN, s: 0, u: 0, h: Number.NaN },
      groundH: Number.POSITIVE_INFINITY,
      probe: {
        enclosure: Number.NaN,
        ceilingCover: Number.NEGATIVE_INFINITY,
        wallCover: Number.NaN,
      },
      editCount: Number.NaN,
    });
    expect(Number.isFinite(nanState.depthBelowM)).toBe(true);
    expect(Number.isFinite(nanState.enclosure)).toBe(true);
    expect(Number.isFinite(nanState.caveDepth)).toBe(true);
    expect(Number.isFinite(nanState.dripActivity)).toBe(true);
    expect(Number.isFinite(nanState.caveGain)).toBe(true);
    expect(Number.isFinite(nanState.rt60EstS)).toBe(true);
  });
});
