// Public fauna queries, provider setters, and non-combat wildlife calls (scatter/beckon/soothe).
import { deltaPosS, type Ground, type RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { EcologyGrid } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { copyPos } from '../core/world.ts';
import { isFiniteRingPos } from '../player/geom.ts';
import { resetFaunaWindowState } from './local-window.ts';
import { classifyFaunaSeasonQuarter, wrapPosModRing } from './materialize.ts';
import { isFaunaPosInOptionBWindow } from './option-b.ts';
import { getOrCreateRuntime, runtimes, tmpAnchorPos, wrappedQueryPos } from './state-runtime.ts';
import { resetSteeringGroundCache } from './steering.ts';
import {
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DEFAULT_BECKON_RADIUS_M,
  FAUNA_DEFAULT_SOOTHE_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  type FaunaBehaviorState,
  type FaunaCallKind,
  type FaunaStateSnapshot,
  type FaunaWeatherProvider,
  type NearbyFaunaHerd,
  SIM_FAUNA_FLAG,
} from './types.ts';
import {
  flushFaunaCreaturesIfResident,
  flushFaunaHerdsIfResident,
  markFaunaCreaturesMutated,
  markFaunaHerdsMutated,
} from './wasm-residency.ts';

const nearbyHerdLiveCount = new Uint16Array(FAUNA_MAX_ACTIVE_HERDS);
const nearbyHerdAltSum = new Float64Array(FAUNA_MAX_ACTIVE_HERDS);
const nearbyHerdFirstBeh = new Int16Array(FAUNA_MAX_ACTIVE_HERDS);
const BEHAVIOR_BY_ID: readonly FaunaBehaviorState[] = [
  'graze',
  'roam',
  'flee',
  'curious',
  'roost',
  'swim',
  'glide',
  'burrow',
  'patrol',
];

/** True when `?flags=fauna` is active on `world`. */
export function faunaEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(SIM_FAUNA_FLAG);
}

/** Returns the active local fauna snapshot for `world`, or `null` when dormant or ringless. */
export function getFaunaState(world: World): FaunaStateSnapshot | null {
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return null;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return null;
  flushFaunaCreaturesIfResident(rt.residency);
  flushFaunaHerdsIfResident(rt.residency);
  return {
    active: true,
    ringKey: rt.catalog.ringKey,
    activeRadiusM: FAUNA_ACTIVE_RADIUS_M,
    speciesCount: rt.catalog.species.length,
    activeHerdCount: rt.herds.count,
    creatureCount: rt.creatures.count,
    scatterCount: rt.scatterCount,
    beckonCount: rt.beckonCount,
    sootheCount: rt.sootheCount,
    seasonPhase: rt.lastSeasonPhase,
    seasonQuarter: classifyFaunaSeasonQuarter(rt.lastSeasonPhase),
    ecologyLinked: rt.ecology !== null,
    weatherLinked: rt.weatherLinked,
    terminatorPhase: rt.lastTerminatorPhase,
    migrationBiasRad: rt.lastMigrationBiasRad,
    sunDotUp: rt.lastSunDotUp,
    catalog: rt.catalog,
    creatures: rt.creatures,
  };
}

/** Attaches a custom terrain `Ground` source (or `null` to restore `@arcward/worldgen` ground). */
export function setFaunaGroundProvider(world: World, ground: Ground | null): void {
  const rt = getOrCreateRuntime(world);
  rt.customGround = ground;
  rt.matGuard.valid = false;
  resetFaunaWindowState(rt.window);
  resetSteeringGroundCache(rt.groundCache, rt.residency);
}

/** Attaches a live `EcologyGrid` so regional fauna placement reflects current ecological abundance. */
export function setFaunaEcologyProvider(world: World, ecology: EcologyGrid | null): void {
  const rt = getOrCreateRuntime(world);
  rt.ecology = ecology;
  rt.explicitEcology = ecology !== null;
  rt.ecoSlotGrid = null;
  rt.matGuard.valid = false;
  resetFaunaWindowState(rt.window);
}

/** Attaches a custom local microclimate/weather provider (or `null` to use `@arcward/worldgen` + `weather-terminator`). */
export function setFaunaWeatherProvider(world: World, provider: FaunaWeatherProvider | null): void {
  const rt = getOrCreateRuntime(world);
  rt.weatherProvider = provider;
  rt.hasClimateSample = false;
}

/**
 * Triggers a non-combat scatter/flee impulse for herds within `radiusM` of `originPos`.
 * Returns the number of herds startled.
 */
export function triggerFaunaScatter(
  world: World,
  originPos: Readonly<RingPos>,
  radiusM = 80,
): number {
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return 0;
  if (!isFiniteRingPos(originPos) || !Number.isFinite(radiusM) || radiusM <= 0) return 0;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return 0;
  flushFaunaHerdsIfResident(rt.residency);

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  wrapPosModRing(originPos, C, wrappedQueryPos);
  const rSq = radiusM * radiusM;
  let startled = 0;
  for (let hIdx = 0; hIdx < rt.herds.count; hIdx++) {
    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(wrappedQueryPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - wrappedQueryPos.u;
    if (Number.isFinite(ds) && Number.isFinite(du) && ds * ds + du * du <= rSq) {
      rt.herds.fleeTimerS[hIdx] = 6.0;
      startled++;
    }
  }
  if (startled > 0) {
    rt.scatterCount += startled;
    markFaunaHerdsMutated(rt.residency);
    obs.event('sim.fauna.scatter', { herds: startled });
  }
  return startled;
}

/**
 * Triggers a non-combat wildlife call at `originPos`:
 * - `'beckon'`: calms and gently draws nearby herds/flocks toward a respectful 12 m standoff ring
 *   for serene observation & photography (never colliding or pulling terrestrial herds onto glass).
 * - `'soothe'`: immediately quiets startled fleeing herds back to peaceful cruising behavior.
 * - `'scatter'`: startles herds within `radiusM` (delegates to `triggerFaunaScatter`).
 * Returns the number of affected herds.
 */
export function triggerFaunaCall(
  world: World,
  originPos: Readonly<RingPos>,
  kind: FaunaCallKind,
  radiusM?: number,
): number {
  if (kind === 'scatter') {
    return triggerFaunaScatter(world, originPos, radiusM ?? 80);
  }
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return 0;
  const effRadius =
    radiusM ?? (kind === 'beckon' ? FAUNA_DEFAULT_BECKON_RADIUS_M : FAUNA_DEFAULT_SOOTHE_RADIUS_M);
  if (!isFiniteRingPos(originPos) || !Number.isFinite(effRadius) || effRadius <= 0) return 0;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return 0;
  flushFaunaHerdsIfResident(rt.residency);

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  wrapPosModRing(originPos, C, wrappedQueryPos);
  const rSq = effRadius * effRadius;
  let affected = 0;

  for (let hIdx = 0; hIdx < rt.herds.count; hIdx++) {
    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(wrappedQueryPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - wrappedQueryPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || ds * ds + du * du > rSq) continue;

    if (kind === 'soothe') {
      if ((rt.herds.fleeTimerS[hIdx] as number) > 0) {
        rt.herds.fleeTimerS[hIdx] = 0;
        affected++;
      }
    } else {
      // 'beckon'
      const sp = rt.catalog.species[rt.herds.speciesId[hIdx] as number];
      // Do not beckon ground- or water-bound herds into an O'Neill Option B glass window strip.
      if (sp && sp.bodyPlan !== 'glider') {
        if (isFaunaPosInOptionBWindow(world.ring, wrappedQueryPos)) continue;
      }
      rt.herds.fleeTimerS[hIdx] = 0;
      if (rt.herds.beckonTimerS) rt.herds.beckonTimerS[hIdx] = 10.0;
      affected++;
    }
  }

  if (affected > 0) {
    flushFaunaCreaturesIfResident(rt.residency);
    if (kind === 'beckon') {
      copyPos(wrappedQueryPos, rt.beckonOrigin);
      rt.hasBeckonOrigin = true;
      rt.beckonCount += affected;
      // Gently transition materialized creatures of beckoned herds out of flee into curious.
      for (let i = 0; i < rt.creatures.count; i++) {
        const hIdx = rt.creatures.herdIndex[i] as number;
        if (hIdx >= 0 && hIdx < rt.herds.count && (rt.herds.beckonTimerS?.[hIdx] ?? 0) > 0) {
          if (rt.creatures.behaviorId[i] === FAUNA_BEHAVIOR_ID.flee) {
            rt.creatures.behaviorId[i] = FAUNA_BEHAVIOR_ID.curious;
          }
        }
      }
    } else {
      rt.sootheCount += affected;
      // Damp fleeing burst velocities back toward calm cruise speeds.
      for (let i = 0; i < rt.creatures.count; i++) {
        const hIdx = rt.creatures.herdIndex[i] as number;
        if (hIdx >= 0 && hIdx < rt.herds.count && (rt.herds.fleeTimerS[hIdx] as number) <= 0) {
          if (rt.creatures.behaviorId[i] === FAUNA_BEHAVIOR_ID.flee) {
            const sp = rt.catalog.species[rt.creatures.speciesId[i] as number];
            const cap = (sp?.cruiseSpeedMps ?? 2) * 0.75;
            const vs = rt.creatures.velS[i] as number;
            const vu = rt.creatures.velU[i] as number;
            const mag = Math.hypot(vs, vu);
            if (mag > cap && mag > 1e-4) {
              const s = cap / mag;
              rt.creatures.velS[i] = vs * s;
              rt.creatures.velU[i] = vu * s;
            }
            rt.creatures.behaviorId[i] = FAUNA_BEHAVIOR_ID.roam;
          }
        }
      }
    }
    obs.event('sim.fauna.call', { kind, herds: affected });
    markFaunaHerdsMutated(rt.residency);
    markFaunaCreaturesMutated(rt.residency, false);
  }
  return affected;
}

/**
 * Queries the nearest resident local herds/flocks around `world.view.pos` sorted ascending by
 * wrap-safe distance, for HUD field guides, Expedition Journal logs, Photo Studio & MCP observers.
 */
export function queryNearbyFauna(world: World, maxResults = 8): readonly NearbyFaunaHerd[] {
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return [];
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring || rt.herds.count <= 0) return [];
  flushFaunaCreaturesIfResident(rt.residency);
  flushFaunaHerdsIfResident(rt.residency);
  if (!isFiniteRingPos(world.view.pos)) return [];

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return [];
  const limit = Math.max(1, Math.min(32, Math.floor(Number.isFinite(maxResults) ? maxResults : 8)));
  wrapPosModRing(world.view.pos, C, wrappedQueryPos);

  const hCount = Math.min(rt.herds.count, FAUNA_MAX_ACTIVE_HERDS);
  nearbyHerdLiveCount.fill(0, 0, hCount);
  nearbyHerdAltSum.fill(0, 0, hCount);
  nearbyHerdFirstBeh.fill(-1, 0, hCount);
  const cCount = rt.creatures.count;
  const cHerdIdx = rt.creatures.herdIndex;
  const cH = rt.creatures.h;
  const cBeh = rt.creatures.behaviorId;
  for (let i = 0; i < cCount; i++) {
    const hi = cHerdIdx[i] as number;
    if (hi < 0 || hi >= hCount) continue;
    nearbyHerdLiveCount[hi] = (nearbyHerdLiveCount[hi] as number) + 1;
    nearbyHerdAltSum[hi] = (nearbyHerdAltSum[hi] as number) + (cH[i] as number);
    if ((nearbyHerdFirstBeh[hi] as number) < 0) {
      nearbyHerdFirstBeh[hi] = cBeh[i] as number;
    }
  }

  const items: NearbyFaunaHerd[] = [];
  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const spId = rt.herds.speciesId[hIdx] as number;
    const sp = rt.catalog.species[spId];
    if (!sp) continue;

    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(wrappedQueryPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - wrappedQueryPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    const distM = Math.hypot(ds, du);
    if (distM > FAUNA_ACTIVE_RADIUS_M) continue;

    const liveCount = nearbyHerdLiveCount[hIdx] as number;
    const altSum = nearbyHerdAltSum[hIdx] as number;
    const behCode = nearbyHerdFirstBeh[hIdx] as number;

    const dominantBehavior: FaunaBehaviorState =
      behCode >= 0 && behCode < BEHAVIOR_BY_ID.length
        ? (BEHAVIOR_BY_ID[behCode] ?? 'roam')
        : (rt.herds.fleeTimerS[hIdx] as number) > 0
          ? 'flee'
          : (rt.herds.beckonTimerS?.[hIdx] ?? 0) > 0
            ? 'curious'
            : sp.bodyPlan === 'shoaler'
              ? 'swim'
              : sp.bodyPlan === 'glider'
                ? 'glide'
                : sp.bodyPlan === 'construct'
                  ? 'patrol'
                  : 'roam';

    items.push({
      herdIndex: hIdx,
      speciesId: spId,
      speciesKey: sp.speciesKey,
      bodyPlan: sp.bodyPlan,
      surface: sp.surface,
      distanceM: distM,
      bearingRad: Math.atan2(du, ds),
      altitudeM: liveCount > 0 ? altSum / liveCount : (rt.herds.baseH[hIdx] as number),
      headingRad: rt.herds.headingRad[hIdx] as number,
      creatureCount: liveCount > 0 ? liveCount : (rt.herds.targetCount[hIdx] as number),
      dominantBehavior,
      startled: (rt.herds.fleeTimerS[hIdx] as number) > 0,
      beckoned: (rt.herds.beckonTimerS?.[hIdx] ?? 0) > 0,
    });
  }

  items.sort((a, b) => a.distanceM - b.distanceM || a.herdIndex - b.herdIndex);
  return items.length > limit ? items.slice(0, limit) : items;
}
