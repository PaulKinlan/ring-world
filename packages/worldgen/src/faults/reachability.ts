// Access-route reachability verifier for generated repair sites (#4934).
// Walks every site's access path using the generator's own primitives (`heightAt`,
// `foundationHeightAt`, `queryNearbyCaveEntrances`, `caveSampleInto`, `stationsNear`,
// `findTransitRoute`) with deterministic `@arcward/detmath` math only.
import { deltaPosS, isRingFault, type RingFault, type RingPos, TILE_BASE_M } from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import { queryNearbyCaveEntrances } from '../caves/entrances.ts';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import { caveSampleInto } from '../caves/sdf.ts';
import { createCaveSample } from '../caves/types.ts';
import { type RingContext, SEA_LEVEL_M } from '../context/ring-context.ts';
import { needsWorldGeneratorLoad } from '../generators/lazy.ts';
import { heightAt } from '../terrain/layers.ts';
import { ringPosFromAbs, stationsNear } from '../transit/lattice.ts';
import { isTransitRingPosInOneillOptionBWindow } from '../transit/option-b.ts';
import { findTransitRoute } from '../transit/route.ts';
import { FOUNDATION_SHELL_MARGIN_M, foundationHeightAt } from '../volume/foundation.ts';
import type { FaultReachabilityResult } from './types.ts';

const MAX_STANDABLE_SLOPE = 0.65;
const MAX_DIG_COVER_M = 360;
const CAVE_STEP_M = 3.5;
const SURFACE_TOLERANCE_M = 4.5;
const SLOPE_SAMPLE_M = 4;
const INV_TWO_SLOPE_SAMPLE = 1 / (2 * SLOPE_SAMPLE_M);

const scratchCaveSample = createCaveSample();

/** Evaluates terrain elevation and central-difference slope at `(ts0, s, u)`. */
export function sampleSurfaceSlope(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
): { readonly h: number; readonly slope: number } {
  const absS = ts0 * TILE_BASE_M + s;
  const h = heightAt(ctx, ts0, s, u);
  const pSp = ringPosFromAbs(ctx, absS + SLOPE_SAMPLE_M, u, 0);
  const pSm = ringPosFromAbs(ctx, absS - SLOPE_SAMPLE_M, u, 0);
  const hSp = heightAt(ctx, pSp.ts0, pSp.s, u);
  const hSm = heightAt(ctx, pSm.ts0, pSm.s, u);
  const clampU = ctx.halfWidthM - 1;
  const uP = Math.min(clampU, u + SLOPE_SAMPLE_M);
  const uM = Math.max(-clampU, u - SLOPE_SAMPLE_M);
  const hUp = heightAt(ctx, ts0, s, uP);
  const hUm = heightAt(ctx, ts0, s, uM);
  const duSpan = uP - uM;
  const ds = (hSp - hSm) * INV_TWO_SLOPE_SAMPLE;
  const du = duSpan > 1e-3 ? (hUp - hUm) / duSpan : 0;
  return { h, slope: dhypot(ds, du) };
}

function fail(pos: RingPos, reason: string, steps = 0): FaultReachabilityResult {
  return {
    reachable: false,
    steps,
    entryPos: pos,
    horizontalDistanceM: 0,
    verticalDropM: 0,
    reason,
  };
}

function isInOneillWindow(ctx: RingContext, pos: RingPos): boolean {
  if (isCavePosInOneillWindow(ctx.spec, pos.ts0, pos.s)) return true;
  return isTransitRingPosInOneillOptionBWindow(ctx.spec, pos);
}

/**
 * Walks vertically down a real `CaveEntrance` shaft from its surface opening to `sitePos.h`
 * using `caveSampleInto`, confirming continuous dry carved air all the way to the site.
 */
function walkCaveEntranceShaft(
  ctx: RingContext,
  sitePos: RingPos,
  groundH: number,
  foundH: number,
): FaultReachabilityResult | null {
  const nearby = queryNearbyCaveEntrances(ctx, sitePos, 128);
  const circ = ctx.spec.circumferenceM;
  for (let i = 0; i < nearby.length; i++) {
    const hit = nearby[i];
    if (!hit) continue;
    const ent = hit.entrance;
    if (hit.distanceM > ent.radiusM + 1) continue;
    if (ent.topHM < SEA_LEVEL_M - 0.05) continue;
    if (sitePos.h < ent.bottomHM - 0.5 || sitePos.h > ent.topHM + 1) continue;

    // Step down inside the shaft column from just below surface collar to site elevation.
    const startH = Math.min(ent.topHM - 0.5, groundH - 0.5);
    const targetH = sitePos.h;
    const drop = Math.max(0, startH - targetH);
    const stepCount = Math.max(1, Math.ceil(drop / CAVE_STEP_M));
    let clear = true;
    for (let k = 0; k <= stepCount; k++) {
      const frac = stepCount > 0 ? k / stepCount : 1;
      const sampleH = startH - drop * frac;
      caveSampleInto(
        ctx,
        sitePos.ts0,
        sitePos.s,
        sitePos.u,
        sampleH,
        groundH,
        foundH,
        scratchCaveSample,
      );
      if (!(scratchCaveSample.carveM > 0)) {
        clear = false;
        break;
      }
      if (k === stepCount && scratchCaveSample.flooded) {
        clear = false;
        break;
      }
    }
    if (!clear) continue;

    const ds = deltaPosS(ent.pos, sitePos, circ);
    const du = sitePos.u - ent.pos.u;
    return {
      reachable: true,
      steps: stepCount + 1,
      entryPos: ent.pos,
      horizontalDistanceM: dhypot(ds, du),
      verticalDropM: Math.max(0, ent.pos.h - sitePos.h),
      anchorId: `${ent.kind}:${ent.id}`,
    };
  }
  return null;
}

/**
 * Walks the concrete access route to `fault.site` in the generator's own terms and reports
 * whether a player can reach the repair site without crossing Option B glass windows,
 * digging through the indestructible foundation shell, or drowning underwater.
 */
export function verifyFaultSiteReachable(
  ctx: RingContext,
  fault: RingFault,
): FaultReachabilityResult {
  if (!isRingFault(fault)) {
    return fail({ ts0: 0, s: 0, u: 0, h: 0 }, 'invalid RingFault contract');
  }
  const pos = fault.site.pos;
  if (needsWorldGeneratorLoad(ctx.spec)) return fail(pos, 'terrain generator not loaded');
  const circ = ctx.spec.circumferenceM;
  if (
    !Number.isSafeInteger(pos.ts0) ||
    pos.ts0 < 0 ||
    pos.ts0 >= ctx.tilesAround0 ||
    !(pos.s >= 0 && pos.s < TILE_BASE_M)
  ) {
    return fail(pos, 'site RingPos is not normalised to ring tile bounds');
  }
  if (!(Math.abs(pos.u) < ctx.halfWidthM)) {
    return fail(pos, `site u=${pos.u} lies outside ring width ±${ctx.halfWidthM}`);
  }
  if (isInOneillWindow(ctx, pos)) {
    return fail(pos, 'site lies inside an Option B glass window strip');
  }

  const surf = sampleSurfaceSlope(ctx, pos.ts0, pos.s, pos.u);
  const foundH = foundationHeightAt(ctx, pos.ts0, pos.s, pos.u);
  if (!Number.isFinite(surf.h) || !Number.isFinite(foundH)) {
    return fail(pos, 'non-finite terrain or foundation height at site');
  }
  if (pos.h < foundH - 0.05) {
    return fail(pos, `site h=${pos.h} sits beneath indestructible foundation (${foundH})`);
  }

  switch (fault.site.access) {
    case 'cave': {
      const walked = walkCaveEntranceShaft(ctx, pos, surf.h, foundH);
      if (walked) return walked;
      return fail(pos, 'no dry, continuously carved cave entrance shaft reaches cave site');
    }

    case 'transit': {
      const near = stationsNear(ctx, pos, 96);
      for (let i = 0; i < near.length; i++) {
        const st = near[i];
        if (!st) continue;
        const distSurf = dhypot(deltaPosS(st.surfacePos, pos, circ), pos.u - st.surfacePos.u);
        const distVault = dhypot(deltaPosS(st.vaultPos, pos, circ), pos.u - st.vaultPos.u);
        const atSurface =
          distSurf <= 64 && Math.abs(pos.h - st.surfacePos.h) <= SURFACE_TOLERANCE_M;
        const atVault = distVault <= 64 && Math.abs(pos.h - st.vaultPos.h) <= SURFACE_TOLERANCE_M;
        if (!atSurface && !atVault) continue;
        if (st.accessibleFromSurface) {
          return {
            reachable: true,
            steps: atVault ? 3 : 2,
            entryPos: st.surfacePos,
            horizontalDistanceM: distSurf,
            verticalDropM: Math.max(0, st.surfacePos.h - pos.h),
            anchorId: st.id,
          };
        }
        // Check whether a wider accessible station connects to this undercroft station.
        const wider = stationsNear(ctx, st.surfacePos, Math.min(circ * 0.15, 250_000));
        for (let j = 0; j < wider.length; j++) {
          const entry = wider[j];
          if (!entry?.accessibleFromSurface || entry.id === st.id) continue;
          const route = findTransitRoute(ctx, entry.id, st.id, { allowBroken: true });
          if (route && route.hops.length > 0) {
            return {
              reachable: true,
              steps: route.hops.length + 1,
              entryPos: entry.surfacePos,
              horizontalDistanceM: dhypot(
                deltaPosS(entry.surfacePos, pos, circ),
                pos.u - entry.surfacePos.u,
              ),
              verticalDropM: Math.max(0, entry.surfacePos.h - pos.h),
              anchorId: st.id,
            };
          }
        }
      }
      return fail(pos, 'no reachable transit station anchors transit repair site');
    }

    case 'foundation': {
      // Path 1: open starwell / cave shaft reaching down to foundation.
      const shaft = walkCaveEntranceShaft(ctx, pos, surf.h, foundH);
      if (shaft) return shaft;

      // Path 2: accessible transit station vault resting near foundation.
      const near = stationsNear(ctx, pos, 96);
      for (let i = 0; i < near.length; i++) {
        const st = near[i];
        if (!st?.accessibleFromSurface) continue;
        const distVault = dhypot(deltaPosS(st.vaultPos, pos, circ), pos.u - st.vaultPos.u);
        if (distVault <= 64 && Math.abs(pos.h - st.vaultPos.h) <= SURFACE_TOLERANCE_M) {
          return {
            reachable: true,
            steps: 3,
            entryPos: st.surfacePos,
            horizontalDistanceM: distVault,
            verticalDropM: Math.max(0, st.surfacePos.h - pos.h),
            anchorId: st.id,
          };
        }
      }

      // Path 3: dry standable surface directly above diggable plain/basin cover down to foundation.
      if (surf.h < SEA_LEVEL_M - 0.05) {
        return fail(pos, `surface above foundation site is underwater (h=${surf.h})`);
      }
      if (surf.slope > MAX_STANDABLE_SLOPE) {
        return fail(pos, `surface slope ${surf.slope} above foundation site exceeds standable cap`);
      }
      const coverM = surf.h - pos.h;
      if (coverM < -0.5 || coverM > MAX_DIG_COVER_M) {
        return fail(pos, `foundation dig depth ${coverM} m outside [0, ${MAX_DIG_COVER_M}] m`);
      }
      if (pos.h > foundH + 12) {
        return fail(pos, `foundation site h=${pos.h} not seated on foundation (${foundH})`);
      }
      const digSteps = Math.max(2, Math.ceil(Math.max(0, coverM) / 16) + 1);
      return {
        reachable: true,
        steps: digSteps,
        entryPos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: surf.h },
        horizontalDistanceM: 0,
        verticalDropM: Math.max(0, coverM),
        anchorId: `foundation:${pos.ts0}`,
      };
    }

    case 'rim': {
      if (ctx.spec.ends === 'caps' || !(ctx.spec.rimWallHeightM > 0)) {
        return fail(pos, 'rim site placed on ring without open rim walls');
      }
      const near = stationsNear(ctx, pos, 96);
      for (let i = 0; i < near.length; i++) {
        const st = near[i];
        if (st?.kind !== 'rim-terminal') continue;
        const dist = dhypot(deltaPosS(st.surfacePos, pos, circ), pos.u - st.surfacePos.u);
        if (dist <= 64 && Math.abs(pos.h - st.surfacePos.h) <= SURFACE_TOLERANCE_M) {
          return {
            reachable: true,
            steps: 2,
            entryPos: st.surfacePos,
            horizontalDistanceM: dist,
            verticalDropM: 0,
            anchorId: st.id,
          };
        }
      }
      if (surf.h < SEA_LEVEL_M - 0.05) {
        return fail(pos, `rim apron site is submerged (h=${surf.h})`);
      }
      if (surf.slope > MAX_STANDABLE_SLOPE) {
        return fail(pos, `rim apron slope ${surf.slope} exceeds standable cap`);
      }
      if (Math.abs(pos.h - surf.h) > SURFACE_TOLERANCE_M) {
        return fail(pos, `rim site h=${pos.h} detached from surface (${surf.h})`);
      }
      return {
        reachable: true,
        steps: 3,
        entryPos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: surf.h },
        horizontalDistanceM: 0,
        verticalDropM: 0,
        anchorId: `rim:${pos.u >= 0 ? 'north' : 'south'}`,
      };
    }

    case 'surface': {
      // Dry standable surface OR elevated sea-service pylon when local terrain is submerged.
      const onDryGround =
        surf.h >= SEA_LEVEL_M - 0.05 &&
        surf.slope <= MAX_STANDABLE_SLOPE &&
        Math.abs(pos.h - surf.h) <= SURFACE_TOLERANCE_M;
      const onSeaPlatform =
        surf.h < SEA_LEVEL_M &&
        pos.h >= SEA_LEVEL_M + FOUNDATION_SHELL_MARGIN_M &&
        pos.h <= SEA_LEVEL_M + 10;
      if (!onDryGround && !onSeaPlatform) {
        return fail(
          pos,
          `surface site not on dry ground or sea-service platform (h=${pos.h}, surf=${surf.h}, slope=${surf.slope})`,
        );
      }
      return {
        reachable: true,
        steps: 2,
        entryPos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: Math.max(surf.h, SEA_LEVEL_M) },
        horizontalDistanceM: 0,
        verticalDropM: 0,
        anchorId: onDryGround ? 'surface:land' : 'surface:pylon',
      };
    }
  }
}
