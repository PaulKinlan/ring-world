// Deterministic, seam-safe, bounded-sampling Journey Planner for `#5989` Ring Atlas.
// Reuses `safeSignedDeltaS`, `computeWaypointBearing`, `resolveEffectiveTravelSpeedMps`
// (`waypoints/model.ts`) and `wallMsFor`, `formatLocalClock` (`upcoming/model.ts`).
import { floorMod, type RingPos, type RingSpec, type WorldAddress } from '@arcward/core';
import { buildWaypointShareUrl, normZero, safeSignedDeltaS } from '../waypoints/model.ts';
import {
  buildJourneyCandidates,
  createDefaultJourneyEnvironment,
  DEDUP_RADIUS_M,
  horizontalDistM,
  resolveJourneyVehicleAvailability,
  safeCircM,
  safePos,
  safeWidthM,
  toAbsS,
} from './journey-env.ts';
import { MAX_TOTAL_PLAN_SAMPLES } from './journey-legs.ts';
import { buildJourneyOption } from './journey-option.ts';
import type {
  JourneyEnvironmentAdapter,
  JourneyOption,
  JourneyPlaceCandidate,
  JourneyPlanInput,
  JourneyPlanResult,
  JourneyTerrainWaterSample,
  JourneyVehicleMode,
} from './journey-types.ts';
import { isAtlasCoordinateOnWindowStrip, sanitizeRingSlug } from './types.ts';

export {
  buildJourneyCandidates,
  createDefaultJourneyEnvironment,
  DEDUP_RADIUS_M,
  resolveJourneyVehicleAvailability,
  resolveJourneyVehicleSpeedMps,
} from './journey-env.ts';
export { MAX_SAFE_SAMPLE_GAP_M, MAX_TOTAL_PLAN_SAMPLES } from './journey-legs.ts';

const MAX_SCENIC_STOPS = 2;
const MAX_DETOUR_RATIO = 2.25;
const FAR_FAST_TRAVEL_M = 500_000;
const LONG_HAUL_DIRECT_BUDGET = 6;
const LONG_HAUL_SCENIC_BUDGET = 12;

/** Scopes a terrain/water memo to a single `planJourney` call so repeated endpoints share probes with zero cross-ring state. */
function withPerPlanTerrainMemo(env: JourneyEnvironmentAdapter): JourneyEnvironmentAdapter {
  const cache = new Map<string, JourneyTerrainWaterSample>();
  return {
    weatherAvailable: env.weatherAvailable,
    forecastHorizonS: env.forecastHorizonS,
    sampleTerrainAndWater(pos) {
      const key = `${pos.ts0}:${pos.s}:${pos.u}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const sample = env.sampleTerrainAndWater(pos);
      cache.set(key, sample);
      return sample;
    },
    sampleLight: env.sampleLight,
    sampleWeather: env.sampleWeather,
  };
}

function pickScenicStops(
  spec: RingSpec,
  originPos: RingPos,
  destination: JourneyPlaceCandidate,
  candidates: readonly JourneyPlaceCandidate[],
  mode: JourneyVehicleMode | null,
): { readonly stops: JourneyPlaceCandidate[]; readonly omittedReason: string | null } {
  const circ = safeCircM(spec);
  const directDist = horizontalDistM(originPos, destination.pos, circ);
  if (directDist < 50) {
    return {
      stops: [],
      omittedReason:
        directDist < 2 ? 'Already at destination.' : 'Short hop under 50 m — direct route only.',
    };
  }
  const dsDirect = safeSignedDeltaS(originPos, destination.pos, circ);
  const duDirect = (destination.pos.u ?? 0) - (originPos.u ?? 0);
  const dirLenSq = Math.max(1, dsDirect * dsDirect + duDirect * duDirect);
  const maxRouteDist = Math.max(directDist * MAX_DETOUR_RATIO + 600, 1_500);
  const groundOnly = mode === 'walk' || mode === 'suit';
  const scored: {
    readonly cand: JourneyPlaceCandidate;
    readonly score: number;
    readonly proj: number;
  }[] = [];

  for (const c of candidates) {
    if (
      c.id === destination.id ||
      horizontalDistM(c.pos, originPos, circ) < DEDUP_RADIUS_M ||
      horizontalDistM(c.pos, destination.pos, circ) < DEDUP_RADIUS_M
    ) {
      continue;
    }
    const d1 = horizontalDistM(originPos, c.pos, circ);
    const d2 = horizontalDistM(c.pos, destination.pos, circ);
    const total = d1 + d2;
    if (total > maxRouteDist) continue;
    const detourRatio = total / Math.max(100, directDist);
    let score = (c.attractionScore ?? 2) * 10 - (detourRatio - 1) * 14;
    if (
      groundOnly &&
      spec.ends === 'caps' &&
      isAtlasCoordinateOnWindowStrip(spec, toAbsS(c.pos, circ))
    ) {
      score -= 40;
    }
    if (score > 0) {
      const dsC = safeSignedDeltaS(originPos, c.pos, circ);
      const duC = (c.pos.u ?? 0) - (originPos.u ?? 0);
      const proj = (dsC * dsDirect + duC * duDirect) / dirLenSq;
      scored.push({ cand: c, score, proj });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.cand.name.localeCompare(b.cand.name));
  const chosen: typeof scored = [];
  for (const item of scored) {
    if (chosen.length >= MAX_SCENIC_STOPS) break;
    if (chosen.some((p) => horizontalDistM(p.cand.pos, item.cand.pos, circ) < DEDUP_RADIUS_M)) {
      continue;
    }
    chosen.push(item);
  }
  if (chosen.length === 0) {
    return {
      stops: [],
      omittedReason:
        'No distinct landmarks or saved places add a worthwhile scenic detour along this corridor.',
    };
  }
  chosen.sort((a, b) => a.proj - b.proj);
  return { stops: chosen.map((c) => c.cand), omittedReason: null };
}

function findAlternateBypassStop(
  spec: RingSpec,
  originPos: RingPos,
  destination: JourneyPlaceCandidate,
  candidates: readonly JourneyPlaceCandidate[],
  excludeIds: ReadonlySet<string>,
): JourneyPlaceCandidate | null {
  const circ = safeCircM(spec);
  const directDist = horizontalDistM(originPos, destination.pos, circ);
  const maxRouteDist = Math.max(directDist * MAX_DETOUR_RATIO + 600, 1_500);
  let best: { readonly cand: JourneyPlaceCandidate; readonly dist: number } | null = null;
  for (const c of candidates) {
    if (
      c.id === destination.id ||
      excludeIds.has(c.id) ||
      horizontalDistM(c.pos, originPos, circ) < DEDUP_RADIUS_M ||
      horizontalDistM(c.pos, destination.pos, circ) < DEDUP_RADIUS_M
    ) {
      continue;
    }
    const total =
      horizontalDistM(originPos, c.pos, circ) + horizontalDistM(c.pos, destination.pos, circ);
    if (total <= maxRouteDist && (!best || total < best.dist)) {
      best = { cand: c, dist: total };
    }
  }
  return best?.cand ?? null;
}

/** Plans Direct vs. Scenic journey synchronously using bounded CPU sampling. */
export function planJourney(input: JourneyPlanInput): JourneyPlanResult {
  const nowFn = input.nowMs ?? (() => performance.now());
  const t0 = nowFn();
  const circ = safeCircM(input.spec);
  const widthM = safeWidthM(input.spec);
  const ringKey = sanitizeRingSlug(input.ringKey ?? input.spec.name, 'amber-hollow');
  const address: WorldAddress = input.address ?? {
    ring: ringKey,
    overrides: {},
    flags: [...(input.flags ?? [])],
  };
  const availability = input.availability ?? resolveJourneyVehicleAvailability(null);
  const unlocked = availability.unlockedModes;
  let selectedMode: JourneyVehicleMode | null = null;
  if (unlocked.length > 0) {
    selectedMode =
      input.requestedMode && unlocked.includes(input.requestedMode)
        ? input.requestedMode
        : (unlocked[unlocked.length - 1] ?? null);
  }

  const rawEnv =
    input.env ?? createDefaultJourneyEnvironment(input.spec, input.flags ?? address.flags);
  const env = withPerPlanTerrainMemo(rawEnv);
  const originPos = safePos(input.originPos, circ, widthM);
  const destPos = safePos(input.destination.pos, circ, widthM);
  const destination: JourneyPlaceCandidate = {
    ...input.destination,
    pos: destPos,
    addressUrl: input.destination.addressUrl || buildWaypointShareUrl(input.spec, address, destPos),
  };

  const directDist = horizontalDistM(originPos, destPos, circ);
  const includeHeroNearby = directDist <= 100_000;
  const candidates = buildJourneyCandidates({
    spec: input.spec,
    address,
    originPos,
    includeHeroNearby,
    landmarks: input.landmarks,
    curatedWaypoints: input.curatedWaypoints,
    bookmarks: input.bookmarks,
    customPins: input.customPins,
    extraCandidates: input.extraCandidates,
  });

  const scenicPick = pickScenicStops(input.spec, originPos, destination, candidates, selectedMode);
  const hasScenic = scenicPick.stops.length > 0;
  // Long-haul routes (> 500 km) already exceed MAX_SAFE_SAMPLE_GAP_M = 250 m at MIN_LEG_SAMPLES = 5,
  // so capping per-leg probes avoids dozens of cold billion-meter-apart province carves.
  const isLongHaul = directDist > FAR_FAST_TRAVEL_M;
  const directBudget = isLongHaul
    ? LONG_HAUL_DIRECT_BUDGET
    : hasScenic
      ? 20
      : MAX_TOTAL_PLAN_SAMPLES;
  const scenicBudget = isLongHaul ? LONG_HAUL_SCENIC_BUDGET : MAX_TOTAL_PLAN_SAMPLES - directBudget;

  const direct = buildJourneyOption({
    id: 'direct',
    title: 'Direct Route',
    stopPlaces: [],
    destination,
    spec: input.spec,
    address,
    originPos,
    mode: selectedMode,
    liveSpeedMps: input.liveSpeedMps,
    clock: input.clock,
    whenFormat: input.whenFormat,
    env,
    sampleBudget: directBudget,
  });

  const options: JourneyOption[] = [direct];
  let scenicOmittedReason = scenicPick.omittedReason;
  if (hasScenic) {
    let scenic = buildJourneyOption({
      id: 'scenic',
      title: 'Scenic Route',
      stopPlaces: scenicPick.stops,
      destination,
      spec: input.spec,
      address,
      originPos,
      mode: selectedMode,
      liveSpeedMps: input.liveSpeedMps,
      clock: input.clock,
      whenFormat: input.whenFormat,
      env,
      sampleBudget: direct.feasible ? scenicBudget : Math.floor(scenicBudget * 0.5),
    });
    if (!direct.feasible && !scenic.feasible) {
      const altStop = findAlternateBypassStop(
        input.spec,
        originPos,
        destination,
        candidates,
        new Set(scenicPick.stops.map((s) => s.id)),
      );
      if (altStop) {
        const alt = buildJourneyOption({
          id: 'scenic',
          title: 'Scenic Route',
          stopPlaces: [altStop],
          destination,
          spec: input.spec,
          address,
          originPos,
          mode: selectedMode,
          liveSpeedMps: input.liveSpeedMps,
          clock: input.clock,
          whenFormat: input.whenFormat,
          env,
          sampleBudget: Math.floor(scenicBudget * 0.5),
        });
        if (alt.feasible) scenic = alt;
      }
    }
    if (scenic.travelledM > direct.travelledM + 20 || (!direct.feasible && scenic.feasible)) {
      options.push(scenic);
    } else {
      scenicOmittedReason = 'Scenic stops lie directly on the main path with no distinct detour.';
    }
  }

  const totalSamples = options.reduce((acc, o) => acc + o.sampleCount, 0);
  const fastTravelNote =
    direct.straightLineM > FAR_FAST_TRAVEL_M
      ? `Long haul (${Math.round(direct.straightLineM / 1000)} km) — consult 13-fast-travel (tubes/rim transit/teleport) for instant or compressed hops.`
      : null;

  return {
    requestId: input.requestId ?? 1,
    ringKey,
    originPos,
    destination,
    atDestination:
      direct.straightLineM < 2 &&
      Math.abs(normZero(originPos.h ?? 0) - normZero(destPos.h ?? 0)) < 2 &&
      floorMod(toAbsS(originPos, circ), circ) >= 0,
    availableModes: unlocked,
    lockedModes: availability.lockedModes,
    selectedMode,
    options,
    scenicOmittedReason,
    sampleCount: totalSamples,
    computeTimeMs: normZero(nowFn() - t0),
    fastTravelNote,
  };
}

/** Cooperative async planner that yields and discards stale plans on ring change or cancel. */
export async function planJourneyAsync(
  input: JourneyPlanInput,
  hooks: {
    readonly isStale: () => boolean;
    readonly yieldStep?: () => Promise<void>;
  },
): Promise<JourneyPlanResult | null> {
  if (hooks.isStale()) return null;
  const stepYield = hooks.yieldStep ?? (() => Promise.resolve());
  await stepYield();
  if (hooks.isStale()) return null;
  const plan = planJourney(input);
  await stepYield();
  if (hooks.isStale()) return null;
  return plan;
}
