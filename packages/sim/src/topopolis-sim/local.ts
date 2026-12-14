// Zero-allocation fixed-capacity 96-slot SoA local entity population & river-current
// advector within 600 m of `world.view.pos` on `topopolis-v1` habitats.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  type RingContext,
  type TopopolisBiosphereState,
  topopolisRiverCentreNorm,
  topopolisRiverLaneSample,
} from '@arcward/worldgen';
import {
  TOPOPOLIS_LOCAL_ENTITY_KINDS,
  TOPOPOLIS_SIM_LOCAL_RADIUS_M,
  TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES,
  type TopopolisLocalEntityBuffer,
} from './types.ts';

function slotKindForIndex(slot: number): number {
  if (slot < 16) return 0; // amphibious-cohort
  if (slot < 32) return 1; // catamaran
  if (slot < 48) return 2; // paddle-barge
  if (slot < 64) return 3; // apex-predator (dusk/nocturnal active)
  if (slot < 76) return 4; // enforcement-patrol
  if (slot < 86) return 5; // maintenance-drone
  return 6; // landmark-node
}

/** Allocates a reusable fixed-capacity 96-slot SoA local entity buffer. */
export function createTopopolisLocalEntityBuffer(): TopopolisLocalEntityBuffer {
  const cap = TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES;
  return {
    capacity: cap,
    count: 0,
    originAbsSM: 0,
    originUM: 0,
    kind: new Uint8Array(cap),
    lane: new Int8Array(cap),
    active: new Uint8Array(cap),
    isNightActive: new Uint8Array(cap),
    sM: new Float64Array(cap),
    uM: new Float32Array(cap),
    speedMS: new Float32Array(cap),
    headingRad: new Float32Array(cap),
    thermalLoad: new Float32Array(cap),
  };
}

function seedSlotAroundView(
  buf: TopopolisLocalEntityBuffer,
  slot: number,
  viewAbsSM: number,
  viewUM: number,
  ctx: RingContext,
): void {
  const circumferenceM = Math.max(1, ctx.spec.circumferenceM);
  const halfW = Math.max(100, ctx.halfWidthM);
  const kindIdx = slotKindForIndex(slot);
  const lane = slot % 4;
  const pseudoA = ((Math.imul(slot + 17, 2654435761) >>> 0) / 0x1_0000_0000) * 2 - 1;
  const pseudoB = ((Math.imul(slot + 53, 2246822519) >>> 0) / 0x1_0000_0000) * 2 - 1;

  const radius = TOPOPOLIS_SIM_LOCAL_RADIUS_M * 0.78;
  let u = Math.max(-halfW, Math.min(halfW, viewUM + pseudoB * radius));
  let sAbs = floorMod(viewAbsSM + pseudoA * radius * 0.5, circumferenceM);

  // Align waterborne craft and aquatic predators toward live counter-flowing river channels near view.
  if (kindIdx === 1 || kindIdx === 2) {
    const centreNorm = topopolisRiverCentreNorm(ctx, lane, u);
    const bankOffsetM = pseudoA * 0.008 * circumferenceM;
    const candidateS = floorMod(centreNorm * circumferenceM + bankOffsetM, circumferenceM);
    const deltaS =
      floorMod(candidateS - viewAbsSM + circumferenceM * 0.5, circumferenceM) -
      circumferenceM * 0.5;
    if (Math.abs(deltaS) <= radius) {
      sAbs = candidateS;
    } else {
      u = Math.max(-halfW, Math.min(halfW, viewUM + pseudoA * radius * 0.65));
      sAbs = floorMod(viewAbsSM + pseudoB * 80, circumferenceM);
    }
  }

  buf.kind[slot] = kindIdx;
  buf.lane[slot] = lane;
  buf.active[slot] = 1;
  buf.sM[slot] = sAbs;
  buf.uM[slot] = u;
}

/**
 * Updates all 96 local interactive entity slots inside `<= 600 m` of `viewPos` with zero heap allocations.
 */
export function stepTopopolisLocalEntities(
  buf: TopopolisLocalEntityBuffer,
  ctx: RingContext,
  biosphere: TopopolisBiosphereState,
  viewPos: Readonly<RingPos>,
  dtS: number,
): void {
  const circumferenceM = Math.max(1, ctx.spec.circumferenceM);
  const halfW = Math.max(100, ctx.halfWidthM);
  const ts0 = Number.isFinite(viewPos.ts0) ? viewPos.ts0 : 0;
  const sLocal = Number.isFinite(viewPos.s) ? viewPos.s : 0;
  const viewAbsSM = floorMod(ts0 * TILE_BASE_M + sLocal, circumferenceM);
  const viewUM = Number.isFinite(viewPos.u) ? Math.max(-halfW, Math.min(halfW, viewPos.u)) : 0;
  const safeDt = Math.max(0, Math.min(2, Number.isFinite(dtS) ? dtS : 0));

  const needsInitialFill = buf.count === 0;
  buf.originAbsSM = viewAbsSM;
  buf.originUM = viewUM;

  const segCount = Math.max(1, biosphere.segments.length);
  const rawSegFrac = (viewUM / (2 * halfW) + 0.5) * segCount;
  const viewSegIdx = Math.max(0, Math.min(segCount - 1, Math.floor(rawSegFrac)));
  const seg = biosphere.segments[viewSegIdx] ?? biosphere.segments[0];
  const nightPhase = seg ? !seg.isDayPhase || seg.baffleOcclusion >= 0.42 : false;
  const enforceActive = biosphere.governor.enforcementAuxiliaries >= 0.25;
  const segTempLoad = seg ? seg.amphibious.thermalLoad : 0.3;

  let activeCount = 0;
  for (let i = 0; i < buf.capacity; i++) {
    if (needsInitialFill) {
      seedSlotAroundView(buf, i, viewAbsSM, viewUM, ctx);
    }
    const kindIdx = buf.kind[i] ?? 0;
    const laneIdx = Math.abs(buf.lane[i] ?? 0) % 4;

    // Recycle out-of-range (> 600 m) entities cleanly into the view bubble.
    let sAbs = buf.sM[i] ?? viewAbsSM;
    let u = buf.uM[i] ?? viewUM;
    let ds =
      floorMod(sAbs - viewAbsSM + circumferenceM * 0.5, circumferenceM) - circumferenceM * 0.5;
    let du = u - viewUM;
    if (ds * ds + du * du > TOPOPOLIS_SIM_LOCAL_RADIUS_M * TOPOPOLIS_SIM_LOCAL_RADIUS_M) {
      seedSlotAroundView(buf, i, viewAbsSM, viewUM, ctx);
      sAbs = buf.sM[i] ?? viewAbsSM;
      u = buf.uM[i] ?? viewUM;
      ds = floorMod(sAbs - viewAbsSM + circumferenceM * 0.5, circumferenceM) - circumferenceM * 0.5;
      du = u - viewUM;
      if (ds * ds + du * du > TOPOPOLIS_SIM_LOCAL_RADIUS_M * TOPOPOLIS_SIM_LOCAL_RADIUS_M) {
        sAbs = viewAbsSM;
        u = viewUM;
      }
    }

    const sNorm = sAbs / circumferenceM;
    const sample = topopolisRiverLaneSample(ctx, sNorm, u);
    const laneState = seg?.lanes[laneIdx];
    const impellerScale = laneState ? laneState.impellerOutput : 1;
    const baseLaneFlow = laneState ? laneState.flowSpeedMS : 1.8;
    const dirSign: -1 | 1 = laneIdx % 2 === 0 ? 1 : -1;
    const gorgeSurge = sample.inChannel ? sample.barrierT * 1.1 * impellerScale : 0;
    const riverSpeedMS = baseLaneFlow + gorgeSurge;

    let isActive = 1;
    let isNight = 0;
    let speed = 0;
    let heading = 0;

    if (kindIdx === 0) {
      // amphibious-cohort
      speed = seg?.amphibious.isAquatic ? riverSpeedMS * 0.9 : 2.6;
      heading = seg?.amphibious.isAquatic ? (dirSign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5) : 0;
      buf.thermalLoad[i] = segTempLoad;
    } else if (kindIdx === 1 || kindIdx === 2) {
      // catamaran / paddle-barge riding counter-flowing river lanes
      const craftMult = kindIdx === 1 ? 1.15 : 0.72;
      speed = riverSpeedMS * craftMult;
      u = Math.max(-halfW, Math.min(halfW, u + dirSign * speed * safeDt));
      heading = dirSign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      buf.thermalLoad[i] = 0.1;
    } else if (kindIdx === 3) {
      // dusk / nocturnal apex predator
      isNight = nightPhase ? 1 : 0;
      isActive = nightPhase ? 1 : 0;
      speed = nightPhase ? 5.2 : 0.4;
      sAbs = floorMod(sAbs + (i % 2 === 0 ? 1 : -1) * speed * safeDt * 0.3, circumferenceM);
      heading = i % 2 === 0 ? 0 : Math.PI;
      buf.thermalLoad[i] = nightPhase ? 0.52 : 0.18;
    } else if (kindIdx === 4) {
      // enforcement patrol
      isActive = enforceActive ? 1 : 0;
      speed = enforceActive ? 3.2 : 0;
      u = Math.max(-halfW, Math.min(halfW, u + dirSign * speed * safeDt * 0.25));
      heading = dirSign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      buf.thermalLoad[i] = 0.25;
    } else if (kindIdx === 5) {
      // gorge maintenance drone
      speed = 4.4;
      sAbs = floorMod(sAbs + dirSign * speed * safeDt * 0.4, circumferenceM);
      heading = 0;
      buf.thermalLoad[i] = 0.2;
    } else {
      // stationary landmark node
      speed = 0;
      heading = 0;
      buf.thermalLoad[i] = 0;
    }

    // Clamp post-step radius strictly inside <= 600 m.
    const postDs =
      floorMod(sAbs - viewAbsSM + circumferenceM * 0.5, circumferenceM) - circumferenceM * 0.5;
    const postDu = u - viewUM;
    if (
      postDs * postDs + postDu * postDu >
      TOPOPOLIS_SIM_LOCAL_RADIUS_M * TOPOPOLIS_SIM_LOCAL_RADIUS_M
    ) {
      u = viewUM + postDu * 0.5;
    }

    buf.sM[i] = sAbs;
    buf.uM[i] = u;
    buf.speedMS[i] = speed;
    buf.headingRad[i] = heading;
    buf.active[i] = isActive;
    buf.isNightActive[i] = isNight;
    if (isActive) activeCount++;
  }

  buf.count = activeCount;
}

/** Resolves string label for a numeric entity kind index in `TopopolisLocalEntityBuffer`. */
export function topopolisLocalEntityKindLabel(kindIdx: number): string {
  return TOPOPOLIS_LOCAL_ENTITY_KINDS[kindIdx] ?? 'landmark-node';
}
