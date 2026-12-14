// Forward-simulation validation & timing error measurements across all 7 upcoming kinds (#5990).
// Predicts windows from a known seed, place, and clock, then advances simulation state forward
// and asserts that observed transitions/peaks fall within `describeForecastKind(...).errorBoundS`.
import { createSeasonLook, type RingPos, type RingSpec } from '@arcward/core';
import { dayLengthS, lightAt } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createEcologyGrid,
  createEcologyMigrationFlow,
  createSeasonForcing,
  createSeasonPlace,
  deriveSeasonCycle,
  evalSeasonForcing,
  generateTreeOfLife,
  ringContext,
  sampleMigrationFlowInto,
  seasonLookInto,
  seasonPlaceInto,
  weatherAt,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { setTime } from '../clock/clock.ts';
import { createWorld, setRing } from '../core/world.ts';
import { getEcologyGrid, setEcologySimOptions, stepEcologySim } from '../ecology/state.ts';
import { ECOLOGY_SIM_FLAG } from '../ecology/types.ts';
import {
  getTerminatorWeatherState,
  setTerminatorWeatherClimateProvider,
  stepTerminatorWeather,
  TERMINATOR_WEATHER_FLAG,
} from '../weather-terminator/public.ts';
import {
  describeForecastKind,
  EVALUATED_PHENOMENA,
  FLOWERING_MIN_STRENGTH,
  FLOWERING_PEAK_SHARE,
  FLOWERING_TOL_S,
  nextReturnWindows,
  occurrenceIdFor,
  SHADOW_EDGE_PENUMBRA_MIN,
  SHADOW_EDGE_TOL_S,
  STORM_PRECIP_RATE,
  UPCOMING_KINDS,
  type UpcomingContext,
  upcomingEvents,
} from './public.ts';

const THREE_DAYS_S = 3 * 86_400;

function makeCtx(ringName: string, presetName: keyof typeof presets, withEcology = false) {
  const { spec } = ringSpecFromName(ringName, presets[presetName] as never) as { spec: RingSpec };
  const ring = ringContext(spec);
  if (!withEcology) return { ring } satisfies UpcomingContext;
  const grid = createEcologyGrid(ring, generateTreeOfLife(spec), { maxCells: 2_048 });
  return { ring, ecology: { grid, timeS: 0 } } satisfies UpcomingContext;
}

describe('Step 2 simulation signals, accuracy bounds & zero fabrication (#5990)', () => {
  it('documents evaluated candidate phenomena honestly and refuses ungrounded schedules', () => {
    const supported = EVALUATED_PHENOMENA.filter((p) => p.supported).map((p) => p.kind);
    expect(supported).toEqual(['shadow-edge', 'flowering']);
    const deferred = EVALUATED_PHENOMENA.filter((p) => !p.supported).map((p) => p.id);
    expect(deferred).toEqual(['meteors', 'tides', 'planetary-spectacles']);

    // Vacuum ring (`atmosphere.density < 0.08`) & wrecked hull sustain zero shadow-edge weather.
    const baseSpec = ringSpecFromName('amber-hollow', presets.small as never).spec;
    const vacuumSpec: RingSpec = {
      ...baseSpec,
      atmosphere: { ...baseSpec.atmosphere, density: 0 },
    };
    const vacuumCtx: UpcomingContext = { ring: ringContext(vacuumSpec) };
    const place: RingPos = { ts0: 0, s: 120_000, u: 0, h: 100 };
    expect(upcomingEvents(vacuumCtx, place, 0, THREE_DAYS_S, ['shadow-edge'])).toEqual([]);
    const wreckedCtx: UpcomingContext = {
      ring: ringContext({ ...baseSpec, condition: 'wrecked' }),
    };
    expect(upcomingEvents(wreckedCtx, place, 0, THREE_DAYS_S, ['shadow-edge'])).toEqual([]);
    // High stratosphere above microclimate ceiling produces zero shadow-edge events too.
    expect(
      upcomingEvents(makeCtx('amber-hollow', 'small'), { ...place, h: 20_000 }, 0, THREE_DAYS_S, [
        'shadow-edge',
      ]),
    ).toEqual([]);

    // Freezing high ridge where air stays below blooming thresholds produces zero flowering peaks.
    const coldHighRidge: RingPos = { ts0: 0, s: 120_000, u: 0, h: 5_000 };
    expect(
      upcomingEvents(makeCtx('amber-hollow', 'small'), coldHighRidge, 0, THREE_DAYS_S, [
        'flowering',
      ]),
    ).toEqual([]);
  });

  it('predicts shadow-edge crossings matching stepTerminatorWeather within published error bounds', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small as never);
    const ring = ringContext(spec);
    const place: RingPos = { ts0: 1, s: 5_000, u: 0, h: 120 };
    const t0 = 1_000;
    const horizonS = dayLengthS(spec) * 1.5;

    const events = upcomingEvents({ ring }, place, t0, t0 + horizonS, ['shadow-edge']);
    expect(events.length).toBeGreaterThanOrEqual(2);
    const dusk = events.find((e) => e.detail === 'dusk');
    const dawn = events.find((e) => e.detail === 'dawn');
    expect(dusk).toBeDefined();
    expect(dawn).toBeDefined();

    const meta = describeForecastKind('shadow-edge', { ring }, horizonS);
    expect(meta.confidence).toBe('high');
    expect(meta.errorBoundS).toBe(5);
    expect(SHADOW_EDGE_TOL_S).toBeLessThanOrEqual(meta.errorBoundS);
    expect(meta.estimate).toBe(false);

    // Advance an actual World carrying the terminator-weather system across dusk & dawn.
    const world = createWorld([TERMINATOR_WEATHER_FLAG]);
    setRing(world, spec, place, [0, 0]);
    setTerminatorWeatherClimateProvider(world, null);

    const measureEdge = (targetStart: number, targetEnd: number, wantPhase: 'dawn' | 'dusk') => {
      const probeFrom = Math.floor(targetStart - 40);
      const probeTo = Math.ceil(targetEnd + 40);
      let firstActive = Number.NaN;
      let lastActive = Number.NaN;
      let maxPenumbra = 0;
      for (let t = probeFrom; t <= probeTo; t += 1) {
        setTime(world.clock, t);
        stepTerminatorWeather(world);
        const st = getTerminatorWeatherState(world);
        if (st?.phase === wantPhase && st.penumbra >= SHADOW_EDGE_PENUMBRA_MIN) {
          if (!Number.isFinite(firstActive)) firstActive = t;
          lastActive = t;
          if (st.penumbra > maxPenumbra) maxPenumbra = st.penumbra;
        }
      }
      expect(Number.isFinite(firstActive)).toBe(true);
      expect(maxPenumbra).toBeGreaterThan(0.9);
      const startErr = Math.abs(firstActive - targetStart);
      const endErr = Math.abs(lastActive - targetEnd);
      console.log(
        `[accuracy:shadow-edge:${wantPhase}] startErr=${startErr.toFixed(2)}s endErr=${endErr.toFixed(2)}s bound=±${meta.errorBoundS}s`,
      );
      expect(startErr).toBeLessThanOrEqual(meta.errorBoundS);
      expect(endErr).toBeLessThanOrEqual(meta.errorBoundS);
    };

    if (dusk) measureEdge(dusk.startS, dusk.endS, 'dusk');
    if (dawn) measureEdge(dawn.startS, dawn.endS, 'dawn');
  });

  it('predicts flowering peaks matching worldgen seasonLookInto bloom curves within published bounds', () => {
    // Try orbital / small rings to find a temperate site with seasonal spring bloom.
    const ctx = makeCtx('amber-hollow', 'orbital');
    const spec = ctx.ring.spec;
    const cycle = deriveSeasonCycle(spec);
    const place: RingPos = { ts0: 2, s: 2_000, u: 0, h: 120 };
    const t0 = 5_000;
    const horizonS = cycle.periodGameS * 1.5;

    const events = upcomingEvents(ctx, place, t0, t0 + horizonS, ['flowering']);
    expect(events.length).toBeGreaterThanOrEqual(1);
    const peak = events[0];
    expect(peak).toBeDefined();
    if (!peak) return;

    expect(['full-bloom', 'light-bloom']).toContain(peak.detail);
    expect(peak.strength).toBeGreaterThanOrEqual(FLOWERING_MIN_STRENGTH);

    const meta = describeForecastKind('flowering', ctx, horizonS);
    expect(meta.confidence).toBe('high');

    // Step forward through predicted peak window and observe actual seasonLookInto bloom.
    const sNorm = ((place.ts0 * 1024 + place.s) % spec.circumferenceM) / spec.circumferenceM;
    const uNorm = place.u / (spec.widthM * 0.5);
    const sp = seasonPlaceInto(ctx.ring, sNorm, uNorm, place.h, createSeasonPlace());
    const sl = createSeasonLook();

    let maxObsBloom = 0;
    let obsPeakT = peak.startS;
    for (let t = peak.startS - 60; t <= peak.endS + 60; t += 10) {
      seasonLookInto(cycle, t, sp, sl);
      if (sl.bloom > maxObsBloom) {
        maxObsBloom = sl.bloom;
        obsPeakT = t;
      }
    }
    const level = Math.max(FLOWERING_MIN_STRENGTH, maxObsBloom * FLOWERING_PEAK_SHARE);
    expect(FLOWERING_TOL_S).toBeLessThanOrEqual(meta.errorBoundS);
    const beforeStart = seasonLookInto(cycle, peak.startS - meta.errorBoundS - 1, sp, sl).bloom;
    const insideStart = seasonLookInto(cycle, peak.startS + meta.errorBoundS + 1, sp, sl).bloom;
    const insideEnd = seasonLookInto(cycle, peak.endS - meta.errorBoundS - 1, sp, sl).bloom;
    const afterEnd = seasonLookInto(cycle, peak.endS + meta.errorBoundS + 1, sp, sl).bloom;

    console.log(
      `[accuracy:flowering] peak=${maxObsBloom.toFixed(3)} predStrength=${peak.strength.toFixed(3)} obsPeakInWindow=${obsPeakT >= peak.startS && obsPeakT <= peak.endS} bound=±${meta.errorBoundS}s`,
    );
    expect(maxObsBloom).toBeCloseTo(peak.strength, 2);
    expect(obsPeakT).toBeGreaterThanOrEqual(peak.startS);
    expect(obsPeakT).toBeLessThanOrEqual(peak.endS);
    expect(beforeStart).toBeLessThan(level);
    expect(insideStart).toBeGreaterThanOrEqual(level);
    expect(insideEnd).toBeGreaterThanOrEqual(level);
    expect(afterEnd).toBeLessThan(level);
  });

  it('verifies eclipse, first-light, season-turn, storm & live migration drift error bounds', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small as never);
    const ring = ringContext(spec);
    const place: RingPos = { ts0: 1, s: 15_000, u: spec.widthM * 0.1, h: 80 };
    const t0 = 5_000;

    // 1. Light & Weather deterministic checks against published bounds.
    const detEvents = upcomingEvents({ ring }, place, t0, t0 + THREE_DAYS_S, [
      'eclipse',
      'first-light',
      'season-turn',
      'storm',
    ]);

    const eclipse = detEvents.find((e) => e.kind === 'eclipse');
    const firstLight = detEvents.find((e) => e.kind === 'first-light');
    const seasonTurn = detEvents.find((e) => e.kind === 'season-turn');
    const storm = detEvents.find((e) => e.kind === 'storm');

    expect(eclipse).toBeDefined();
    expect(firstLight).toBeDefined();
    expect(seasonTurn).toBeDefined();
    if (eclipse) {
      const m = describeForecastKind('eclipse', { ring });
      expect(
        lightAt(spec, place.ts0 * 1024 + place.s, place.u, eclipse.startS + m.errorBoundS)
          .sunVisible,
      ).toBeLessThan(0.5);
      expect(
        lightAt(spec, place.ts0 * 1024 + place.s, place.u, eclipse.startS - m.errorBoundS)
          .sunVisible,
      ).toBeGreaterThanOrEqual(0.5);
    }
    if (firstLight) {
      const m = describeForecastKind('first-light', { ring });
      expect(
        lightAt(spec, place.ts0 * 1024 + place.s, place.u, firstLight.endS + m.errorBoundS)
          .sunVisible,
      ).toBeGreaterThanOrEqual(0.98);
    }
    if (seasonTurn) {
      const m = describeForecastKind('season-turn', { ring });
      const qBefore = Math.floor(
        weatherAt(ring, place, seasonTurn.startS - m.errorBoundS).seasonPhase * 4,
      );
      const qAfter = Math.floor(
        weatherAt(ring, place, seasonTurn.startS + m.errorBoundS).seasonPhase * 4,
      );
      expect(qAfter).toBe((qBefore + 1) % 4);
    }
    if (storm) {
      const m = describeForecastKind('storm', { ring });
      expect(m.estimate).toBe(true);
      expect(
        weatherAt(ring, place, storm.startS + m.errorBoundS).precipRate,
      ).toBeGreaterThanOrEqual(STORM_PRECIP_RATE);
    }

    // 2. Living migration forecast vs stepped live EcologySim world.
    const world = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(world, spec, place, [0, 0]);
    setEcologySimOptions(world, { maxCells: 1_024 });
    stepEcologySim(world);
    const grid0 = getEcologyGrid(world);
    expect(grid0).toBeDefined();
    if (!grid0) return;

    const startSimS = world.clock.timeS;
    const probePlace: RingPos = { ts0: 0, s: spec.circumferenceM * 0.25, u: 0, h: 0 };
    // Pick a strictly future predicted migration window so we step forward across real time.
    const pickFuture = (pos: RingPos) =>
      upcomingEvents(
        { ring, ecology: { grid: grid0, timeS: startSimS } },
        pos,
        startSimS,
        startSimS + grid0.season.periodGameS * 2,
        ['migration'],
        { maxPerKind: 3 },
      ).find((e) => e.startS > startSimS + grid0.stepGameS);

    let predicted = pickFuture(probePlace);
    // Find a corridor cell around the ring if quadrant 0.25 has no corridor.
    let targetPos = probePlace;
    if (!predicted) {
      for (let i = 0; i < 16 && !predicted; i++) {
        const candidate: RingPos = {
          ts0: 0,
          s: (spec.circumferenceM * (i + 0.5)) / 16,
          u: 0,
          h: 0,
        };
        predicted = pickFuture(candidate);
        if (predicted) targetPos = candidate;
      }
    }
    expect(predicted).toBeDefined();
    if (!predicted) return;

    const horizonS = predicted.startS - startSimS;
    const migMeta = describeForecastKind(
      'migration',
      { ring, ecology: { grid: grid0, timeS: startSimS } },
      horizonS,
    );
    expect(migMeta.estimate).toBe(true);

    const flow = createEcologyMigrationFlow();
    const forcing = createSeasonForcing();
    const stepsNeeded = Math.ceil((predicted.endS - startSimS) / grid0.stepGameS) + 2;
    let bestT = startSimS;
    let bestI = -1;
    // Measure observed peak around the predicted cycle (`predicted.startS - padding..predicted.endS`).
    const scanFromS = Math.max(startSimS, predicted.startS - grid0.season.periodGameS * 0.2);
    for (let k = 0; k < stepsNeeded; k++) {
      setTime(world.clock, startSimS + k * grid0.stepGameS);
      stepEcologySim(world);
      if (world.clock.timeS < scanFromS) continue;
      const liveGrid = getEcologyGrid(world);
      if (!liveGrid) continue;
      evalSeasonForcing(liveGrid.season, liveGrid.stepIndex, liveGrid.stepGameS, forcing);
      const cur = sampleMigrationFlowInto(liveGrid, targetPos.s, targetPos.u, flow, {
        seasonForcing: forcing,
        ring: spec,
      }).intensity;
      if (cur > bestI) {
        bestI = cur;
        bestT = world.clock.timeS;
      }
    }
    // Check that the observed maximum overlaps / falls near the predicted passing window.
    const driftFromWindowS =
      bestT < predicted.startS
        ? predicted.startS - bestT
        : bestT > predicted.endS
          ? bestT - predicted.endS
          : 0;
    console.log(
      `[accuracy:migration] pred=[${predicted.startS.toFixed(0)}..${predicted.endS.toFixed(0)}] obsPeakT=${bestT.toFixed(0)} windowDrift=${driftFromWindowS.toFixed(1)}s publishedBound=±${migMeta.errorBoundS}s`,
    );
    expect(driftFromWindowS).toBeLessThanOrEqual(migMeta.errorBoundS);
  });

  it('provides stable occurrence identities across all kinds and coordinates naturalist return windows', () => {
    const ctx = makeCtx('amber-hollow', 'orbital', true);
    const place: RingPos = { ts0: 2, s: 2_000, u: 0, h: 120 };
    const events = upcomingEvents(ctx, place, 1_000, 1_000 + THREE_DAYS_S, UPCOMING_KINDS);
    expect(events.length).toBeGreaterThan(0);

    const idsA = events.map((e) => occurrenceIdFor('place:ridge', e));
    const idsB = events.map((e) => occurrenceIdFor('place:wetland', e));
    // Ring-wide season turns collapse to identical ring-scoped occurrence IDs across places.
    for (let i = 0; i < events.length; i++) {
      if (events[i]?.kind === 'season-turn') expect(idsA[i]).toBe(idsB[i]);
      else expect(idsA[i]).not.toBe(idsB[i]);
    }
    const returns = nextReturnWindows(ctx, place, 1_000, THREE_DAYS_S);
    expect(
      returns.every(
        (r) => r.kind === 'migration' || r.kind === 'flowering' || r.kind === 'season-turn',
      ),
    ).toBe(true);
  });

  it('bounds multi-place full 7-kind search across 8 places cleanly', async () => {
    const ctx = makeCtx('amber-hollow', 'bishop', true);
    const places: RingPos[] = Array.from({ length: 8 }, (_, i) => ({
      ts0: 0,
      s: (ctx.ring.spec.circumferenceM * (i + 0.5)) / 8,
      u: ctx.ring.spec.widthM * ((i % 4) * 0.2 - 0.3),
      h: 120,
    }));
    const m = await measureBudget(() => {
      for (const p of places) {
        upcomingEvents(ctx, p, 5_000, 5_000 + THREE_DAYS_S, UPCOMING_KINDS, { maxPerKind: 16 });
      }
    });
    console.log(
      `[accuracy:8-places] ${m.normalisedMs.toFixed(2)} ms total across 8 places x 7 kinds (factor ${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(120);
  });
});
