// Pure-CPU structured spatial radar (`observeSurroundings`), forward obstacle probe
// (`probeForwardStuckHint`), and goal-directed landmark scouting (`scoutCandidates`).
import {
  deltaPosS,
  type Feature,
  floorMod,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type Water,
} from '@arcward/core';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';
import { featuresNear, heightAt, type RingContext } from '@arcward/worldgen';
import { formatCairnPhrase } from '../cairns/phrases.ts';
import { queryVisibleWorldCairns } from '../cairns/state.ts';
import { wrapPos } from '../core/pos.ts';
import type { World } from '../core/types.ts';
import { airDensityAt, ringOmegaRadS, rotatingFrameAccel, safeGravityG } from '../craft/physics.ts';
import { getCraftState } from '../craft/state.ts';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { queryNearbyWorldEchoStones } from '../echo-stones/state.ts';
import { EYE_HEIGHT_M, isFiniteRingPos, STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import { defaultGroundForRing, getPlayerState } from '../player/system.ts';
import { collectThermalColumns } from '../thermals/field.ts';
import { getThermalState } from '../thermals/state.ts';
import { DEFAULT_THERMAL_TUNING } from '../thermals/tuning.ts';
import type { ThermalColumn } from '../thermals/types.ts';
import { SWIM_DEPTH_M } from '../water/controller.ts';
import {
  activeWater,
  getWaterState,
  isSurfaceWater,
  sharedRingContext,
  waterEnabled,
} from '../water/state.ts';
import {
  AGENT_API_VERSION,
  type AgentActorKind,
  type AgentEnvironment,
  type AgentObserveOptions,
  type AgentPose,
  type AgentRadarItem,
  type AgentScoutCandidate,
  type AgentScoutGoal,
  type AgentStuckHint,
  type AgentStuckSuggestion,
  type AgentSurroundings,
  DEFAULT_RADAR_MAX_ITEMS,
  DEFAULT_RADAR_RADIUS_M,
  MAX_RADAR_ITEMS,
} from './types.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_WALKABLE_SLOPE_DEG = 42;
const lightScratch = createLightSample();
const rotScratch = { aS: 0, aU: 0, aH: 0 };

function safeDist2D(ds: number, du: number): number {
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return Number.POSITIVE_INFINITY;
  const sq = ds * ds + du * du;
  if (Number.isFinite(sq) && (sq > 0 || (ds === 0 && du === 0))) {
    return Math.sqrt(sq);
  }
  const ax = Math.abs(ds);
  const ay = Math.abs(du);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry);
}

function safeNormAngleDeg(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  const deg = (rad * RAD_TO_DEG) % 360;
  return deg < 0 ? deg + 360 : deg;
}

function relativeBearingDeg(bearingDeg: number, yawDeg: number): number {
  let diff = (bearingDeg - yawDeg) % 360;
  if (diff <= -180) diff += 360;
  if (diff > 180) diff -= 360;
  return Object.is(diff, -0) ? 0 : diff;
}

function safeGroundHeight(
  ground: Ground | null | undefined,
  ctx: RingContext | null | undefined,
  pos: Readonly<RingPos>,
): number {
  if (ground && typeof ground.heightAt === 'function') {
    try {
      const h = ground.heightAt(pos.ts0, pos.s, pos.u);
      if (Number.isFinite(h)) return h;
    } catch {
      // Fall back to worldgen heightAt below.
    }
  }
  if (ctx) {
    try {
      const h = heightAt(ctx, pos.ts0, pos.s, pos.u);
      if (Number.isFinite(h)) return h;
    } catch {
      return 0;
    }
  }
  return 0;
}

function safeWaterSample(
  water: Water | null | undefined,
  pos: Readonly<RingPos>,
): { depthM: number; surfaceM: number; isWater: boolean } {
  if (!water || typeof water.waterAt !== 'function') {
    return { depthM: 0, surfaceM: Number.NEGATIVE_INFINITY, isWater: false };
  }
  try {
    const sample = water.waterAt(pos.ts0, pos.s, pos.u);
    if (
      sample != null &&
      isSurfaceWater(sample.kind) &&
      Number.isFinite(sample.depthM) &&
      sample.depthM > 0 &&
      Number.isFinite(sample.surfaceM)
    ) {
      return { depthM: sample.depthM, surfaceM: sample.surfaceM, isWater: true };
    }
  } catch {
    // Isolate water provider errors.
  }
  return { depthM: 0, surfaceM: Number.NEGATIVE_INFINITY, isWater: false };
}

function safeAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const raw = wrappedTs0 * TILE_BASE_M + pos.s;
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

function hasValidLightConfig(light: RingSpec['light'] | undefined): boolean {
  if (!light) return false;
  if (light.kind === 'squares') return light.plates != null;
  if (light.kind === 'orbital') return light.orbit != null;
  if (light.kind === 'artificial') return light.artificial != null;
  return false;
}

/**
 * Probes terrain slope, water depth, and rim clearance directly ahead of `originPos` along `yawRad`,
 * plus `±45°` side clearances to produce an actionable `AgentStuckHint`.
 */
export function probeForwardStuckHint(
  ring: RingSpec,
  originPos: Readonly<RingPos>,
  yawRad: number,
  ground: Ground | null,
  water: Water | null,
  ctx: RingContext | null,
  walkableMaxSlopeDeg = DEFAULT_WALKABLE_SLOPE_DEG,
): AgentStuckHint {
  const C = ring.circumferenceM;
  const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
  const maxSlopeDeg =
    Number.isFinite(walkableMaxSlopeDeg) && walkableMaxSlopeDeg > 0 && walkableMaxSlopeDeg < 89
      ? walkableMaxSlopeDeg
      : DEFAULT_WALKABLE_SLOPE_DEG;

  const baseH = safeGroundHeight(ground, ctx, originPos);
  const probeAt = (angleRad: number, distM: number) => {
    const p: RingPos = {
      ts0: originPos.ts0,
      s: originPos.s + Math.cos(angleRad) * distM,
      u: originPos.u + Math.sin(angleRad) * distM,
      h: originPos.h,
    };
    const outOfRim = !Number.isFinite(p.u) || Math.abs(p.u) > maxU;
    wrapPos(p, C);
    const h = outOfRim ? baseH : safeGroundHeight(ground, ctx, p);
    const w = outOfRim
      ? { depthM: 0, surfaceM: Number.NEGATIVE_INFINITY, isWater: false }
      : safeWaterSample(water, p);
    const slopeDeg = Math.atan2(Math.abs(h - baseH), distM) * RAD_TO_DEG;
    const blocked = outOfRim || slopeDeg > maxSlopeDeg || w.depthM > SWIM_DEPTH_M;
    return { blocked, slopeDeg, waterDepthM: w.depthM, dh: h - baseH };
  };

  const nearFwd = probeAt(yawRad, 3);
  const farFwd = probeAt(yawRad, 6);
  const blockedAhead = nearFwd.blocked || farFwd.blocked;
  const slopeDegAhead = Math.max(nearFwd.slopeDeg, farFwd.slopeDeg);
  const waterDepthAheadM = Math.max(nearFwd.waterDepthM, farFwd.waterDepthM);

  if (!blockedAhead) {
    return {
      blockedAhead: false,
      slopeDegAhead: Math.round(slopeDegAhead * 10) / 10,
      waterDepthAheadM: Math.round(waterDepthAheadM * 100) / 100,
      suggest: null,
    };
  }

  const leftClear = !probeAt(yawRad - Math.PI / 4, 4.5).blocked;
  const rightClear = !probeAt(yawRad + Math.PI / 4, 4.5).blocked;
  let suggest: AgentStuckSuggestion;
  if (leftClear && !rightClear) {
    suggest = 'sidestep_left';
  } else if (rightClear && !leftClear) {
    suggest = 'sidestep_right';
  } else if (leftClear && rightClear) {
    suggest = 'sidestep_left';
  } else if (waterDepthAheadM <= SWIM_DEPTH_M && nearFwd.dh > 0 && nearFwd.dh <= 2.2) {
    suggest = 'jump';
  } else {
    suggest = 'flycycle';
  }

  return {
    blockedAhead: true,
    slopeDegAhead: Math.round(slopeDegAhead * 10) / 10,
    waterDepthAheadM: Math.round(waterDepthAheadM * 100) / 100,
    suggest,
  };
}

/**
 * Produces Channel-1 structured spatial awareness (`AgentSurroundings`) from live `World` state:
 * pose, environment/lighting/thermal state, nearest sorted radar contacts (landmarks, explorers,
 * cairns, echo-stones, thermal uplifts, acoustic cues), and forward obstacle `stuckHint`.
 */
export function observeSurroundings(
  world: World,
  opts: AgentObserveOptions = {},
): AgentSurroundings {
  const emptyPose: AgentPose = {
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    yawDeg: 0,
    pitchDeg: 0,
    mode: 'walk',
    craftTier: 'none',
    velS: 0,
    velU: 0,
    velH: 0,
    speedMps: 0,
    aglM: 0,
    grounded: false,
    overWater: false,
    waterMode: 'dry',
  };
  const emptyEnv: AgentEnvironment = {
    dayFraction: 0,
    sunVisible: 0,
    terminatorPhase: 'none',
    thermalLiftMps: 0,
    effectiveG: 1,
    airDensity: 0,
  };
  const emptyStuck: AgentStuckHint = {
    blockedAhead: false,
    slopeDegAhead: 0,
    waterDepthAheadM: 0,
    suggest: null,
  };

  if (
    !world ||
    typeof world !== 'object' ||
    !world.ring ||
    !world.view?.pos ||
    !isFiniteRingPos(world.view.pos) ||
    !Number.isFinite(world.ring.circumferenceM) ||
    !(world.ring.circumferenceM > 0) ||
    !Number.isFinite(world.ring.widthM) ||
    !(world.ring.widthM > 0)
  ) {
    return {
      version: AGENT_API_VERSION,
      tick: world && Number.isFinite(world.tick) ? world.tick : 0,
      simTimeS: world?.clock && Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0,
      pose: emptyPose,
      environment: emptyEnv,
      radar: [],
      stuckHint: emptyStuck,
    };
  }

  const ring = world.ring;
  const C = ring.circumferenceM;
  const simTimeS = Number.isFinite(world.clock?.timeS) ? world.clock.timeS : 0;
  const yaw = Number.isFinite(world.view.yaw) ? world.view.yaw : 0;
  const pitch = Number.isFinite(world.view.pitch) ? world.view.pitch : 0;
  const yawDeg = safeNormAngleDeg(yaw);
  const pitchDeg = Math.round(pitch * RAD_TO_DEG * 10) / 10;

  let ctx: RingContext | null = opts.ctx ?? null;
  if (!ctx) {
    try {
      ctx = sharedRingContext(ring);
    } catch {
      ctx = null;
    }
  }
  let ground: Ground | null = opts.ground ?? null;
  if (!ground) {
    try {
      ground = defaultGroundForRing(ring);
    } catch {
      ground = null;
    }
  }
  const water: Water | null =
    opts.water !== undefined ? opts.water : waterEnabled(world) ? activeWater(world) : null;

  const craft = getCraftState(world);
  const player = getPlayerState(world);
  const waterState = getWaterState(world);
  const thermalState = getThermalState(world);

  const footPos: RingPos = craft?.mounted
    ? { ts0: craft.pos.ts0, s: craft.pos.s, u: craft.pos.u, h: craft.pos.h }
    : {
        ts0: world.view.pos.ts0,
        s: world.view.pos.s,
        u: world.view.pos.u,
        h: world.view.pos.h - EYE_HEIGHT_M,
      };
  wrapPos(footPos, C);

  const groundH = safeGroundHeight(ground, ctx, footPos);
  const waterInfo = safeWaterSample(water, footPos);
  const supportH = waterInfo.isWater ? Math.max(groundH, waterInfo.surfaceM) : groundH;
  const aglRaw = footPos.h - supportH;
  const aglM = Number.isFinite(aglRaw) ? Math.max(0, aglRaw) : 0;

  const velS = craft?.mounted ? craft.velS : (player?.velS ?? 0);
  const velU = craft?.mounted ? craft.velU : (player?.velU ?? 0);
  const velH = craft?.mounted ? craft.velH : (player?.velH ?? 0);
  const speedSq = velS * velS + velU * velU + velH * velH;
  const speedMps = Number.isFinite(speedSq) ? Math.sqrt(speedSq) : 0;

  const pose: AgentPose = {
    pos: footPos,
    yawDeg: Math.round(yawDeg * 10) / 10,
    pitchDeg,
    mode: world.view.mode === 'fly' ? 'fly' : 'walk',
    craftTier: craft?.tier ?? 'none',
    velS: Number.isFinite(velS) ? velS : 0,
    velU: Number.isFinite(velU) ? velU : 0,
    velH: Number.isFinite(velH) ? velH : 0,
    speedMps: Math.round(speedMps * 100) / 100,
    aglM: Math.round(aglM * 100) / 100,
    grounded: craft?.mounted ? craft.grounded : (player?.grounded ?? aglM <= 0.1),
    overWater: craft?.mounted ? craft.overWater : waterInfo.isWater,
    waterMode: waterState?.mode ?? 'dry',
  };

  let dayFraction = 0.5;
  let sunVisible = 1;
  if (hasValidLightConfig(ring.light)) {
    const absSVal = safeAbsS(footPos, C);
    try {
      const df = dayFractionAt(ring, absSVal, simTimeS);
      if (Number.isFinite(df)) dayFraction = df;
    } catch {
      // Keep default dayFraction.
    }
    try {
      lightAtInto(ring, absSVal, footPos.u, simTimeS, lightScratch);
      if (Number.isFinite(lightScratch.sunVisible)) sunVisible = lightScratch.sunVisible;
    } catch {
      // Keep default sunVisible.
    }
  }

  const omega = ringOmegaRadS(ring);
  rotatingFrameAccel(ring.radiusM, omega, footPos.h, pose.velS, pose.velH, rotScratch);
  const effectiveG = Number.isFinite(rotScratch.aH)
    ? -rotScratch.aH / STANDARD_GRAVITY_MPS2
    : safeGravityG(ring);
  const airDensity = airDensityAt(ring, footPos.h);

  const environment: AgentEnvironment = {
    dayFraction: Math.round(dayFraction * 10_000) / 10_000,
    sunVisible: Math.round(sunVisible * 1_000) / 1_000,
    terminatorPhase: thermalState?.terminatorPhase ?? 'none',
    thermalLiftMps:
      thermalState && Number.isFinite(thermalState.liftMps)
        ? Math.round(thermalState.liftMps * 100) / 100
        : 0,
    effectiveG: Math.round(effectiveG * 1_000) / 1_000,
    airDensity: Math.round(airDensity * 1_000) / 1_000,
  };

  const radiusM =
    opts.radiusM !== undefined && Number.isFinite(opts.radiusM) && opts.radiusM > 0
      ? opts.radiusM
      : DEFAULT_RADAR_RADIUS_M;
  const maxItems =
    opts.maxItems !== undefined && Number.isFinite(opts.maxItems) && opts.maxItems > 0
      ? Math.min(MAX_RADAR_ITEMS, Math.floor(opts.maxItems))
      : DEFAULT_RADAR_MAX_ITEMS;

  const items: AgentRadarItem[] = [];
  const pushContact = (
    id: string,
    kind: AgentRadarItem['kind'],
    subkind: string,
    targetPos: RingPos,
    summary: string,
    actorKind?: AgentActorKind,
  ): void => {
    if (!isFiniteRingPos(targetPos)) return;
    const ds = deltaPosS(footPos, targetPos, C);
    const du = targetPos.u - footPos.u;
    const distM = safeDist2D(ds, du);
    if (!Number.isFinite(distM) || distM > radiusM) return;
    const bearingDeg = safeNormAngleDeg(Math.atan2(du, ds));
    const relBearingDeg = relativeBearingDeg(bearingDeg, yawDeg);
    const elevDeltaRaw = targetPos.h - footPos.h;
    const elevDeltaM = Number.isFinite(elevDeltaRaw) ? Math.round(elevDeltaRaw * 10) / 10 : 0;
    const wrappedTarget: RingPos = {
      ts0: targetPos.ts0,
      s: targetPos.s,
      u: targetPos.u,
      h: targetPos.h,
    };
    wrapPos(wrappedTarget, C);
    items.push({
      id,
      kind,
      subkind,
      bearingDeg: Math.round(bearingDeg * 10) / 10,
      relBearingDeg: Math.round(relBearingDeg * 10) / 10,
      distM: Math.round(distM * 10) / 10,
      elevDeltaM,
      summary,
      pos: wrappedTarget,
      ...(actorKind ? { actorKind } : {}),
    });
  };

  // 1. Worldgen notable landmarks.
  let features: readonly Feature[] | null = null;
  if (Array.isArray(opts.featuresOverride)) {
    features = opts.featuresOverride;
  } else if (ctx) {
    try {
      const queried = featuresNear(ctx, footPos, radiusM);
      features = Array.isArray(queried) ? queried : null;
    } catch {
      features = null;
    }
  }
  if (features) {
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      if (!f || !isFiniteRingPos(f.pos)) continue;
      const sizeStr = Number.isFinite(f.sizeM) ? `${Math.round(f.sizeM)}m` : '';
      pushContact(
        `feature:${f.kind}:${f.id}`,
        'landmark',
        f.kind,
        f.pos,
        sizeStr ? `${f.kind} (${sizeStr})` : f.kind,
      );
    }
  }

  // 2. Nearby human & AI agent explorers (from PresenceFeed / RegionShardDO).
  if (Array.isArray(opts.presenceClusters)) {
    for (let i = 0; i < opts.presenceClusters.length; i++) {
      const cl = opts.presenceClusters[i];
      if (!cl || !isFiniteRingPos(cl.repPos)) continue;
      const aKind: AgentActorKind = cl.actorKind === 'agent' ? 'agent' : 'human';
      const label =
        cl.count > 1
          ? `${cl.count} ${aKind}s (${cl.primaryActivity})`
          : `${aKind} (${cl.primaryActivity})`;
      pushContact(cl.id, 'explorer', cl.primaryActivity, cl.repPos, label, aKind);
    }
  }

  // 3. Visible Signal Cairns (MP2 closed vocabulary).
  try {
    const cairns = queryVisibleWorldCairns(world, 16);
    for (let i = 0; i < cairns.length; i++) {
      const vc = cairns[i];
      if (!vc?.cairn) continue;
      pushContact(
        `cairn:${vc.cairn.id}`,
        'cairn',
        vc.cairn.kind,
        vc.cairn.pos,
        formatCairnPhrase(vc.cairn.phrase),
      );
    }
  } catch {
    // Isolate cairn query errors.
  }

  // 4. Nearby Resonance Echo-Stones (MP2 closed vocabulary).
  try {
    const stones = queryNearbyWorldEchoStones(world, radiusM, 12);
    for (let i = 0; i < stones.length; i++) {
      const ns = stones[i];
      if (!ns?.stone) continue;
      pushContact(
        `echo:${ns.stone.id}`,
        'echo_stone',
        ns.stone.cadence,
        ns.stone.pos,
        `${ns.stone.timbre}/${ns.stone.cadence}: ${formatCairnPhrase(ns.stone.phrase)}`,
      );
    }
  } catch {
    // Isolate echo-stone query errors.
  }

  // 5. Optional spatial acoustic cues.
  if (Array.isArray(opts.acousticCues)) {
    for (let i = 0; i < opts.acousticCues.length; i++) {
      const cue = opts.acousticCues[i];
      if (!cue || !isFiniteRingPos(cue.pos)) continue;
      pushContact(`audio:${cue.id}`, 'acoustic', cue.kind, cue.pos, cue.caption || cue.kind);
    }
  }

  items.sort((a, b) => a.distM - b.distM || a.id.localeCompare(b.id));
  if (items.length > maxItems) items.length = maxItems;

  const stuckHint = probeForwardStuckHint(
    ring,
    footPos,
    yaw,
    ground,
    water,
    ctx,
    opts.walkableMaxSlopeDeg,
  );

  return {
    version: AGENT_API_VERSION,
    tick: Number.isFinite(world.tick) ? world.tick : 0,
    simTimeS,
    pose,
    environment,
    radar: items,
    stuckHint,
  };
}

/**
 * Goal-directed scouting helper (`scout_for` tool): ranks nearby landmarks, rim cascades, or
 * explorers matching `goal` by relevance and proximity so agents can pick compelling destinations.
 */
export function scoutCandidates(
  world: World,
  goal: AgentScoutGoal,
  opts: AgentObserveOptions = {},
): AgentScoutCandidate[] {
  if (
    !world ||
    typeof world !== 'object' ||
    !world.ring ||
    !world.view?.pos ||
    !isFiniteRingPos(world.view.pos) ||
    !Number.isFinite(world.ring.circumferenceM) ||
    !(world.ring.circumferenceM > 0)
  ) {
    return [];
  }

  const ring = world.ring;
  const C = ring.circumferenceM;
  const radiusM =
    opts.radiusM !== undefined && Number.isFinite(opts.radiusM) && opts.radiusM > 0
      ? opts.radiusM
      : Math.max(DEFAULT_RADAR_RADIUS_M, 8_000);
  const maxItems =
    opts.maxItems !== undefined && Number.isFinite(opts.maxItems) && opts.maxItems > 0
      ? Math.min(MAX_RADAR_ITEMS, Math.floor(opts.maxItems))
      : 8;

  const obs = observeSurroundings(world, { ...opts, radiusM, maxItems: MAX_RADAR_ITEMS });
  const candidates: AgentScoutCandidate[] = [];

  if (goal === 'rim_cascade') {
    const cols: ThermalColumn[] = [];
    collectThermalColumns(ring, null, obs.pose.pos, radiusM, cols, DEFAULT_THERMAL_TUNING, []);
    const yawDeg = obs.pose.yawDeg;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (col?.kind !== 'cascade' || !isFiniteRingPos(col.pos)) continue;
      const ds = deltaPosS(obs.pose.pos, col.pos, C);
      const du = col.pos.u - obs.pose.pos.u;
      const distM = safeDist2D(ds, du);
      if (!Number.isFinite(distM) || distM > radiusM) continue;
      const bearingDeg = safeNormAngleDeg(Math.atan2(du, ds));
      const relBearingDeg = relativeBearingDeg(bearingDeg, yawDeg);
      const elevDeltaM = Math.round((col.pos.h - obs.pose.pos.h) * 10) / 10;
      const score = col.peakLiftMps / (1 + distM / 1_000);
      candidates.push({
        id: col.id,
        kind: 'thermal',
        subkind: 'cascade',
        pos: col.pos,
        distM: Math.round(distM * 10) / 10,
        bearingDeg: Math.round(bearingDeg * 10) / 10,
        relBearingDeg: Math.round(relBearingDeg * 10) / 10,
        elevDeltaM,
        score: Math.round(score * 1_000) / 1_000,
        summary: `rim cascade (${col.peakLiftMps.toFixed(1)} m/s lift)`,
      });
    }
  } else {
    for (let i = 0; i < obs.radar.length; i++) {
      const item = obs.radar[i];
      if (!item) continue;
      let matchWeight = 0;
      if (goal === 'nearest_explorer' && item.kind === 'explorer') {
        matchWeight = 1.0;
      } else if (goal === 'waterfall' && item.kind === 'landmark' && item.subkind === 'waterfall') {
        matchWeight = 1.0;
      } else if (
        goal === 'overlook' &&
        item.kind === 'landmark' &&
        (item.subkind === 'peak' || item.subkind === 'ridge')
      ) {
        matchWeight = item.elevDeltaM > 0 ? 1.2 : 0.8;
      } else if (
        goal === 'ruin' &&
        item.kind === 'landmark' &&
        (item.subkind === 'ruin' || item.subkind === 'monolith' || item.subkind === 'arch')
      ) {
        matchWeight = 1.0;
      } else if (
        goal === 'transit' &&
        item.kind === 'landmark' &&
        (item.subkind === 'station' || item.subkind === 'transit' || item.subkind === 'port')
      ) {
        matchWeight = 1.0;
      }
      if (matchWeight <= 0) continue;
      const score = matchWeight / (1 + item.distM / 1_000);
      candidates.push({
        id: item.id,
        kind: item.kind,
        subkind: item.subkind,
        pos: item.pos,
        distM: item.distM,
        bearingDeg: item.bearingDeg,
        relBearingDeg: item.relBearingDeg,
        elevDeltaM: item.elevDeltaM,
        score: Math.round(score * 1_000) / 1_000,
        summary: item.summary,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.distM - b.distM || a.id.localeCompare(b.id));
  if (candidates.length > maxItems) candidates.length = maxItems;
  return candidates;
}
