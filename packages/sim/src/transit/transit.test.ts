// Deterministic unit and measureBudget CPU tests for `sim-transit`
// (docs/tasks/sim-transit.md, Refs #1303).
import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext, stationsNear as worldgenStationsNear } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import {
  abortTransitRide,
  computeTransitDirection,
  discoverNearbyStations,
  discoverTransitStation,
  effectiveGravityG,
  exportTransitSnapshot,
  getTransitState,
  importTransitSnapshot,
  isTransitSegmentRepaired,
  isTransitStationDiscovered,
  listDiscoveredStationIds,
  peekTransitState,
  repairTransitSegment,
  sampleCompressedRidePose,
  sampleShadowFlickerInto,
  setTransitNetworkSource,
  startTransitRide,
  stepTransit,
  TRANSIT_FLAG,
  TRANSIT_SYSTEM_ORDER,
  TRANSIT_WCAG_MAX_FLICKER_HZ,
  type TransitFlickerSample,
  type TransitHop,
  type TransitNetworkSource,
  type TransitRoute,
  type TransitStation,
  transitEnabled,
  transitSpinOmegaRadS,
} from './index.ts';

function cloneSpec(spec: RingSpec): RingSpec {
  return structuredClone(spec);
}

function posAt(spec: RingSpec, absS: number, u: number, h: number): RingPos {
  const base = fromAbsS(absS, spec.circumferenceM);
  return { ts0: base.ts0, s: base.s, u, h };
}

function createFlickerScratch(): TransitFlickerSample {
  return {
    sunVisible: 1,
    dayNightTransitionsPerS: 0,
    flickerHz: 0,
    bandPhase: 0,
    safePulseGain: 1,
    epilepsySafeClamped: false,
  };
}

function createFixtureNetwork(spec: RingSpec): {
  stations: TransitStation[];
  source: TransitNetworkSource;
  queryCounts: { near: number; byId: number; route: number };
} {
  const C = spec.circumferenceM;
  const surfaceA: TransitStation = {
    id: 'st:0:0',
    kind: 'surface-hub',
    nameSeed: 101,
    surfacePos: posAt(spec, C - 120, 0, 10),
    vaultPos: posAt(spec, C - 120, 0, -24),
    lineIds: [1],
    accessibleFromSurface: true,
  };
  const buriedMid: TransitStation = {
    id: 'st:1:0',
    kind: 'buried-undercroft',
    nameSeed: 202,
    surfacePos: posAt(spec, 600, 0, 2),
    vaultPos: posAt(spec, 600, 0, -28),
    lineIds: [1],
    accessibleFromSurface: false,
  };
  const surfaceB: TransitStation = {
    id: 'st:2:0',
    kind: 'surface-hub',
    nameSeed: 303,
    surfacePos: posAt(spec, 1400, 0, 16),
    vaultPos: posAt(spec, 1400, 0, -22),
    lineIds: [1],
    accessibleFromSurface: true,
  };
  const rimWest: TransitStation = {
    id: 'st:3:-2',
    kind: 'rim-terminal',
    nameSeed: 404,
    surfacePos: posAt(spec, C - 500_000, -spec.widthM * 0.48, 120_000),
    vaultPos: posAt(spec, C - 500_000, -spec.widthM * 0.48, 120_000),
    lineIds: [10],
    accessibleFromSurface: true,
  };
  const rimEast: TransitStation = {
    id: 'st:4:-2',
    kind: 'rim-terminal',
    nameSeed: 505,
    surfacePos: posAt(spec, C - 1_500_000, -spec.widthM * 0.48, 120_000),
    vaultPos: posAt(spec, C - 1_500_000, -spec.widthM * 0.48, 120_000),
    lineIds: [10],
    accessibleFromSurface: true,
  };

  const stations = [surfaceA, buriedMid, surfaceB, rimWest, rimEast];
  const byId = new Map(stations.map((s) => [s.id, s]));
  const queryCounts = { near: 0, byId: 0, route: 0 };

  const source: TransitNetworkSource = {
    stationsNear(_ring, centre, radiusM) {
      queryCounts.near++;
      const out: TransitStation[] = [];
      for (const st of stations) {
        const ds = deltaPosS(centre, st.surfacePos, C);
        const du = st.surfacePos.u - centre.u;
        const dhSurf = st.surfacePos.h - centre.h;
        const dhVault = st.vaultPos.h - centre.h;
        const distSurf = Math.hypot(ds, du, dhSurf);
        const distVault = Math.hypot(ds, du, dhVault);
        if (Math.min(distSurf, distVault) <= radiusM) {
          out.push(st);
        }
      }
      return out;
    },
    stationById(_ring, id) {
      queryCounts.byId++;
      return byId.get(id) ?? null;
    },
    findTransitRoute(_ring, fromId, toId, opts) {
      queryCounts.route++;
      const allowBroken = opts?.allowBroken ?? true;
      if (fromId === 'st:0:0' && toId === 'st:2:0') {
        if (!allowBroken) {
          return null;
        }
        const hop1: TransitHop = {
          fromId: 'st:0:0',
          toId: 'st:1:0',
          lineId: 1,
          state: 'intact',
          distanceM: 720,
          durationS: 4,
        };
        const hop2: TransitHop = {
          fromId: 'st:1:0',
          toId: 'st:2:0',
          lineId: 1,
          state: 'broken',
          distanceM: 800,
          durationS: 4,
        };
        const route: TransitRoute = {
          fromId,
          toId,
          hops: [hop1, hop2],
          stationIds: ['st:0:0', 'st:1:0', 'st:2:0'],
          distanceM: 1520,
          compressedRideS: 8,
          brokenHops: 1,
        };
        return route;
      }
      if (fromId === 'st:0:0' && toId === 'st:1:0') {
        return {
          fromId,
          toId,
          hops: [
            {
              fromId: 'st:0:0',
              toId: 'st:1:0',
              lineId: 1,
              state: 'intact',
              distanceM: 720,
              durationS: 4,
            },
          ],
          stationIds: ['st:0:0', 'st:1:0'],
          distanceM: 720,
          compressedRideS: 4,
          brokenHops: 0,
        };
      }
      if (
        (fromId === 'st:3:-2' && toId === 'st:4:-2') ||
        (fromId === 'st:4:-2' && toId === 'st:3:-2')
      ) {
        return {
          fromId,
          toId,
          hops: [
            {
              fromId,
              toId,
              lineId: 10,
              state: 'intact',
              distanceM: 1_000_000,
              durationS: 6,
            },
          ],
          stationIds: [fromId, toId],
          distanceM: 1_000_000,
          compressedRideS: 6,
          brokenHops: 0,
        };
      }
      return null;
    },
  };

  return { stations, source, queryCounts };
}

describe('sim-transit (?flags=transit)', () => {
  it('auto-discovers the transit system at order 128 and remains strictly dormant without ?flags=transit', () => {
    const systems = discoverSystems();
    const transitSys = systems.find((s) => s.name === 'transit');
    expect(transitSys).toBeDefined();
    expect(transitSys?.order).toBe(TRANSIT_SYSTEM_ORDER);

    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const fx = createFixtureNetwork(spec);
    const world = createWorld(); // default flags: empty
    expect(transitEnabled(world)).toBe(false);
    setTransitNetworkSource(world, fx.source);
    setRing(world, spec, posAt(spec, spec.circumferenceM - 110, 0, 12), [0, 0]);

    const consumed = { x: 0, y: 0 };
    for (let i = 0; i < 60; i++) {
      stepWorld(world, systems, input(), consumed, 1 / 60);
    }

    expect(fx.queryCounts.near).toBe(0);
    expect(fx.queryCounts.byId).toBe(0);
    expect(fx.queryCounts.route).toBe(0);
    expect(getTransitState(world)).toBeNull();
    expect(peekTransitState(world)).toBeNull();

    const startRes = startTransitRide(world, 'st:0:0', 'st:1:0');
    expect(startRes.ok).toBe(false);
    expect(startRes.reason).toBe('disabled');
  });

  it('discovers surface hubs from ground proximity, requires breach/depth for buried undercrofts, and round-trips snapshots', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const fx = createFixtureNetwork(spec);
    const world = createWorld([TRANSIT_FLAG]);
    expect(transitEnabled(world)).toBe(true);
    setTransitNetworkSource(world, fx.source);

    // 1. Place player near surface hub `st:0:0` -> unlocks on scan.
    setRing(world, spec, posAt(spec, spec.circumferenceM - 100, 0, 11.7), [0, 0]);
    const countA = discoverNearbyStations(world);
    expect(countA).toBe(1);
    expect(isTransitStationDiscovered(world, 'st:0:0')).toBe(true);

    // 2. Stand on ground directly above `buried-undercroft` `st:1:0` -> NOT unlocked from surface!
    teleport(world, posAt(spec, 600, 0, 3.7), [0, 0]);
    expect(discoverNearbyStations(world)).toBe(0);
    expect(isTransitStationDiscovered(world, 'st:1:0')).toBe(false);

    // 3. Dig/descend down into undercroft depth around `vaultPos` -> unlocks!
    teleport(world, posAt(spec, 605, 0, -27), [0, 0]);
    expect(discoverNearbyStations(world)).toBe(1);
    expect(isTransitStationDiscovered(world, 'st:1:0')).toBe(true);

    // 4. Snapshot export/import restores discoveries & repaired segments cleanly.
    expect(repairTransitSegment(world, 'st:1:0', 'st:2:0')).toBe(true);
    expect(isTransitSegmentRepaired(world, 'st:2:0', 'st:1:0')).toBe(true);
    const snap = exportTransitSnapshot(world);
    expect(snap?.discoveredIds).toContain('st:0:0');
    expect(snap?.discoveredIds).toContain('st:1:0');
    expect(snap?.repairedSegments.length).toBe(1);

    const world2 = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world2, fx.source);
    setRing(world2, spec, posAt(spec, 2000, 0, 10), [0, 0]);
    expect(importTransitSnapshot(world2, snap)).toBe(true);
    expect(listDiscoveredStationIds(world2)).toEqual(listDiscoveredStationIds(world));
    expect(isTransitSegmentRepaired(world2, 'st:1:0', 'st:2:0')).toBe(true);
  });

  it('gating enforces discovered status & broken segments unless repaired or explore-bypassed', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const fx = createFixtureNetwork(spec);
    const world = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world, fx.source);
    setRing(world, spec, posAt(spec, spec.circumferenceM - 120, 0, 11.7), [0, 0]);

    discoverTransitStation(world, 'st:0:0', 'manual');

    // Undiscovered destination denied by default.
    const undiscovered = startTransitRide(world, 'st:0:0', 'st:2:0');
    expect(undiscovered.ok).toBe(false);
    expect(undiscovered.reason).toBe('not-discovered');

    // Unlock st:2:0 -> broken hop blocks ride when allowBroken is false!
    discoverTransitStation(world, 'st:2:0', 'survey');
    const brokenDenied = startTransitRide(world, 'st:0:0', 'st:2:0', { allowBroken: false });
    expect(brokenDenied.ok).toBe(false);
    expect(brokenDenied.reason).toBe('broken-route');

    // Repairing the broken hop clears the route even with allowBroken: false!
    repairTransitSegment(world, 'st:1:0', 'st:2:0');
    const repairedStart = startTransitRide(world, 'st:0:0', 'st:2:0', { allowBroken: false });
    expect(repairedStart.ok).toBe(true);

    // Second ride start rejected while riding; same-station / unknown-station guarded cleanly.
    const dupStart = startTransitRide(world, 'st:0:0', 'st:1:0');
    expect(dupStart.ok).toBe(false);
    expect(dupStart.reason).toBe('already-riding');

    abortTransitRide(world);
    expect(startTransitRide(world, 'st:0:0', 'st:0:0').reason).toBe('same-station');
    expect(startTransitRide(world, 'st:0:0', 'st:999:99').reason).toBe('unknown-station');
  });

  it('streams smooth compressed tube trajectories across the s = 0 seam and lands at destination surfacePos', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const C = spec.circumferenceM;
    const fx = createFixtureNetwork(spec);
    const world = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world, fx.source);
    setRing(world, spec, posAt(spec, C - 120, 0, 11.7), [0, 0]);

    discoverTransitStation(world, 'st:0:0', 'manual');
    discoverTransitStation(world, 'st:1:0', 'manual');
    const started = startTransitRide(world, 'st:0:0', 'st:1:0');
    expect(started.ok).toBe(true);

    const sys = discoverSystems().filter((s) => s.name === 'transit' || s.name === 'player');
    const consumed = { x: 0, y: 0 };
    let minAltM = Number.POSITIVE_INFINITY;
    let prevPos: RingPos = { ...world.view.pos };
    let sawSeamWrap = false;

    // Step across the full 4 s compressed ride (240 ticks at 60 Hz).
    for (let i = 0; i < 240; i++) {
      stepWorld(world, sys, input(), consumed, 1 / 60);
      const cur = world.view.pos;
      minAltM = Math.min(minAltM, cur.h);
      // Verify step displacement is always continuous and small spinward step (< 30 m/tick on 720 m hop).
      const stepDS = deltaPosS(prevPos, cur, C);
      expect(stepDS).toBeGreaterThanOrEqual(-1e-6);
      expect(stepDS).toBeLessThan(30);
      if (cur.s < prevPos.s || cur.ts0 < prevPos.ts0) {
        sawSeamWrap = true;
      }
      prevPos = { ...cur };
    }

    expect(sawSeamWrap).toBe(true);
    // Tube middle drops well below surface height (`2 m` / `10 m`) toward vault (`-28 m`).
    expect(minAltM).toBeLessThan(-10);

    const state = getTransitState(world);
    expect(state?.ride.phase).toBe('idle');
    // Arrived smoothly at `st:1:0` surface coordinates (`absS = 600`) at eye height and restored walk mode!
    expect(world.view.mode).toBe('walk');
    const arrivalErrS = Math.abs(deltaPosS(posAt(spec, 600, 0, 2), world.view.pos, C));
    expect(arrivalErrS).toBeLessThan(0.5);
    expect(world.view.pos.h).toBeGreaterThan(2);
  });

  it('models exact anti-spinward rim-wall weightlessness (effectiveG === 0 at -omega * r_eff) across all ring classes', () => {
    for (const ringClass of ['bishop', 'small', 'tuned', 'orbital', 'great'] as const) {
      const spec = ringSpecFromName('amber-reach', { ringClass }).spec;
      const omega = transitSpinOmegaRadS(spec);
      expect(omega).toBeGreaterThan(0);

      const hRim = spec.rimWallHeightM;
      const rEff = Math.max(100, spec.radiusM - hRim);
      const exactAntiSpinV = -(omega * rEff);
      expect(effectiveGravityG(spec, exactAntiSpinV, hRim)).toBeCloseTo(0, 12);
      expect(effectiveGravityG(spec, 0, 0)).toBeCloseTo(spec.gravityG, 6);
    }

    // Run an actual anti-spinward rim-terminal express ride (st:3:-2 -> st:4:-2 decreases absS).
    const great = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const fx = createFixtureNetwork(great);
    const world = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world, fx.source);
    setRing(world, great, fx.stations[3]?.surfacePos ?? posAt(great, 0, 0, 0), [0, 0]);
    discoverTransitStation(world, 'st:3:-2', 'manual');
    discoverTransitStation(world, 'st:4:-2', 'manual');

    expect(startTransitRide(world, 'st:3:-2', 'st:4:-2').ok).toBe(true);
    let minEffectiveGObserved = Number.POSITIVE_INFINITY;
    let sawWeightless = false;
    for (let i = 0; i < 180; i++) {
      stepTransit(world, 1 / 60);
      const st = getTransitState(world);
      if (st?.ride.phase === 'riding') {
        minEffectiveGObserved = Math.min(minEffectiveGObserved, st.ride.effectiveG);
        if (st.ride.weightless) sawWeightless = true;
      }
    }
    expect(sawWeightless).toBe(true);
    expect(minEffectiveGObserved).toBe(0);

    // Direction check: anti-spinward vs spinward vs cross-ring.
    const p0 = posAt(great, 1_000_000, 0, 0);
    const pSpin = posAt(great, 2_000_000, 0, 0);
    const pAnti = posAt(great, 100_000, 0, 0);
    const pCross = posAt(great, 1_000_000, 500_000, 0);
    expect(computeTransitDirection(great, p0, pSpin)).toBe('spinward');
    expect(computeTransitDirection(great, p0, pAnti)).toBe('anti-spinward');
    expect(computeTransitDirection(great, p0, pCross)).toBe('cross-ring');
  });

  it('computes shadow-square flicker band phase across squares, orbital, and artificial lights with WCAG <= 3 Hz clamp', () => {
    const flicker = createFlickerScratch();
    const great = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    // Ultra-fast compressed ride across shadow squares exceeds 3 Hz visually -> must clamp!
    const fastVisualSpeedS = great.circumferenceM * 0.25;
    sampleShadowFlickerInto(great, 0, 0, 0, fastVisualSpeedS, 0, false, false, flicker);
    expect(flicker.sunVisible).toBeGreaterThanOrEqual(0);
    expect(flicker.sunVisible).toBeLessThanOrEqual(1);
    expect(flicker.bandPhase).toBeGreaterThanOrEqual(0);
    expect(flicker.bandPhase).toBeLessThan(1);
    expect(flicker.flickerHz).toBeGreaterThan(TRANSIT_WCAG_MAX_FLICKER_HZ);
    expect(flicker.epilepsySafeClamped).toBe(true);
    expect(flicker.safePulseGain).toBeGreaterThan(0);
    expect(flicker.safePulseGain).toBeLessThan(1);
    expect(flicker.flickerHz * flicker.safePulseGain).toBeCloseTo(TRANSIT_WCAG_MAX_FLICKER_HZ, 6);

    // Reduced-motion tightens safety ceiling further (`<= 1.5 Hz`).
    const normalGain = flicker.safePulseGain;
    sampleShadowFlickerInto(great, 0, 0, 0, fastVisualSpeedS, 0, true, false, flicker);
    expect(flicker.safePulseGain).toBeCloseTo(normalGain * 0.5, 6);

    // Orbital and artificial ring light models must never yield NaN or throw.
    const orbitalSpec = cloneSpec(great);
    orbitalSpec.light = {
      kind: 'orbital',
      orbit: { tiltRad: 0.1, dayLengthS: 86_400, phase: 0 },
    };
    sampleShadowFlickerInto(orbitalSpec, 1000, 0, 1200, 5000, 0, false, false, flicker);
    expect(Number.isFinite(flicker.sunVisible)).toBe(true);
    expect(Number.isFinite(flicker.bandPhase)).toBe(true);

    const artSpec = cloneSpec(great);
    artSpec.light = {
      kind: 'artificial',
      artificial: { kind: 'axis-line', dayLengthS: 43_200, phase: 0, condition: 0.5 },
    };
    sampleShadowFlickerInto(artSpec, 1000, 0, 1200, 5000, 0, false, false, flicker);
    expect(Number.isFinite(flicker.sunVisible)).toBe(true);
    expect(Number.isFinite(flicker.bandPhase)).toBe(true);
  });

  it('aborts cleanly on external teleport, world.path, or non-finite inputs', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const fx = createFixtureNetwork(spec);
    const world = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world, fx.source);
    setRing(world, spec, posAt(spec, spec.circumferenceM - 120, 0, 11.7), [0, 0]);
    discoverTransitStation(world, 'st:0:0', 'manual');
    discoverTransitStation(world, 'st:1:0', 'manual');

    expect(startTransitRide(world, 'st:0:0', 'st:1:0').ok).toBe(true);
    stepTransit(world, 0.5);
    expect(getTransitState(world)?.ride.phase).toBe('riding');

    // Explicit teleport aborts active ride cleanly on next step.
    teleport(world, posAt(spec, 50_000, 0, 20), [0, 0]);
    stepTransit(world, 1 / 60);
    expect(getTransitState(world)?.ride.phase).toBe('idle');

    // Non-finite pose sampling handles gracefully without producing NaNs.
    const outPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const outLook = { yaw: 0, pitch: 0 };
    sampleCompressedRidePose(
      spec,
      posAt(spec, Number.NaN, 0, 0),
      posAt(spec, 500, 0, 0),
      0.5,
      10,
      10,
      -20,
      -20,
      false,
      outPos,
      outLook,
    );
    expect(Number.isFinite(outPos.s)).toBe(true);
    expect(Number.isFinite(outLook.yaw)).toBe(true);
  });

  it('meets < 0.2 ms real active tick and < 0.005 ms idle dormancy budgets via measureBudget', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const fx = createFixtureNetwork(spec);

    // Dormant world idle check: real budget < 0.005 ms/tick (0.05 ms/tick CI 10x cap).
    const dormantWorld = createWorld();
    setRing(dormantWorld, spec, posAt(spec, 0, 0, 10), [0, 0]);
    const dormantRes = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) stepTransit(dormantWorld, 1 / 60);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const dormantPerTickMs = dormantRes.normalisedMs / 200;
    console.info(
      `[sim-transit] dormantTick: ${dormantPerTickMs.toFixed(6)} ms/tick (raw=${(dormantRes.ms / 200).toFixed(6)} ms, factor=${dormantRes.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.005 ms/tick (Rule 9: CI limit is 10x).
    expect(dormantPerTickMs).toBeLessThan(0.05);

    // Active riding tick check: real budget < 0.2 ms/tick (2.0 ms/tick CI 10x cap).
    const activeWorld = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(activeWorld, fx.source);
    setRing(activeWorld, spec, fx.stations[3]?.surfacePos ?? posAt(spec, 0, 0, 0), [0, 0]);
    discoverTransitStation(activeWorld, 'st:3:-2', 'manual');
    discoverTransitStation(activeWorld, 'st:4:-2', 'manual');
    expect(startTransitRide(activeWorld, 'st:3:-2', 'st:4:-2').ok).toBe(true);

    const activeRes = await measureBudget(
      () => {
        for (let i = 0; i < 50; i++) stepTransit(activeWorld, 0.0001);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const activePerTickMs = activeRes.normalisedMs / 50;
    console.info(
      `[sim-transit] activeRideTick: ${activePerTickMs.toFixed(6)} ms/tick (raw=${(activeRes.ms / 50).toFixed(6)} ms, factor=${activeRes.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.2 ms/tick (Rule 9: CI limit is 10x).
    expect(activePerTickMs).toBeLessThan(2.0);
  });

  it('integrates end-to-end with live @arcward/worldgen station topology & routing without mocks', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const ctx = ringContext(spec);
    const all = worldgenStationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, spec.circumferenceM);
    expect(all.length).toBeGreaterThanOrEqual(4);
    const first = all[0];
    const second = all[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) return;

    const world = createWorld([TRANSIT_FLAG]);
    setRing(world, spec, { ...first.surfacePos, h: first.surfacePos.h + 1.7 }, [0, 0]);
    expect(discoverTransitStation(world, first.id, 'surface-proximity')).toBe(true);
    expect(discoverTransitStation(world, second.id, 'survey')).toBe(true);

    const started = startTransitRide(world, first.id, second.id, { allowBroken: true });
    expect(started.ok).toBe(true);
    expect(started.route?.compressedRideS).toBeGreaterThanOrEqual(8);

    const dt = 0.25;
    const totalTicks = Math.ceil((started.route?.compressedRideS ?? 12) / dt) + 2;
    for (let i = 0; i < totalTicks; i++) {
      stepTransit(world, dt);
    }
    expect(getTransitState(world)?.ride.phase).toBe('idle');
    const finalErr = Math.abs(deltaPosS(second.surfacePos, world.view.pos, spec.circumferenceM));
    expect(finalErr).toBeLessThan(1.0);
  });

  it('restores view mode on mid-ride ring switch or flag disable, guards Infinity pose inputs, and hardens snapshot imports (#1558)', () => {
    const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('cold-arch', { ringClass: 'small' }).spec;
    const fx = createFixtureNetwork(specA);

    // 1. Mid-ride ring switch restores saved walk mode instead of leaving the explorer stuck in fly mode.
    const world = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world, fx.source);
    setRing(world, specA, posAt(specA, specA.circumferenceM - 120, 0, 11.7), [0, 0]);
    expect(world.view.mode).toBe('walk');
    discoverTransitStation(world, 'st:0:0', 'manual');
    discoverTransitStation(world, 'st:1:0', 'manual');
    expect(startTransitRide(world, 'st:0:0', 'st:1:0').ok).toBe(true);
    expect(world.view.mode).toBe('fly');

    setRing(world, specB, posAt(specB, 100, 0, 10), [0, 0]);
    stepTransit(world, 1 / 60);
    expect(world.view.mode).toBe('walk');
    expect(getTransitState(world)?.ride.phase).toBe('idle');
    expect(listDiscoveredStationIds(world)).toEqual([]);

    // 2. Disabling ?flags=transit mid-ride restores saved walk mode on next tick (and abortTransitRide works too).
    const world2 = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world2, fx.source);
    setRing(world2, specA, posAt(specA, specA.circumferenceM - 120, 0, 11.7), [0, 0]);
    discoverTransitStation(world2, 'st:0:0', 'manual');
    discoverTransitStation(world2, 'st:1:0', 'manual');
    expect(startTransitRide(world2, 'st:0:0', 'st:1:0').ok).toBe(true);
    expect(world2.view.mode).toBe('fly');
    (world2.flags as Set<string>).delete(TRANSIT_FLAG);
    stepTransit(world2, 1 / 60);
    expect(world2.view.mode).toBe('walk');
    // Re-enabling the flag must see an idle ride, not resume the old aborted route.
    (world2.flags as Set<string>).add(TRANSIT_FLAG);
    expect(getTransitState(world2)?.ride.phase).toBe('idle');

    // 3. sampleCompressedRidePose guards Infinity coordinates and writes caller-provided outDeriv in place.
    const outPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const outLook = { yaw: 0, pitch: 0 };
    const outDeriv = { dsDerivScale: -1, duDerivScale: -1 };
    const ret = sampleCompressedRidePose(
      specA,
      { ts0: Number.POSITIVE_INFINITY, s: Number.NEGATIVE_INFINITY, u: 0, h: 0 },
      posAt(specA, 500, 0, 0),
      0.5,
      10,
      10,
      -20,
      -20,
      false,
      outPos,
      outLook,
      1.7,
      outDeriv,
    );
    expect(ret).toBe(outDeriv);
    expect(Number.isFinite(outPos.ts0)).toBe(true);
    expect(Number.isFinite(outPos.s)).toBe(true);
    expect(Number.isFinite(outLook.yaw)).toBe(true);
    expect(outDeriv.dsDerivScale).toBeGreaterThan(0);

    // 4. importTransitSnapshot handles malformed/non-array payloads, rejects invalid keys, and canonicalizes order.
    expect(repairTransitSegment(world2, 'st:0|bad', 'st:1:0')).toBe(false);
    const malformed = {
      version: 1 as const,
      ringSeed: String(specA.seed),
      gen: specA.gen,
      discoveredIds: null as unknown as string[],
      repairedSegments: ['|', 'a|', '|b', 'st:1:0|st:1:0', 'a|b|c', 'st:2:0|st:1:0'],
    };
    expect(importTransitSnapshot(world2, malformed)).toBe(true);
    expect(listDiscoveredStationIds(world2)).toEqual([]);
    expect(isTransitSegmentRepaired(world2, 'st:1:0', 'st:2:0')).toBe(true);
    expect(exportTransitSnapshot(world2)?.repairedSegments).toEqual(['st:1:0|st:2:0']);

    // 5. Multi-hop startTransitRide aims frame-0 yaw toward hop 0 (`stations[1]`) rather than final `toSt`.
    const stStart: TransitStation = {
      id: 'mh:0',
      kind: 'surface-hub',
      nameSeed: 1,
      surfacePos: posAt(specA, 1000, 0, 10),
      vaultPos: posAt(specA, 1000, 0, -20),
      lineIds: [1],
      accessibleFromSurface: true,
    };
    const stMid: TransitStation = {
      id: 'mh:1',
      kind: 'surface-hub',
      nameSeed: 2,
      surfacePos: posAt(specA, 1000, 500, 10), // +u (yaw = +pi/2)
      vaultPos: posAt(specA, 1000, 500, -20),
      lineIds: [1],
      accessibleFromSurface: true,
    };
    const stEnd: TransitStation = {
      id: 'mh:2',
      kind: 'surface-hub',
      nameSeed: 3,
      surfacePos: posAt(specA, 2000, 0, 10), // +s (yaw = 0)
      vaultPos: posAt(specA, 2000, 0, -20),
      lineIds: [1],
      accessibleFromSurface: true,
    };
    const mhMap = new Map([
      [stStart.id, stStart],
      [stMid.id, stMid],
      [stEnd.id, stEnd],
    ]);
    const mhSource: TransitNetworkSource = {
      stationsNear: () => [stStart, stMid, stEnd],
      stationById: (_r, id) => mhMap.get(id) ?? null,
      findTransitRoute: () => ({
        fromId: 'mh:0',
        toId: 'mh:2',
        hops: [
          {
            fromId: 'mh:0',
            toId: 'mh:1',
            lineId: 1,
            state: 'intact',
            distanceM: 500,
            durationS: 2,
          },
          {
            fromId: 'mh:1',
            toId: 'mh:2',
            lineId: 1,
            state: 'intact',
            distanceM: 1118,
            durationS: 2,
          },
        ],
        stationIds: ['mh:0', 'mh:1', 'mh:2'],
        distanceM: 1618,
        compressedRideS: 4,
        brokenHops: 0,
      }),
    };
    const world3 = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(world3, mhSource);
    setRing(world3, specA, stStart.surfacePos, [0, 0]);
    discoverTransitStation(world3, 'mh:0', 'manual');
    discoverTransitStation(world3, 'mh:2', 'manual');
    expect(startTransitRide(world3, 'mh:0', 'mh:2').ok).toBe(true);
    expect(world3.view.yaw).toBeCloseTo(Math.PI / 2, 4);
  });

  it('guards non-finite view/station coords, degenerate ring switches, gravityG/duration overflow & whitespace/non-string IDs (#1785)', () => {
    const specA = ringSpecFromName('amber-reach').spec;
    const stGoodA: TransitStation = {
      id: 'g:0',
      kind: 'surface-hub',
      nameSeed: 1,
      surfacePos: posAt(specA, 1000, 0, 10),
      vaultPos: posAt(specA, 1000, 0, -20),
      lineIds: [1],
      accessibleFromSurface: true,
    };
    const stGoodB: TransitStation = {
      id: 'g:1',
      kind: 'surface-hub',
      nameSeed: 2,
      surfacePos: posAt(specA, 2500, 0, 10),
      vaultPos: posAt(specA, 2500, 0, -20),
      lineIds: [1],
      accessibleFromSurface: true,
    };
    const stBad: TransitStation = {
      id: 'g:bad',
      kind: 'surface-hub',
      nameSeed: 3,
      surfacePos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
      vaultPos: posAt(specA, 3000, 0, -20),
      lineIds: [1],
      accessibleFromSurface: true,
    };
    const stMap = new Map([
      [stGoodA.id, stGoodA],
      [stGoodB.id, stGoodB],
      [stBad.id, stBad],
    ]);
    let nearCalls = 0;
    let routeDur = 4;
    const src: TransitNetworkSource = {
      stationsNear: () => {
        nearCalls++;
        return [stGoodA, stGoodB];
      },
      stationById: (_r, id) => stMap.get(id) ?? null,
      findTransitRoute: (_r, fromId, toId) => ({
        fromId,
        toId,
        hops: [
          {
            fromId,
            toId,
            lineId: 1,
            state: 'intact',
            distanceM: 1500,
            durationS: routeDur,
          },
        ],
        stationIds: [fromId, toId],
        distanceM: 1500,
        compressedRideS: routeDur,
        brokenHops: 0,
      }),
    };

    const w = createWorld([TRANSIT_FLAG]);
    setTransitNetworkSource(w, src);
    setRing(w, { ...specA, gravityG: Number.NaN }, stGoodA.surfacePos, [0, 0]);

    // 1. Non-finite view.pos skips stationsNear() and does not poison scanAnchorPos.
    w.view.pos.s = Number.NaN;
    expect(discoverNearbyStations(w)).toBe(0);
    stepTransit(w, 1 / 60);
    expect(nearCalls).toBe(0);

    // Restoring finite view.pos immediately discovers stations normally.
    w.view.pos.s = stGoodA.surfacePos.s;
    stepTransit(w, 1 / 60);
    expect(nearCalls).toBe(1);
    expect(isTransitStationDiscovered(w, 'g:0')).toBe(true);

    // 2. Whitespace and non-string IDs are rejected without throwing.
    expect(discoverTransitStation(w, '   ', 'manual')).toBe(false);
    expect(discoverTransitStation(w, 123 as unknown as string, 'manual')).toBe(false);
    expect(repairTransitSegment(w, '  ', 'g:1')).toBe(false);
    expect(isTransitSegmentRepaired(w, null as unknown as string, 'g:1')).toBe(false);
    expect(
      importTransitSnapshot(w, {
        version: 1,
        ringSeed: String(specA.seed),
        gen: specA.gen,
        discoveredIds: ['g:0', '   ', 'g:1'],
        repairedSegments: ['  |g:1', 'g:0|  '],
      }),
    ).toBe(true);
    expect(listDiscoveredStationIds(w)).toEqual(['g:0', 'g:1']);
    expect(exportTransitSnapshot(w)?.repairedSegments).toEqual([]);

    // 3. Corrupt station coordinates and Infinity hop duration fail cleanly without starting a ride.
    expect(discoverTransitStation(w, 'g:bad', 'manual')).toBe(true);
    expect(startTransitRide(w, 'g:0', 'g:bad').ok).toBe(false);
    routeDur = Number.MAX_VALUE;
    const hugeSrc: TransitNetworkSource = {
      ...src,
      findTransitRoute: (_r, fromId, toId) => ({
        fromId,
        toId,
        hops: [
          { fromId, toId, lineId: 1, state: 'intact', distanceM: 100, durationS: Number.MAX_VALUE },
          { fromId, toId, lineId: 1, state: 'intact', distanceM: 100, durationS: Number.MAX_VALUE },
        ],
        stationIds: [fromId, toId, fromId],
        distanceM: 200,
        compressedRideS: Number.MAX_VALUE,
        brokenHops: 0,
      }),
    };
    setTransitNetworkSource(w, hugeSrc);
    expect(startTransitRide(w, 'g:0', 'g:1').ok).toBe(false);

    // 4. Valid ride on NaN-gravity ring keeps minEffectiveG finite; corrupt NaN view aborts ride.
    routeDur = 4;
    setTransitNetworkSource(w, src);
    expect(startTransitRide(w, 'g:0', 'g:1').ok).toBe(true);
    stepTransit(w, 0.25);
    const snap = getTransitState(w);
    expect(snap?.ride.phase).toBe('riding');
    expect(Number.isFinite(snap?.ride.minEffectiveG ?? Number.NaN)).toBe(true);

    w.view.pos.s = Number.NaN;
    w.view.prev.s = Number.NaN;
    stepTransit(w, 1 / 60);
    expect(getTransitState(w)?.ride.phase).toBe('idle');
    expect(w.view.mode).toBe('walk');

    // 5. Switching to a degenerate ring (circumferenceM = 0) mid-ride aborts and restores view.mode.
    w.view.pos.s = stGoodA.surfacePos.s;
    w.view.prev.s = stGoodA.surfacePos.s;
    expect(startTransitRide(w, 'g:0', 'g:1').ok).toBe(true);
    expect(w.view.mode).toBe('fly');
    w.ring = { ...specA, circumferenceM: 0 };
    stepTransit(w, 1 / 60);
    expect(w.view.mode).toBe('walk');
    expect(getTransitState(w)?.ride.phase).toBe('idle');
  });

  it('guards nullish kinematics inputs, extreme ts0 wrap, degenerate plates.count, throwing transit sources, and array snapshots', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;

    // 1. Nullish inputs in kinematics helpers return safe finite values without throwing.
    expect(transitSpinOmegaRadS(null as unknown as RingSpec)).toBe(0);
    expect(effectiveGravityG(null as unknown as RingSpec, 0, 0)).toBe(0);
    expect(effectiveGravityG(spec, 1e200, 0)).toBe(0);
    expect(
      computeTransitDirection(
        null as unknown as RingSpec,
        null as unknown as RingPos,
        null as unknown as RingPos,
      ),
    ).toBe('cross-ring');

    // 2. Extreme fromPos.ts0 (1e307 -> absS overflows to Infinity) wraps cleanly via component-wise modulo.
    const outPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const outLook = { yaw: 0, pitch: 0 };
    sampleCompressedRidePose(
      spec,
      { ts0: 1e307, s: 12, u: 0, h: 10 },
      { ts0: 0, s: 100, u: 0, h: 10 },
      0.5,
      10,
      10,
      -20,
      -20,
      false,
      outPos,
      outLook,
    );
    expect(Number.isFinite(outPos.ts0)).toBe(true);
    expect(Number.isFinite(outPos.s)).toBe(true);
    expect(Number.isFinite(outPos.u)).toBe(true);
    expect(Number.isFinite(outPos.h)).toBe(true);
    expect(Number.isFinite(outLook.yaw)).toBe(true);
    expect(Number.isFinite(outLook.pitch)).toBe(true);

    // 3. Degenerate plates.count or missing ring.light in sampleShadowFlickerInto yields finite fallback.
    const flickerOut: TransitFlickerSample = {
      sunVisible: 0,
      dayNightTransitionsPerS: 0,
      flickerHz: 0,
      bandPhase: 0,
      safePulseGain: 1,
      epilepsySafeClamped: false,
    };
    sampleShadowFlickerInto(
      { ...spec, light: null as unknown as RingSpec['light'] },
      0,
      0,
      0,
      100,
      0,
      false,
      false,
      flickerOut,
    );
    expect(flickerOut.sunVisible).toBe(1);
    expect(flickerOut.flickerHz).toBe(0);

    const badPlatesSpec = cloneSpec(spec);
    if (badPlatesSpec.light.kind === 'squares') {
      (badPlatesSpec.light.plates as { count: number }).count = Number.NaN;
    }
    sampleShadowFlickerInto(badPlatesSpec, 100, 0, 10, 500, 0, false, false, flickerOut);
    expect(Number.isFinite(flickerOut.flickerHz)).toBe(true);
    expect(Number.isFinite(flickerOut.safePulseGain)).toBe(true);

    // 4. Nullish world in transitEnabled, throwing source methods, explicit null opts, and array snapshot.
    expect(transitEnabled(null as unknown as Parameters<typeof transitEnabled>[0])).toBe(false);
    const w = createWorld([TRANSIT_FLAG]);
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    const throwingSrc: TransitNetworkSource = {
      stationById: () => {
        throw new Error('station lookup fault');
      },
      stationsNear: () => {
        throw new Error('spatial index fault');
      },
      findTransitRoute: () => {
        throw new Error('router fault');
      },
    };
    setTransitNetworkSource(w, throwingSrc);
    expect(discoverTransitStation(w, 'st-1')).toBe(false);
    expect(discoverNearbyStations(w)).toBe(0);
    expect(
      startTransitRide(w, 'st-1', 'st-2', null as unknown as Parameters<typeof startTransitRide>[3])
        .ok,
    ).toBe(false);
    expect(
      importTransitSnapshot(w, [] as unknown as Parameters<typeof importTransitSnapshot>[1]),
    ).toBe(false);
  });
});
