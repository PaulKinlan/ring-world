// The transit-ride shadow flicker follows a closed cylinder's own light sources with `?flags=cylinder-light-sources`, as the frame light does (log 2026-12-11-cylinder-light-sources-transit-flicker). Each fixture moves its source's clock half a day from the scheme's, so at the sources' night the scheme is at noon at the test point: a sampler still reading the scheme would come out lit with a band phase of one half.
import {
  type AxialLine,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  type SunThroughWindows,
} from '@arcward/core';
import {
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_LIGHT_SOURCES_FLAG,
  createLightSample,
  cylinderSourceDayFraction,
  lightAtInto,
  timeForDayFraction,
} from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  discoverTransitStation,
  getTransitState,
  sampleShadowFlickerInto,
  setTransitNetworkSource,
  startTransitRide,
  stepTransit,
  TRANSIT_FLAG,
  type TransitFlickerSample,
  type TransitNetworkSource,
  type TransitStation,
} from './index.ts';

const base = ringSpecFromName('amber-hollow', {}).spec;
const S_NORM = 0.37;
const ABS_S = S_NORM * base.circumferenceM;
const DAY_S = 1800;
/** Scheme noon at `ABS_S`: the sources' night in every fixture. */
const SCHEME_NOON_S = timeForDayFraction(base, ABS_S, 0.5);
/** Source phase that puts a source's day fraction 0 at `SCHEME_NOON_S`. */
const PHASE = floorMod(-SCHEME_NOON_S / DAY_S, 1);
const SOURCE_NOON_S = SCHEME_NOON_S + 0.5 * DAY_S;

const windows: SunThroughWindows = {
  kind: 'sun-through-windows',
  bands: 6,
  dayLengthS: DAY_S,
  phase: PHASE,
  maxTiltRad: Math.PI / 4,
};
const lamp: AxialLine = {
  kind: 'axial-line',
  powerWPerM: CYLINDER_LAMP_DAYLIGHT_W_M2 * 2 * Math.PI * base.radiusM,
  dayLengthS: DAY_S,
  phase: PHASE,
};

function closed(source: SunThroughWindows | AxialLine): RingSpec {
  return { ...base, ends: 'caps', lightSources: [source] };
}

const fixtures = [
  { label: 'window-lit (banded) cylinder', ring: closed(windows), source: windows },
  { label: 'lamp-lit cylinder', ring: closed(lamp), source: lamp },
] as const;

function scratch(): TransitFlickerSample {
  return {
    sunVisible: -1,
    dayNightTransitionsPerS: -1,
    flickerHz: -1,
    bandPhase: -1,
    safePulseGain: -1,
    epilepsySafeClamped: true,
  };
}

function flickerAt(
  ring: RingSpec,
  absS: number,
  timeS: number,
  speedMps: number,
  flag: boolean,
): TransitFlickerSample {
  return sampleShadowFlickerInto(ring, absS, 0, timeS, speedMps, 0, false, flag, scratch());
}

describe('fixtures', () => {
  it('have the scheme at full daylight at the sources night', () => {
    for (const { ring } of fixtures) {
      const sample = createLightSample();
      lightAtInto(ring, ABS_S, 0, SCHEME_NOON_S, sample);
      expect(sample.sunVisible).toBeGreaterThan(0.9);
      expect(ring.ends).toBe('caps');
    }
  });
});

describe.each(fixtures)('$label at the sources night', ({ ring, source }) => {
  it('is dark on the source clock with the flag and the scheme day without it', () => {
    const on = flickerAt(ring, ABS_S, SCHEME_NOON_S, 5000, true);
    expect(on.sunVisible).toBe(0);
    expect(on.bandPhase).toBe(cylinderSourceDayFraction(source, SCHEME_NOON_S) % 1);
    expect(Math.min(on.bandPhase, 1 - on.bandPhase)).toBeLessThan(1e-6);
    // Dark on both probes too, so nothing crosses a terminator.
    expect(on.dayNightTransitionsPerS).toBe(0);
    const off = flickerAt(ring, ABS_S, SCHEME_NOON_S, 5000, false);
    expect(off.sunVisible).toBeGreaterThan(0.9);
    expect(off.bandPhase).toBeCloseTo(0.5, 6);
  });
});

describe('lamp-lit cylinder at the lamp noon with the flag', () => {
  it('is lit, with the band phase at the lamp noon (the sources path is not always dark)', () => {
    const on = flickerAt(closed(lamp), ABS_S, SOURCE_NOON_S, 5000, true);
    expect(on.sunVisible).toBe(1);
    expect(on.bandPhase).toBeCloseTo(0.5, 9);
  });
});

describe('closed cylinder on a shadow-square base at the sources night', () => {
  // The base's plates are not drawn under the sources, so their crossing cadence must not set the flicker either.
  const squares = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
  const absS = S_NORM * squares.circumferenceM;
  const noonS = timeForDayFraction(squares, absS, 0.5);
  const ring: RingSpec = {
    ...squares,
    ends: 'caps',
    lightSources: [{ ...lamp, phase: floorMod(-noonS / DAY_S, 1) }],
  };
  const speed = squares.circumferenceM * 0.25;

  it('has plates that flicker the scheme sample', () => {
    expect(squares.light.kind).toBe('squares');
    const plain = flickerAt(squares, absS, noonS, speed, false);
    expect(plain.sunVisible).toBeGreaterThan(0.9);
    expect(plain.flickerHz).toBeGreaterThan(0);
  });

  it('has no crossings with the flag, and the plain plate cadence without it', () => {
    const on = flickerAt(ring, absS, noonS, speed, true);
    expect(on.sunVisible).toBe(0);
    expect(on.dayNightTransitionsPerS).toBe(0);
    expect(on.flickerHz).toBe(0);
    expect(on.epilepsySafeClamped).toBe(false);
    expect(flickerAt(ring, absS, noonS, speed, false)).toEqual(
      flickerAt(squares, absS, noonS, speed, false),
    );
  });
});

describe('flag-off identity', () => {
  // With the flag off every ring reads its scheme, and with it on a ring that is not a closed cylinder with sources does too, so the whole sample is the one the scheme gives.
  const rings: { label: string; ring: RingSpec }[] = [
    { label: 'amber-hollow', ring: base },
    { label: 'open ring carrying a source list', ring: { ...base, lightSources: [windows, lamp] } },
    { label: 'closed cylinder without sources', ring: { ...base, ends: 'caps' } },
  ];
  it.each(rings)('$label: the flag changes nothing', ({ ring }) => {
    for (const f of [0, 0.1, 0.25, 0.45, 0.5, 0.7, 0.9]) {
      const t = timeForDayFraction(ring, ABS_S, f);
      for (const speed of [0, 900, 250_000]) {
        expect(flickerAt(ring, ABS_S, t, speed, true)).toEqual(
          flickerAt(base, ABS_S, t, speed, false),
        );
      }
    }
  });

  it('a closed cylinder with sources and the flag off is the scheme sample', () => {
    for (const { ring } of fixtures) {
      for (const f of [0, 0.25, 0.5, 0.75]) {
        const t = timeForDayFraction(ring, ABS_S, f);
        expect(flickerAt(ring, ABS_S, t, 5000, false)).toEqual(
          flickerAt(base, ABS_S, t, 5000, false),
        );
      }
    }
  });
});

function posAt(spec: RingSpec, absS: number, h: number): RingPos {
  const p = fromAbsS(absS, spec.circumferenceM);
  return { ts0: p.ts0, s: p.s, u: 0, h };
}

/** Two surface stations around `ABS_S` joined by one intact hop. */
function network(spec: RingSpec): TransitNetworkSource {
  const station = (id: string, absS: number): TransitStation => ({
    id,
    kind: 'surface-hub',
    nameSeed: 7,
    surfacePos: posAt(spec, absS, 10),
    vaultPos: posAt(spec, absS, -24),
    lineIds: [1],
    accessibleFromSurface: true,
  });
  const stations = [station('st:a', ABS_S - 120), station('st:b', ABS_S + 600)];
  return {
    stationsNear: () => stations,
    stationById: (_ring, id) => stations.find((s) => s.id === id) ?? null,
    findTransitRoute: (_ring, fromId, toId) => ({
      fromId,
      toId,
      hops: [{ fromId, toId, lineId: 1, state: 'intact', distanceM: 720, durationS: 4 }],
      stationIds: [fromId, toId],
      distanceM: 720,
      compressedRideS: 4,
      brokenHops: 0,
    }),
  };
}

/** The flicker `stepTransit` records half a second into a ride at the sources' night. */
function rideFlicker(ring: RingSpec, flags: string[]): TransitFlickerSample {
  const world = createWorld(flags);
  setTransitNetworkSource(world, network(ring));
  setRing(world, ring, posAt(ring, ABS_S - 120, 11.7), [0, 0]);
  world.clock.timeS = SCHEME_NOON_S;
  discoverTransitStation(world, 'st:a', 'manual');
  discoverTransitStation(world, 'st:b', 'manual');
  expect(startTransitRide(world, 'st:a', 'st:b').ok).toBe(true);
  stepTransit(world, 0.5);
  const ride = getTransitState(world)?.ride;
  expect(ride?.phase).toBe('riding');
  if (ride === undefined) throw new Error('no ride');
  return { ...ride.flicker };
}

describe('stepTransit reads the flag from the world', () => {
  it.each(fixtures)('$label: dark with the flag, the scheme day without it', ({ ring }) => {
    expect(rideFlicker(ring, [TRANSIT_FLAG, CYLINDER_LIGHT_SOURCES_FLAG]).sunVisible).toBe(0);
    expect(rideFlicker(ring, [TRANSIT_FLAG]).sunVisible).toBeGreaterThan(0.9);
  });
});
