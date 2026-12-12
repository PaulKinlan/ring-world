// The main-thread models that feed render passes through a bridge (arch-sunbeams, starwell-beams, rim-aurora, meteor-shower) follow a closed cylinder's own light sources with `?flags=cylinder-light-sources`, as the frame light does (log 2026-12-11-cylinder-light-sources-web-effects). Each fixture shifts the sources' clock half a day from the scheme's, so at the sources' night the scheme is at noon: a model that still read the scheme would come out lit.
import { floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { buildOneillCylinderRingSpec } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { computeArchSunbeamShafts } from '../arch-sunbeams/rays.ts';
import { buildMeteorRadiantSample, METEOR_DAYLIGHT_CUTOFF } from '../meteor-shower/radiant.ts';
import { computeRimAuroraActivity } from '../rim-aurora/activity.ts';
import { computeStarwellBeamField } from '../starwell-beams/shafts.ts';

const base = ringSpecFromName('amber-hollow', {}).spec;
const S_NORM = 0.37;

interface Fixture {
  readonly label: string;
  readonly ring: RingSpec;
  readonly pos: RingPos;
  /** Scheme noon at `pos`, and the sources' night (day fraction 0). */
  readonly sourceNightS: number;
  /** The sources' noon (day fraction 0.5). */
  readonly sourceNoonS: number;
}

/** `preset` built on `base` with every source's clock moved so that its day fraction 0 falls at the scheme's noon at `pos`. */
function fixture(label: string, preset: 'island-three-banded' | 'island-three'): Fixture {
  const built = buildOneillCylinderRingSpec(base, preset);
  const absS = S_NORM * built.circumferenceM;
  const schemeNoonS = timeForDayFraction(built, absS, 0.5);
  const sources = built.lightSources ?? [];
  const first = sources[0];
  if (first === undefined) throw new Error(`${preset} lists no light sources`);
  // A source's day fraction at time t is t / dayLengthS + phase (mod 1).
  const phase = floorMod(-schemeNoonS / first.dayLengthS, 1);
  const ring: RingSpec = { ...built, lightSources: sources.map((s) => ({ ...s, phase })) };
  return {
    label,
    ring,
    pos: fromAbsS(absS, ring.circumferenceM, 0, 45),
    sourceNightS: schemeNoonS,
    sourceNoonS: schemeNoonS + 0.5 * first.dayLengthS,
  };
}

const banded = fixture('window-lit (banded) cylinder', 'island-three-banded');
const lamp = fixture('lamp-lit cylinder', 'island-three');

describe('fixtures', () => {
  it('have air, sources, and the scheme at full daylight at the sources night', () => {
    for (const f of [banded, lamp]) {
      expect(f.ring.atmosphere.density).toBeGreaterThan(0.02);
      expect(f.ring.ends).toBe('caps');
      const sample = createLightSample();
      lightAtInto(f.ring, S_NORM * f.ring.circumferenceM, 0, f.sourceNightS, sample);
      expect(sample.sunVisible).toBeGreaterThan(0.9);
    }
  });
});

describe.each([banded, lamp])('$label at the sources night', (f) => {
  it('arch-sunbeams: no shafts with the flag, the scheme lit without it', () => {
    const on = computeArchSunbeamShafts(f.ring, f.pos, f.sourceNightS, true);
    expect(on.phaseLabel).toBe('FULL-ECLIPSE');
    expect(on.shafts).toHaveLength(0);
    expect(on.lighting.sunVisible).toBe(false);
    const off = computeArchSunbeamShafts(f.ring, f.pos, f.sourceNightS, false);
    expect(off.lighting.sunVisible).toBe(true);
    expect(off.shafts.length).toBeGreaterThan(0);
  });

  it('starwell-beams: bioluminescent vents with the flag, skylights without it', () => {
    const on = computeStarwellBeamField(f.ring, f.pos, f.sourceNightS, true);
    expect(on.modeLabel).toBe('BIOVENT');
    expect(computeStarwellBeamField(f.ring, f.pos, f.sourceNightS, false).modeLabel).toBe(
      'SKYLIGHT',
    );
  });

  it('rim-aurora: the night (eclipse) boost with the flag, none without it', () => {
    const on = computeRimAuroraActivity(f.ring, f.pos, f.sourceNightS, true);
    expect(on.phaseLabel).toBe('ECLIPSE');
    expect(on.activity.eclipseBoost).toBeGreaterThanOrEqual(0.3);
    expect(on.activity.skyLight).toBeLessThanOrEqual(0.03);
    expect(
      computeRimAuroraActivity(f.ring, f.pos, f.sourceNightS, false).activity.eclipseBoost,
    ).toBe(0);
  });

  it('meteor-shower: streaks in the dark with the flag, none in the scheme daylight', () => {
    const on = buildMeteorRadiantSample(f.ring, f.pos, f.sourceNightS, true);
    expect(on.daylight).toBe(0);
    expect(on.activeCount).toBeGreaterThan(0);
    const off = buildMeteorRadiantSample(f.ring, f.pos, f.sourceNightS, false);
    expect(off.daylight).toBeGreaterThan(METEOR_DAYLIGHT_CUTOFF);
    expect(off.activeCount).toBe(0);
  });
});

describe('lamp-lit cylinder at the lamp noon with the flag', () => {
  it('is lit in every model (the sources path is not always dark)', () => {
    const t = lamp.sourceNoonS;
    expect(computeArchSunbeamShafts(lamp.ring, lamp.pos, t, true).lighting.sunVisible).toBe(true);
    expect(computeStarwellBeamField(lamp.ring, lamp.pos, t, true).modeLabel).toBe('SKYLIGHT');
    expect(computeRimAuroraActivity(lamp.ring, lamp.pos, t, true).activity.eclipseBoost).toBe(0);
    const meteors = buildMeteorRadiantSample(lamp.ring, lamp.pos, t, true);
    expect(meteors.daylight).toBeGreaterThan(METEOR_DAYLIGHT_CUTOFF);
    expect(meteors.activeCount).toBe(0);
  });
});

describe('flag-off identity', () => {
  // On any ring that is not a closed cylinder with sources the flag selects the scheme, so the output is the same object graph with it on or off.
  const openRings: { label: string; ring: RingSpec }[] = [
    { label: 'amber-hollow', ring: base },
    {
      label: 'open ring carrying a source list',
      ring: { ...base, lightSources: lamp.ring.lightSources ?? [] },
    },
  ];
  it.each(openRings)('$label: every model is unchanged by the flag', ({ ring }) => {
    const pos = fromAbsS(S_NORM * ring.circumferenceM, ring.circumferenceM, 120, 45);
    for (const f of [0, 0.1, 0.25, 0.45, 0.5, 0.7, 0.9]) {
      const t = timeForDayFraction(ring, S_NORM * ring.circumferenceM, f);
      expect(computeArchSunbeamShafts(ring, pos, t, true)).toEqual(
        computeArchSunbeamShafts(ring, pos, t, false),
      );
      expect(computeStarwellBeamField(ring, pos, t, true)).toEqual(
        computeStarwellBeamField(ring, pos, t, false),
      );
      expect(computeRimAuroraActivity(ring, pos, t, true)).toEqual(
        computeRimAuroraActivity(ring, pos, t, false),
      );
      expect(buildMeteorRadiantSample(ring, pos, t, true)).toEqual(
        buildMeteorRadiantSample(ring, pos, t, false),
      );
    }
  });
});
