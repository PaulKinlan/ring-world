// Fixed-tick `stepFauna` simulation entrypoint and catalog summary telemetry helper.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { deriveSeasonCycle, type FaunaCatalog, generateFaunaCatalog } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { copyPos } from '../core/world.ts';
import { getEcologyGrid } from '../ecology/state.ts';
import { isFiniteRingPos } from '../player/geom.ts';
import { defaultGroundForRing, isFullRingSpec } from '../player/ring-ground.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { sharedRingContext } from '../water/state.ts';
import { faunaHypot2 } from './det-trig.ts';
import { resetFaunaWindowState, selectCenterCellWithHysteresis } from './local-window.ts';
import { hasValidLightConfig, wrapPosModRing } from './materialize.ts';
import { resolveFaunaOptionBBandPairs } from './option-b.ts';
import { ringSeedMigrationBias, syncClimateAndWeather } from './state-env.ts';
import {
  getOrCreateRuntime,
  invalidateFaunaTileCache,
  materializeAndCull,
  reloadLocalHerds,
  resetFaunaRuntime,
  runtimes,
  seasonPhaseAt,
  TILES_PER_FAUNA_CELL,
  wrappedQueryPos,
} from './state-runtime.ts';
import { steerResidentHerdsSeasonalAndBeckon } from './state-steer.ts';
import { resetSteeringGroundCache, stepCreaturesInPlace } from './steering.ts';
import { deltaPosSFast } from './steering-ts.ts';
import { SIM_FAUNA_FLAG } from './types.ts';
import { resetFaunaWasmResidency } from './wasm-residency.ts';

/** Summarises catalog species count for fauna init telemetry. */
export function exportCatalogSummary(catalog: FaunaCatalog): { speciesCount: number } {
  return { speciesCount: catalog.species.length };
}

/**
 * Steps local `< 400 m` fauna simulation for `world`.
 * Completely inert (`O(1)`, zero allocations) when `?flags=fauna` is absent or `world.ring` is null.
 */
export function stepFauna(world: World, dtS: number): void {
  if (!world.flags.has(SIM_FAUNA_FLAG)) {
    const existing = runtimes.get(world);
    if (existing && (existing.lastRing !== null || existing.catalog !== null)) {
      resetFaunaRuntime(existing);
    }
    return;
  }
  const ring = world.ring;
  if (!ring) {
    const existing = runtimes.get(world);
    if (existing && (existing.lastRing !== null || existing.catalog !== null)) {
      resetFaunaRuntime(existing);
    }
    return;
  }
  if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 1.0) return;

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    const existing = runtimes.get(world);
    if (existing && (existing.lastRing !== null || existing.catalog !== null)) {
      resetFaunaRuntime(existing);
    }
    return;
  }
  if (!isFiniteRingPos(world.view.pos)) return;

  const rt = getOrCreateRuntime(world);
  if (rt.lastRing !== ring || !rt.catalog) {
    rt.lastRing = ring;
    rt.ctx = isFullRingSpec(ring) ? sharedRingContext(ring) : null;
    rt.catalog = generateFaunaCatalog(ring);
    rt.defaultGround = defaultGroundForRing(ring);
    rt.seasonCycle =
      hasValidLightConfig(ring.light) && typeof ring.seed === 'bigint'
        ? deriveSeasonCycle(ring)
        : null;
    rt.lastSeasonPhase = 0;
    if (!rt.explicitEcology) {
      rt.ecology = getEcologyGrid(world);
    }
    rt.creatures.count = 0;
    rt.herds.count = 0;
    rt.scatterCount = 0;
    rt.beckonCount = 0;
    rt.sootheCount = 0;
    rt.hasBeckonOrigin = false;
    resetFaunaWindowState(rt.window);
    rt.hasLastPlayerPos = false;
    rt.hasLightSample = false;
    rt.lastLightClockS = Number.NaN;
    rt.hasClimateSample = false;
    rt.ecoSlotCatalog = null;
    rt.ecoSlotGrid = null;
    rt.cachedRingSeedValue = undefined;
    rt.seedAngleCatalog = null;
    rt.seedAngleRingSeedU32 = Number.NaN;
    rt.cachedOptBPairs = resolveFaunaOptionBBandPairs(ring);
    rt.cachedCellsAround = rt.ctx
      ? Math.max(1, Math.round(rt.ctx.tilesAround0 / TILES_PER_FAUNA_CELL))
      : 1;
    let maxCruise = 0;
    for (let s = 0; s < rt.catalog.species.length; s++) {
      const spd = rt.catalog.species[s]?.cruiseSpeedMps ?? 0;
      if (Number.isFinite(spd) && spd > maxCruise) maxCruise = spd;
    }
    rt.matGuard.maxEntitySpeedMps = maxCruise * 4 + 35;
    rt.matGuard.valid = false;
    invalidateFaunaTileCache(rt);
    resetSteeringGroundCache(rt.groundCache, rt.residency);
    obs.event('sim.fauna.init', exportCatalogSummary(rt.catalog));
  }
  if (!rt.ctx) return;

  // Auto-sync live `?flags=ecology` grid when caller did not install a manual provider override.
  if (!rt.explicitEcology) {
    const liveEcology = getEcologyGrid(world);
    if (liveEcology !== rt.ecology) {
      rt.ecology = liveEcology;
      rt.ecoSlotGrid = null;
      rt.matGuard.valid = false;
      resetFaunaWasmResidency(rt.residency);
      resetFaunaWindowState(rt.window);
    }
  }

  const totalTs0 = rt.ctx.tilesAround0;
  const rawPosTs0 = world.view.pos.ts0;
  const rawPosS = world.view.pos.s;
  if (
    rawPosTs0 >= 0 &&
    rawPosTs0 < totalTs0 &&
    rawPosS >= 0 &&
    rawPosS < TILE_BASE_M &&
    Number.isFinite(world.view.pos.u) &&
    Number.isFinite(world.view.pos.h)
  ) {
    wrappedQueryPos.ts0 = rawPosTs0 === 0 ? 0 : rawPosTs0;
    wrappedQueryPos.s = rawPosS === 0 ? 0 : rawPosS;
    wrappedQueryPos.u = world.view.pos.u;
    wrappedQueryPos.h = world.view.pos.h;
  } else {
    wrapPosModRing(world.view.pos, C, wrappedQueryPos);
  }
  const pos = wrappedQueryPos;
  const cellsAround = rt.cachedCellsAround;
  const seasonPhase = seasonPhaseAt(rt, ring, world.clock.timeS);
  rt.lastSeasonPhase = seasonPhase;
  rt.lastMigrationBiasRad = ringSeedMigrationBias(rt, ring, seasonPhase);
  const seasonBucket = Math.floor(seasonPhase * 16);

  const windowTarget = selectCenterCellWithHysteresis(
    rt.window,
    ring,
    pos.ts0,
    pos.s,
    pos.u,
    totalTs0,
    cellsAround,
    seasonBucket,
    rt.windowTarget,
  );
  const movedCells = windowTarget.shouldReload;

  if (movedCells) {
    reloadLocalHerds(
      rt,
      ring,
      windowTarget.centerCellS,
      windowTarget.centerCellU,
      seasonBucket,
      cellsAround,
    );
  }

  let playerSpeed = 0;
  if (rt.hasLastPlayerPos) {
    if (
      pos.ts0 === rt.lastPlayerPos.ts0 &&
      pos.s === rt.lastPlayerPos.s &&
      pos.u === rt.lastPlayerPos.u
    ) {
      playerSpeed = 0;
    } else {
      const pDs = deltaPosSFast(
        rt.lastPlayerPos.ts0,
        rt.lastPlayerPos.s,
        pos.ts0,
        pos.s,
        C,
        C * 0.5,
        totalTs0,
        totalTs0 * 0.5,
      );
      const pDu = pos.u - rt.lastPlayerPos.u;
      const spd = faunaHypot2(pDs, pDu) / dtS;
      playerSpeed = Number.isFinite(spd) ? spd : 0;
      rt.lastPlayerPos.ts0 = pos.ts0;
      rt.lastPlayerPos.s = pos.s;
      rt.lastPlayerPos.u = pos.u;
      rt.lastPlayerPos.h = pos.h;
    }
  } else {
    copyPos(pos, rt.lastPlayerPos);
    rt.hasLastPlayerPos = true;
  }

  const tS = Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0;
  const timeJumped = !Number.isFinite(rt.lastLightClockS) || Math.abs(tS - rt.lastLightClockS) > 30;
  if (!rt.hasLightSample || movedCells || timeJumped || (world.tick & 7) === 0) {
    if (hasValidLightConfig(ring.light)) {
      const rawAbsS = pos.ts0 * TILE_BASE_M + pos.s;
      const absS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, C) : 0;
      const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
      const safeU = halfW > 0 ? Math.max(-halfW, Math.min(halfW, pos.u)) : 0;
      try {
        lightAtInto(ring, absS, safeU, tS, rt.lightSample, getArtificialRepairedMask(world));
        const rawDot = rt.lightSample.sunDirLocal[2];
        const vis = rt.lightSample.sunVisible;
        if (Number.isFinite(rawDot) && Number.isFinite(vis)) {
          rt.lastSunDotUp =
            rawDot < 0 ? rawDot : vis >= 0.05 ? rawDot * vis : rawDot * vis - (1 - vis / 0.05);
        } else {
          rt.lastSunDotUp = 1;
        }
      } catch {
        rt.lastSunDotUp = 1;
      }
    } else {
      rt.lastSunDotUp = 1;
    }
    rt.lastLightClockS = tS;
    rt.hasLightSample = true;
  }

  syncClimateAndWeather(world, rt, ring, pos, movedCells);

  materializeAndCull(rt, ring, pos, movedCells, dtS);

  const herdsAdvanced = steerResidentHerdsSeasonalAndBeckon(
    rt,
    ring,
    seasonPhase,
    dtS,
    Math.min(dtS, 0.25),
  );

  stepCreaturesInPlace(
    rt.creatures,
    rt.herds,
    rt.catalog,
    pos,
    playerSpeed,
    rt.lastSunDotUp,
    rt.ctx.waterLevelM,
    rt.ctx.halfWidthM,
    C,
    rt.ctx.tilesAround0,
    world.tick,
    dtS,
    rt.customGround ?? rt.defaultGround,
    rt.groundCache,
    herdsAdvanced,
    rt.residency,
  );
}
