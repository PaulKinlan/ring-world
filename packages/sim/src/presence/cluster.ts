// Exact float64 ring-angle, chord-distance, and deterministic beacon clustering for ring-wide
// player presence (docs/tasks/sky-arch-beacons.md, 01-physics-and-scale.md, 21-player-movement-and-camera.md).
// Pure standard JS: zero Date.now(), zero Math.random(), zero DOM globals (Durable Object safe).
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  ARCH_CLUSTER_MERGE_PHI_RAD,
  ARCH_MIN_PHI_RAD,
  type ClusterPresenceOptions,
  isValidPresenceActivity,
  MAX_PRESENCE_CLUSTERS,
  PRESENCE_STALE_TTL_S,
  type PresenceActivity,
  type PresenceCluster,
  type PresenceHeartbeat,
  REGIONAL_FILTER_MAX_M,
} from './types.ts';

const TWO_PI = Math.PI * 2;

function isFinitePos(pos: RingPos): boolean {
  return (
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function wrapPhiRad(phi: number): number {
  let wrapped = floorMod(phi + Math.PI, TWO_PI) - Math.PI;
  // Normalise -pi to +pi so angular offset lies strictly in (-pi, pi].
  if (wrapped <= -Math.PI) wrapped += TWO_PI;
  if (wrapped > Math.PI) wrapped -= TWO_PI;
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Converts normalised ring coordinates `(sNorm in [0, 1), uNorm in [-1, 1])` into a canonical
 * float64 `RingPos` using `floorMod` and `TILE_BASE_M`, safe across the `s = 0` seam and
 * great-ring circumferences (`R ~ 1.53e11 m`).
 */
export function ringPosFromNorm(
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  sNorm: number,
  uNorm: number,
  hM = 0,
): RingPos {
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safeSNorm = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeUNorm = Number.isFinite(uNorm) ? Math.min(1, Math.max(-1, uNorm)) : 0;
  const safeH = Number.isFinite(hM) ? hM : 0;

  const tiles = C / TILE_BASE_M;
  const totalTiles = floorMod(safeSNorm * tiles, tiles);
  let ts0 = Math.floor(totalTiles);
  let s = (totalTiles - ts0) * TILE_BASE_M;
  // Guard float64 boundary where floorMod(-eps, tiles) === tiles.
  if (!(ts0 >= 0 && ts0 < tiles)) {
    ts0 = 0;
    s = 0;
  }
  return {
    ts0,
    s,
    u: safeUNorm * (W * 0.5),
    h: safeH,
  };
}

/**
 * Computes exact signed angular offset `phiRad in (-pi, pi]` and straight-line chord distance
 * `chordDistanceM = hypot(2 * R * sin(|phi| / 2), du)` across the `s = 0` seam using float64
 * `deltaPosS` (matches `01-physics-and-scale.md` and `21-player-movement-and-camera.md`).
 */
export function angularOffsetAndChordM(
  spec: Pick<RingSpec, 'radiusM' | 'circumferenceM'>,
  viewerPos: RingPos,
  targetPos: RingPos,
): { readonly phiRad: number; readonly chordDistanceM: number } {
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !isFinitePos(viewerPos) || !isFinitePos(targetPos)) {
    return { phiRad: 0, chordDistanceM: Number.NaN };
  }
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : C / TWO_PI;
  const ds = deltaPosS(viewerPos, targetPos, C);
  const phiRad = wrapPhiRad((ds / C) * TWO_PI);
  const arcChordM = 2 * R * Math.sin(Math.abs(phiRad) * 0.5);
  const du = targetPos.u - viewerPos.u;
  return {
    phiRad,
    chordDistanceM: Math.hypot(arcChordM, du),
  };
}

interface MutableGroup {
  sector: string;
  count: number;
  anchorWeight: number;
  exactPos: RingPos | null;
  sNorm: number;
  uNorm: number;
  phiRad: number;
  chordDistanceM: number;
  isOverheadArch: boolean;
  hasRally: boolean;
  walkCount: number;
  glideCount: number;
  campCount: number;
  rallyCount: number;
}

function primaryActivityFor(g: MutableGroup): PresenceActivity {
  if (g.rallyCount > 0) return 'rally';
  let best: PresenceActivity = 'walking';
  let bestCount = g.walkCount;
  if (g.glideCount >= bestCount && g.glideCount > 0) {
    best = 'gliding';
    bestCount = g.glideCount;
  }
  if (g.campCount >= bestCount && g.campCount > 0) {
    best = 'camped';
  }
  return best;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function mergeGroupInto(dst: MutableGroup, src: MutableGroup): void {
  const dstHadRally = dst.hasRally;
  dst.count += src.count;
  dst.hasRally = dstHadRally || src.hasRally;
  dst.walkCount += src.walkCount;
  dst.glideCount += src.glideCount;
  dst.campCount += src.campCount;
  dst.rallyCount += src.rallyCount;

  const srcWinsAnchor =
    (src.hasRally && !dstHadRally) ||
    (src.hasRally === dstHadRally &&
      (src.anchorWeight > dst.anchorWeight ||
        (src.anchorWeight === dst.anchorWeight && compareAscii(src.sector, dst.sector) < 0)));

  if (srcWinsAnchor) {
    dst.sector = src.sector;
    dst.anchorWeight = src.anchorWeight;
    dst.exactPos = src.exactPos;
    dst.sNorm = src.sNorm;
    dst.uNorm = src.uNorm;
    dst.phiRad = src.phiRad;
    dst.chordDistanceM = src.chordDistanceM;
  }
}

/**
 * Filters, aggregates, and deterministically ranks ring-wide presence heartbeats into at most
 * `maxClusters` (`24` default) readable beacon / overhead-arch constellation nodes.
 */
export function clusterPresenceBeacons(
  spec: Pick<RingSpec, 'radiusM' | 'circumferenceM' | 'widthM'>,
  viewerPos: RingPos,
  heartbeats: readonly PresenceHeartbeat[],
  options: ClusterPresenceOptions,
): PresenceCluster[] {
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !isFinitePos(viewerPos) ||
    !Number.isFinite(options.simTimeS)
  ) {
    return [];
  }

  const filter = options.filter ?? 'all';
  const maxClusters =
    options.maxClusters !== undefined && Number.isFinite(options.maxClusters)
      ? Math.max(0, Math.floor(options.maxClusters))
      : MAX_PRESENCE_CLUSTERS;
  if (maxClusters === 0 || heartbeats.length === 0) return [];

  const staleTtlS =
    options.staleTtlS !== undefined && Number.isFinite(options.staleTtlS)
      ? Math.max(0, options.staleTtlS)
      : PRESENCE_STALE_TTL_S;
  const archMinPhiRad =
    options.archMinPhiRad !== undefined && Number.isFinite(options.archMinPhiRad)
      ? Math.max(0, options.archMinPhiRad)
      : ARCH_MIN_PHI_RAD;
  const archMergePhiRad =
    options.archMergePhiRad !== undefined && Number.isFinite(options.archMergePhiRad)
      ? Math.max(0, options.archMergePhiRad)
      : ARCH_CLUSTER_MERGE_PHI_RAD;
  const regionalMaxM =
    options.regionalMaxM !== undefined && Number.isFinite(options.regionalMaxM)
      ? Math.max(0, options.regionalMaxM)
      : REGIONAL_FILTER_MAX_M;

  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : C / TWO_PI;
  const twoR = 2 * R;
  const halfW = W * 0.5;
  const tiles = C / TILE_BASE_M;
  const viewerSNorm = floorMod((viewerPos.ts0 + viewerPos.s / TILE_BASE_M) / tiles, 1);

  // 1. Validate heartbeats and merge same-sector records before computing trig/chord distances.
  const bySector = new Map<string, MutableGroup>();
  for (let i = 0; i < heartbeats.length; i++) {
    const hb = heartbeats[i];
    if (!hb) continue;
    const sector = hb.sector;
    if (typeof sector !== 'string' || sector.length === 0) continue;
    const activity = hb.activity;
    if (!isValidPresenceActivity(activity)) continue;
    if (
      !Number.isFinite(hb.sNorm) ||
      !Number.isFinite(hb.uNorm) ||
      !Number.isFinite(hb.updatedSimS)
    ) {
      continue;
    }
    if (options.simTimeS - hb.updatedSimS > staleTtlS) continue;

    const rawCount = hb.count === undefined ? 1 : hb.count;
    if (!Number.isFinite(rawCount) || rawCount <= 0) continue;
    const count = Math.floor(rawCount);
    if (count <= 0) continue;

    const sNorm = hb.sNorm >= 0 && hb.sNorm < 1 ? hb.sNorm : floorMod(hb.sNorm, 1);
    const uNorm = Math.min(1, Math.max(-1, hb.uNorm));
    const isRally = activity === 'rally';
    const exactPos = isRally && hb.exactPos && isFinitePos(hb.exactPos) ? hb.exactPos : null;

    const existing = bySector.get(sector);
    if (!existing) {
      bySector.set(sector, {
        sector,
        count,
        anchorWeight: count,
        exactPos,
        sNorm,
        uNorm,
        phiRad: 0,
        chordDistanceM: 0,
        isOverheadArch: false,
        hasRally: isRally,
        walkCount: activity === 'walking' ? count : 0,
        glideCount: activity === 'gliding' ? count : 0,
        campCount: activity === 'camped' ? count : 0,
        rallyCount: isRally ? count : 0,
      });
    } else {
      existing.count += count;
      if (activity === 'walking') existing.walkCount += count;
      else if (activity === 'gliding') existing.glideCount += count;
      else if (activity === 'camped') existing.campCount += count;
      else existing.rallyCount += count;

      if (isRally && !existing.hasRally) {
        existing.hasRally = true;
        existing.anchorWeight = count;
        existing.exactPos = exactPos;
        existing.sNorm = sNorm;
        existing.uNorm = uNorm;
      } else if (isRally === existing.hasRally && count > existing.anchorWeight) {
        existing.anchorWeight = count;
        existing.exactPos = exactPos;
        existing.sNorm = sNorm;
        existing.uNorm = uNorm;
      }
    }
  }

  // 2. Compute float64 angular offset & chord distance once per unique sector, then filter.
  const nearGroups: MutableGroup[] = [];
  const archGroups: MutableGroup[] = [];
  for (const g of bySector.values()) {
    let phiRad: number;
    let du: number;
    if (g.exactPos !== null) {
      const ds = deltaPosS(viewerPos, g.exactPos, C);
      phiRad = wrapPhiRad((ds / C) * TWO_PI);
      du = g.exactPos.u - viewerPos.u;
    } else {
      let dSNorm = g.sNorm - viewerSNorm;
      if (dSNorm <= -0.5) dSNorm += 1;
      else if (dSNorm > 0.5) dSNorm -= 1;
      phiRad = dSNorm * TWO_PI;
      if (phiRad <= -Math.PI) phiRad += TWO_PI;
      du = g.uNorm * halfW - viewerPos.u;
    }
    const arcChordM = twoR * Math.sin(Math.abs(phiRad) * 0.5);
    const chordDistanceM = Math.hypot(arcChordM, du);
    if (!Number.isFinite(chordDistanceM)) continue;

    g.phiRad = phiRad;
    g.chordDistanceM = chordDistanceM;
    g.isOverheadArch = Math.abs(phiRad) >= archMinPhiRad;

    if (filter === 'arch' && !g.isOverheadArch) continue;
    if (filter === 'regional' && chordDistanceM > regionalMaxM) continue;
    if (g.isOverheadArch) archGroups.push(g);
    else nearGroups.push(g);
  }

  // 3. Merge nearby overhead-arch clusters within `archMergePhiRad` (including across +-pi seam).
  let mergedArch: MutableGroup[] = archGroups;
  if (archMergePhiRad > 0 && archGroups.length > 1) {
    archGroups.sort((a, b) => a.phiRad - b.phiRad || compareAscii(a.sector, b.sector));
    mergedArch = [];
    for (let i = 0; i < archGroups.length; i++) {
      const next = archGroups[i];
      if (!next) continue;
      const prev = mergedArch[mergedArch.length - 1];
      if (prev && Math.abs(wrapPhiRad(next.phiRad - prev.phiRad)) <= archMergePhiRad) {
        mergeGroupInto(prev, next);
      } else {
        mergedArch.push(next);
      }
    }
    // Check wrap-around seam between the last cluster (+pi) and first cluster (-pi).
    if (mergedArch.length > 1) {
      const first = mergedArch[0];
      const last = mergedArch[mergedArch.length - 1];
      if (first && last && Math.abs(wrapPhiRad(last.phiRad - first.phiRad)) <= archMergePhiRad) {
        mergeGroupInto(first, last);
        mergedArch.pop();
      }
    }
  }

  // 4. Deterministic ranking: rally first, then count desc, then chordDistanceM asc, then ASCII sector.
  const combined = nearGroups.concat(mergedArch);
  combined.sort((a, b) => {
    if (a.hasRally !== b.hasRally) return a.hasRally ? -1 : 1;
    if (a.count !== b.count) return b.count - a.count;
    if (a.chordDistanceM !== b.chordDistanceM) return a.chordDistanceM - b.chordDistanceM;
    return compareAscii(a.sector, b.sector);
  });

  const limit = Math.min(combined.length, maxClusters);
  const out: PresenceCluster[] = new Array(limit);
  for (let i = 0; i < limit; i++) {
    const g = combined[i];
    if (!g) continue;
    const repPos =
      g.exactPos !== null
        ? { ts0: g.exactPos.ts0, s: g.exactPos.s, u: g.exactPos.u, h: g.exactPos.h }
        : ringPosFromNorm(spec, g.sNorm, g.uNorm, 0);
    out[i] = {
      id: `${g.isOverheadArch ? 'arch' : 'near'}:${g.sector}`,
      sector: g.sector,
      count: g.count,
      repPos,
      sNorm: g.sNorm,
      uNorm: g.uNorm,
      phiRad: g.phiRad,
      chordDistanceM: g.chordDistanceM,
      isOverheadArch: g.isOverheadArch,
      primaryActivity: primaryActivityFor(g),
      hasRally: g.hasRally,
    };
  }
  return out;
}
