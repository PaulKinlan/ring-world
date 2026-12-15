// Hero Landmark & ruin/station arrival sightline framing (`#5375`, Wave 32).
// Evaluates walkable dry spots 150-600 m from nearby monoliths, portals, spires, or ruins
// with unobstructed terrain line-of-sight, clear foreground horizon, and Option B exclusion.
import { absS, floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  type HeroLandmarkSite,
  heroLandmarksNear,
  isHeroLandmarkPosInOneillWindow,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  type RingContext,
} from '@arcward/worldgen';

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const ARRIVAL_LANDMARK_MIN_M = 150;
const ARRIVAL_LANDMARK_MAX_M = 600;
const ARRIVAL_LANDMARK_IDEAL_M = 280;
const ARRIVAL_MAX_PITCH_RAD = 18 * DEG;
const ARRIVAL_OPTION_B_FRAC = 0.012;
const ARRIVAL_OPTION_B_MARGIN_M = 64;
const ARRIVAL_SIGHTLINE_RADII_M = [260, 380, 180, 480, 560] as const;
const ARRIVAL_VIEWER_OFFSETS_RAD = [
  Math.PI,
  0,
  Math.PI - 25 * DEG,
  Math.PI + 25 * DEG,
  -25 * DEG,
  25 * DEG,
  Math.PI - 55 * DEG,
  Math.PI + 55 * DEG,
  -55 * DEG,
  55 * DEG,
  Math.PI - 90 * DEG,
  Math.PI + 90 * DEG,
  -90 * DEG,
  90 * DEG,
  Math.PI - 125 * DEG,
  Math.PI + 125 * DEG,
] as const;
const ARRIVAL_LOS_FRACTIONS = [0.2, 0.4, 0.6, 0.8] as const;
const ARRIVAL_HERO_CROWN_LIFT_M = 12;
const ARRIVAL_MODEL_CROWN_LIFT_M = 6;
export const ARRIVAL_RIDGE_OPEN_RAD = 8 * DEG;
const MAX_ARRIVAL_TARGETS = 12;
const MAX_ARRIVAL_PROBE_CANDIDATES = 16;
const MAX_ARRIVAL_STRICT_CANDIDATES = 6;
const MAX_PER_TARGET_PROBE_CANDIDATES = 4;
const MAX_ARRIVAL_SIGHTLINE_VERIFY = 12;

/** Terrain, horizon, and placement callbacks shared between `start-view-search` and sightline search. */
export interface ArrivalSightlineEnv {
  readonly spec: RingSpec;
  readonly c: number;
  readonly halfW: number;
  readonly safeWaterM: number;
  readonly eyeM: number;
  readonly openRad: number;
  readonly openScoreLimit: number;
  readonly startPitchRad: number;
  groundAt(s: number, u: number): number;
  probeAt(s: number, u: number): number;
  standsExactly(s: number, u: number): boolean;
  exceedsSlope(at: (s: number, u: number) => number, s: number, u: number, h: number): boolean;
  scanHorizonYaw(
    at: (s: number, u: number) => number,
    s: number,
    u: number,
    eye: number,
    yaw: number,
    limit: number,
  ): number;
}

interface ArrivalTarget {
  absS: number;
  u: number;
  h: number;
  priority: 0 | 1 | 2;
  anchorDistM: number;
}

interface ArrivalSightlineCandidate {
  s: number;
  u: number;
  yaw: number;
  distM: number;
  horizon: number;
  target: ArrivalTarget;
  score: number;
  order: number;
}

/** Excludes O'Neill Option B skylight bay interiors and circumferential seams (including omitted `bands`). */
export function isStartPosInOptionBWindow(
  spec: RingSpec,
  absSM: number,
  circumferenceM: number,
): boolean {
  if (spec.ends !== 'caps') return false;
  const marginM = Math.max(ARRIVAL_OPTION_B_MARGIN_M, circumferenceM * ARRIVAL_OPTION_B_FRAC);
  return isHeroLandmarkPosInOneillWindow(
    spec,
    { ts0: 0, s: floorMod(absSM, circumferenceM) },
    marginM,
  );
}

function shortestAbsDeltaS(fromAbsS: number, toAbsS: number, circumferenceM: number): number {
  let d = floorMod(toAbsS - fromAbsS, circumferenceM);
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

function isSightlineClear(
  at: (s: number, u: number) => number,
  vS: number,
  vU: number,
  eyeH: number,
  dsToT: number,
  duToT: number,
  targetEyeH: number,
): boolean {
  for (const frac of ARRIVAL_LOS_FRACTIONS) {
    if (at(vS + dsToT * frac, vU + duToT * frac) > eyeH + (targetEyeH - eyeH) * frac + 2.0) {
      return false;
    }
  }
  return true;
}

function evaluateSightlineVantage(
  env: ArrivalSightlineEnv,
  at: (s: number, u: number) => number,
  vS: number,
  vU: number,
  target: ArrivalTarget,
  targetH: number,
): { h: number; yaw: number; distM: number; horizon: number } | null {
  if (Math.abs(vU) > env.halfW - 50 || isStartPosInOptionBWindow(env.spec, vS, env.c)) return null;
  const dsToT = shortestAbsDeltaS(floorMod(vS, env.c), target.absS, env.c);
  const duToT = target.u - vU;
  const distM = Math.hypot(dsToT, duToT);
  if (distM < ARRIVAL_LANDMARK_MIN_M || distM > ARRIVAL_LANDMARK_MAX_M) return null;
  if (isStartPosInOptionBWindow(env.spec, vS + dsToT * 0.5, env.c)) return null;
  const h = at(vS, vU);
  if (h <= env.safeWaterM + 1 || env.exceedsSlope(at, vS, vU, h)) return null;
  const eye = h + env.eyeM;
  const crownLiftM = target.priority === 0 ? ARRIVAL_HERO_CROWN_LIFT_M : ARRIVAL_MODEL_CROWN_LIFT_M;
  if (!isSightlineClear(at, vS, vU, eye, dsToT, duToT, targetH + env.eyeM + crownLiftM)) {
    return null;
  }
  const yaw = floorMod(Math.atan2(duToT, dsToT), TWO_PI);
  const horizon = env.scanHorizonYaw(at, vS, vU, eye, yaw, env.openScoreLimit);
  const maxHorizon = Math.max(env.openRad, ARRIVAL_RIDGE_OPEN_RAD);
  return horizon <= maxHorizon ? { h, yaw, distM, horizon } : null;
}

function collectModelTargets(
  ctx: RingContext,
  anchorAbsS: number,
  anchorU: number,
  c: number,
  halfW: number,
  minTileRadius: number,
  maxTileRadius: number,
  seen: Set<string>,
  out: ArrivalTarget[],
): void {
  const tileSizeM = TILE_BASE_M * (1 << MODEL_SITE_TILE_LEVEL);
  const cTs = Math.floor(floorMod(anchorAbsS, c) / tileSizeM);
  const cTu = Math.floor(anchorU / tileSizeM);
  const tilesAround = Math.max(1, Math.round(c / tileSizeM));
  for (let dtu = -maxTileRadius; dtu <= maxTileRadius; dtu++) {
    for (let dts = -maxTileRadius; dts <= maxTileRadius; dts++) {
      if (Math.max(Math.abs(dts), Math.abs(dtu)) < minTileRadius) continue;
      const { sites } = modelSitesFor(ctx, {
        level: MODEL_SITE_TILE_LEVEL,
        ts: floorMod(cTs + dts, tilesAround),
        tu: cTu + dtu,
      });
      for (const site of sites) {
        if (
          (site.modelKind !== 'ruin' && site.modelKind !== 'station') ||
          Math.abs(site.pos.u) > halfW - 50
        ) {
          continue;
        }
        const sAbs = floorMod(absS(site.pos), c);
        if (isStartPosInOptionBWindow(ctx.spec, sAbs, c)) continue;
        const key = `m:${Math.round(sAbs)}:${Math.round(site.pos.u)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          absS: sAbs,
          u: site.pos.u,
          h: site.pos.h,
          priority: site.modelKind === 'ruin' ? 1 : 2,
          anchorDistM: Math.hypot(shortestAbsDeltaS(anchorAbsS, sAbs, c), site.pos.u - anchorU),
        });
      }
    }
  }
}

function gatherArrivalTargets(
  ctx: RingContext,
  anchorPos: RingPos,
  anchorAbsS: number,
  c: number,
  halfW: number,
): ArrivalTarget[] {
  const out: ArrivalTarget[] = [];
  const seen = new Set<string>();
  let heroSites: HeroLandmarkSite[];
  try {
    heroSites = heroLandmarksNear(ctx, anchorPos, 2_400, 12);
    if (heroSites.length < 3) heroSites = heroLandmarksNear(ctx, anchorPos, 6_000, 16);
    if (heroSites.length < 2) heroSites = heroLandmarksNear(ctx, anchorPos, 12_000, 16);
  } catch {
    heroSites = [];
  }
  for (const hl of heroSites) {
    if (Math.abs(hl.pos.u) > halfW - 50) continue;
    const key = `h:${hl.cellS}:${hl.cellU}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      absS: floorMod(absS(hl.pos), c),
      u: hl.pos.u,
      h: hl.pos.h,
      priority: 0,
      anchorDistM: hl.distanceM,
    });
  }
  if (out.length < 4) collectModelTargets(ctx, anchorAbsS, anchorPos.u, c, halfW, 0, 4, seen, out);
  if (out.length < 2) collectModelTargets(ctx, anchorAbsS, anchorPos.u, c, halfW, 5, 8, seen, out);
  out.sort((a, b) => a.priority - b.priority || a.anchorDistM - b.anchorDistM);
  if (out.length > MAX_ARRIVAL_TARGETS) out.length = MAX_ARRIVAL_TARGETS;
  return out;
}

/**
 * Steps through candidate sightline vantage spots near an open arrival anchor until one passes
 * carved line-of-sight and exact placement standing checks.
 */
export function* findArrivalSightlineSteps(
  env: ArrivalSightlineEnv,
  ctx: RingContext,
  baseS: number,
  baseU: number,
  baseH: number,
): Generator<
  void,
  {
    s: number;
    u: number;
    h: number;
    yaw: number;
    horizon: number;
    score: number;
    pitch: number;
  } | null,
  void
> {
  const anchorAbsS = floorMod(baseS, env.c);
  const anchorPos = fromAbsS(anchorAbsS, env.c, baseU, baseH);
  const targets = gatherArrivalTargets(ctx, anchorPos, anchorAbsS, env.c, env.halfW);
  if (targets.length === 0) return null;

  const candidates: ArrivalSightlineCandidate[] = [];
  let strictOpenCount = 0;
  let order = 0;
  for (const target of targets) {
    const tProbeH = Number.isFinite(target.h) ? target.h : env.probeAt(target.absS, target.u);
    let targetHits = 0;
    for (const r of ARRIVAL_SIGHTLINE_RADII_M) {
      for (const theta of ARRIVAL_VIEWER_OFFSETS_RAD) {
        yield;
        const vS = target.absS + Math.cos(theta) * r;
        const vU = target.u + Math.sin(theta) * r;
        const v = evaluateSightlineVantage(env, env.probeAt, vS, vU, target, tProbeH);
        if (!v) continue;
        const ridgePenalty = v.horizon > env.openRad ? 2.0 + v.horizon * 2.0 : 0;
        const score =
          ridgePenalty +
          target.priority * 0.5 +
          target.anchorDistM / 10_000 +
          Math.abs(v.distM - ARRIVAL_LANDMARK_IDEAL_M) / 2_000 +
          (1 - Math.abs(Math.cos(v.yaw))) * 0.25 +
          Math.max(0, v.horizon) * 0.5;
        candidates.push({
          s: floorMod(vS, env.c),
          u: vU,
          yaw: v.yaw,
          distM: v.distM,
          horizon: v.horizon,
          target,
          score,
          order: order++,
        });
        if (v.horizon <= env.openRad) strictOpenCount++;
        targetHits++;
        if (
          strictOpenCount >= MAX_ARRIVAL_STRICT_CANDIDATES ||
          candidates.length >= MAX_ARRIVAL_PROBE_CANDIDATES ||
          targetHits >= MAX_PER_TARGET_PROBE_CANDIDATES
        ) {
          break;
        }
      }
      if (
        strictOpenCount >= MAX_ARRIVAL_STRICT_CANDIDATES ||
        candidates.length >= MAX_ARRIVAL_PROBE_CANDIDATES ||
        targetHits >= MAX_PER_TARGET_PROBE_CANDIDATES
      ) {
        break;
      }
    }
    if (
      strictOpenCount >= MAX_ARRIVAL_STRICT_CANDIDATES ||
      candidates.length >= MAX_ARRIVAL_PROBE_CANDIDATES
    ) {
      break;
    }
  }

  candidates.sort((a, b) => a.score - b.score || a.order - b.order);
  const limit = Math.min(candidates.length, MAX_ARRIVAL_SIGHTLINE_VERIFY);
  for (let i = 0; i < limit; i++) {
    const cand = candidates[i] as ArrivalSightlineCandidate;
    yield;
    const targetGroundH = env.groundAt(cand.target.absS, cand.target.u);
    const v = evaluateSightlineVantage(
      env,
      env.groundAt,
      cand.s,
      cand.u,
      cand.target,
      targetGroundH,
    );
    if (!v || !env.standsExactly(cand.s, cand.u)) continue;
    const elevBias = Math.max(0, Math.atan2(targetGroundH + 10 - (v.h + env.eyeM), v.distM) * 0.4);
    const pitch = Math.min(
      ARRIVAL_MAX_PITCH_RAD,
      Math.max(v.horizon, elevBias, 0) + env.startPitchRad,
    );
    return {
      s: cand.s,
      u: cand.u,
      h: v.h,
      yaw: v.yaw,
      horizon: v.horizon,
      score: cand.score,
      pitch,
    };
  }
  return null;
}
