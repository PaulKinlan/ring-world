// Exact float64 ring-angle, chord-distance, and deterministic beacon clustering for ring-wide
// player presence (docs/tasks/sky-arch-beacons.md, 01-physics-and-scale.md, 21-player-movement-and-camera.md).
// Pure standard JS: zero Date.now(), zero Math.random(), zero DOM globals (Durable Object safe).
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  ARCH_CLUSTER_MERGE_PHI_RAD,
  ARCH_MIN_PHI_RAD,
  type ClusterPresenceOptions,
  MAX_PRESENCE_CLUSTERS,
  PRESENCE_STALE_TTL_S,
  type PresenceActivity,
  type PresenceCluster,
  type PresenceHeartbeat,
  REGIONAL_FILTER_MAX_M,
} from './types.ts';
import { batchOffsetsAndChordsWasm, projectAndPartitionGroupsWasm } from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const FLAG_OVERHEAD_ARCH = 1;
const FLAG_HAS_RALLY = 2;
const FLAG_EXACT_POS = 4;
const WASM_CLUSTER_THRESHOLD = 512;
const MAX_HEARTBEAT_COUNT = Number.MAX_SAFE_INTEGER;
const MAX_PRESENCE_INPUT = 1_000_000;

function safeDeltaPosS(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (Number.isFinite(b.ts0 - a.ts0)) {
    return deltaPosS(a, b, circumferenceM);
  }
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return Number.NaN;
  const wa: RingPos = { ts0: floorMod(a.ts0, tiles), s: a.s, u: a.u, h: a.h };
  const wb: RingPos = { ts0: floorMod(b.ts0, tiles), s: b.s, u: b.u, h: b.h };
  return deltaPosS(wa, wb, circumferenceM);
}

function resolveTwoR(spec: Pick<RingSpec, 'radiusM'>, circumferenceM: number): number {
  const R =
    Number.isFinite(spec.radiusM) && spec.radiusM > 0 && Number.isFinite(spec.radiusM * 2)
      ? spec.radiusM
      : circumferenceM / TWO_PI;
  return 2 * R;
}

function computeViewerSNorm(viewerPos: RingPos, tiles: number): number {
  const modTs0 = floorMod(viewerPos.ts0, tiles);
  const modS = floorMod(viewerPos.s / TILE_BASE_M, tiles);
  const combined = modTs0 + modS;
  const sNorm = Number.isFinite(combined) ? floorMod(combined / tiles, 1) : 0;
  return Number.isFinite(sNorm) ? sNorm : 0;
}

function isFinitePos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Partial<RingPos>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

function wrapPhiRad(phi: number): number {
  let wrapped = floorMod(phi + Math.PI, TWO_PI) - Math.PI;
  // Normalise -pi to +pi so angular offset lies strictly in (-pi, pi].
  if (wrapped <= -Math.PI) wrapped += TWO_PI;
  if (wrapped > Math.PI) wrapped -= TWO_PI;
  return wrapped === 0 ? 0 : wrapped;
}

/** Fast bounded hypot avoiding C++ variadic Math.hypot overhead for normal float64 magnitudes. */
function fastHypot(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const max = Math.max(ax, ay);
  if (max === 0) return 0;
  if (max > 1e-150 && max < 1e150) {
    return Math.sqrt(a * a + b * b);
  }
  return Math.hypot(a, b);
}

/** Exact shortest angular separation `|wrapPhiRad(a - b)|` for `a, b in (-pi, pi]`. */
function absWrappedPhiDiff(a: number, b: number): number {
  const d = a - b;
  const ad = d >= 0 ? d : -d;
  return ad <= Math.PI ? ad : TWO_PI - ad;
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
  if (!spec || typeof spec !== 'object') {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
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
  if (!spec || typeof spec !== 'object') {
    return { phiRad: 0, chordDistanceM: Number.NaN };
  }
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !isFinitePos(viewerPos) || !isFinitePos(targetPos)) {
    return { phiRad: 0, chordDistanceM: Number.NaN };
  }
  const twoR = resolveTwoR(spec, C);
  const ds = safeDeltaPosS(viewerPos, targetPos, C);
  if (!Number.isFinite(twoR) || !Number.isFinite(ds)) {
    return { phiRad: 0, chordDistanceM: Number.NaN };
  }
  const phiRad = wrapPhiRad((ds / C) * TWO_PI);
  const arcChordM = twoR * Math.sin(Math.abs(phiRad) * 0.5);
  const du = targetPos.u - viewerPos.u;
  return {
    phiRad,
    chordDistanceM: fastHypot(arcChordM, du),
  };
}

// Reusable module-level SoA scratch buffers and open-addressed sector hash table.
// Every string/object slot is cleared before return so nothing leaks across calls.
// All arrays are densely pre-filled (PACKED_ELEMENTS) to avoid V8 hole checks.
let scratchCap = 256;
let gSector: string[] = new Array<string>(scratchCap).fill('');
let gExactPos: (RingPos | null)[] = new Array<RingPos | null>(scratchCap).fill(null);
let gCount = new Float64Array(scratchCap);
let gAnchorWeight = new Float64Array(scratchCap);
let gSNorm = new Float64Array(scratchCap);
let gUNorm = new Float64Array(scratchCap);
let gPhiRad = new Float64Array(scratchCap);
let gChordDistanceM = new Float64Array(scratchCap);
let gFlags = new Uint8Array(scratchCap);
let gWalkCount = new Float64Array(scratchCap);
let gGlideCount = new Float64Array(scratchCap);
let gCampCount = new Float64Array(scratchCap);
let gRallyCount = new Float64Array(scratchCap);
let gArchIdx = new Int32Array(scratchCap);
let gCombinedIdx = new Int32Array(scratchCap);
let htUsed = new Int32Array(scratchCap);

let htCap = 512;
let htMask = htCap - 1;
let htKeys: string[] = new Array<string>(htCap).fill('');
let htVals = new Int32Array(htCap);
let activeGroupCount = 0;
let activeHasExactPos = false;

function ensureScratch(needed: number): void {
  if (needed > scratchCap) {
    let nextCap = scratchCap;
    while (nextCap < needed) nextCap *= 2;
    gSector = new Array<string>(nextCap).fill('');
    gExactPos = new Array<RingPos | null>(nextCap).fill(null);
    gCount = new Float64Array(nextCap);
    gAnchorWeight = new Float64Array(nextCap);
    gSNorm = new Float64Array(nextCap);
    gUNorm = new Float64Array(nextCap);
    gPhiRad = new Float64Array(nextCap);
    gChordDistanceM = new Float64Array(nextCap);
    gFlags = new Uint8Array(nextCap);
    gWalkCount = new Float64Array(nextCap);
    gGlideCount = new Float64Array(nextCap);
    gCampCount = new Float64Array(nextCap);
    gRallyCount = new Float64Array(nextCap);
    gArchIdx = new Int32Array(nextCap);
    gCombinedIdx = new Int32Array(nextCap);
    htUsed = new Int32Array(nextCap);
    scratchCap = nextCap;
  }
  const minHt = needed * 2;
  if (minHt > htCap) {
    let nextHt = htCap;
    while (nextHt < minHt) nextHt *= 2;
    htKeys = new Array<string>(nextHt).fill('');
    htVals = new Int32Array(nextHt);
    htCap = nextHt;
    htMask = nextHt - 1;
  }
}

function resetScratch(): void {
  const count = activeGroupCount;
  activeGroupCount = 0;
  activeHasExactPos = false;
  const keys = htKeys;
  const used = htUsed;
  const sectors = gSector;
  const exacts = gExactPos;
  for (let i = 0; i < count; i++) {
    keys[used[i] as number] = '';
    sectors[i] = '';
    exacts[i] = null;
  }
}

function hashSector(s: string): number {
  const n = s.length;
  let h = (2166136261 ^ n) | 0;
  if (n <= 8) {
    h = Math.imul(h ^ s.charCodeAt(0), 16777619);
    if (n > 1) h = Math.imul(h ^ s.charCodeAt(n - 1), 16777619);
    if (n > 2) h = Math.imul(h ^ s.charCodeAt(1), 16777619);
    if (n > 3) h = Math.imul(h ^ s.charCodeAt(n - 2), 16777619);
    if (n > 4) h = Math.imul(h ^ s.charCodeAt(n >> 1), 16777619);
    return h;
  }
  const step = n > 32 ? n >> 4 : 1;
  for (let i = 0; i < n; i += step) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return Math.imul(h ^ s.charCodeAt(n - 1), 16777619);
}

function primaryActivityForIdx(idx: number): PresenceActivity {
  if ((gRallyCount[idx] as number) > 0) return 'rally';
  let best: PresenceActivity = 'walking';
  let bestCount = gWalkCount[idx] as number;
  const glide = gGlideCount[idx] as number;
  if (glide >= bestCount && glide > 0) {
    best = 'gliding';
    bestCount = glide;
  }
  const camp = gCampCount[idx] as number;
  if (camp >= bestCount && camp > 0) {
    best = 'camped';
  }
  return best;
}

function mergeGroupIntoIdx(dst: number, src: number): void {
  const dstFlags = gFlags[dst] as number;
  const srcFlags = gFlags[src] as number;
  const dstHadRally = (dstFlags & FLAG_HAS_RALLY) !== 0;
  const srcHasRally = (srcFlags & FLAG_HAS_RALLY) !== 0;

  gCount[dst] = Math.min(
    Number.MAX_SAFE_INTEGER,
    (gCount[dst] as number) + (gCount[src] as number),
  );
  if (srcHasRally) gFlags[dst] = dstFlags | FLAG_HAS_RALLY;
  gWalkCount[dst] = Math.min(
    Number.MAX_SAFE_INTEGER,
    (gWalkCount[dst] as number) + (gWalkCount[src] as number),
  );
  gGlideCount[dst] = Math.min(
    Number.MAX_SAFE_INTEGER,
    (gGlideCount[dst] as number) + (gGlideCount[src] as number),
  );
  gCampCount[dst] = Math.min(
    Number.MAX_SAFE_INTEGER,
    (gCampCount[dst] as number) + (gCampCount[src] as number),
  );
  gRallyCount[dst] = Math.min(
    Number.MAX_SAFE_INTEGER,
    (gRallyCount[dst] as number) + (gRallyCount[src] as number),
  );

  let srcWinsAnchor = false;
  if (srcHasRally !== dstHadRally) {
    srcWinsAnchor = srcHasRally;
  } else {
    const srcW = gAnchorWeight[src] as number;
    const dstW = gAnchorWeight[dst] as number;
    if (srcW !== dstW) {
      srcWinsAnchor = srcW > dstW;
    } else {
      srcWinsAnchor = (gSector[src] as string) < (gSector[dst] as string);
    }
  }

  if (srcWinsAnchor) {
    gSector[dst] = gSector[src] as string;
    gAnchorWeight[dst] = gAnchorWeight[src] as number;
    gExactPos[dst] = gExactPos[src] ?? null;
    gSNorm[dst] = gSNorm[src] as number;
    gUNorm[dst] = gUNorm[src] as number;
    gPhiRad[dst] = gPhiRad[src] as number;
    gChordDistanceM[dst] = gChordDistanceM[src] as number;
  }
}

function compareArchIdx(a: number, b: number): number {
  const pa = gPhiRad[a] as number;
  const pb = gPhiRad[b] as number;
  if (pa !== pb) return pa - pb;
  const sa = gSector[a] as string;
  const sb = gSector[b] as string;
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function sortArchIndices(arr: Int32Array, lo: number, hi: number): void {
  if (hi - lo <= 16) {
    const phis = gPhiRad;
    const sectors = gSector;
    for (let i = lo + 1; i <= hi; i++) {
      const key = arr[i] as number;
      const keyPhi = phis[key] as number;
      const keySec = sectors[key] as string;
      let j = i - 1;
      while (j >= lo) {
        const cur = arr[j] as number;
        const curPhi = phis[cur] as number;
        if (curPhi < keyPhi || (curPhi === keyPhi && (sectors[cur] as string) <= keySec)) break;
        arr[j + 1] = cur;
        j--;
      }
      arr[j + 1] = key;
    }
    return;
  }

  const mid = (lo + hi) >> 1;
  if (compareArchIdx(arr[mid] as number, arr[lo] as number) < 0) {
    const t = arr[lo] as number;
    arr[lo] = arr[mid] as number;
    arr[mid] = t;
  }
  if (compareArchIdx(arr[hi] as number, arr[lo] as number) < 0) {
    const t = arr[lo] as number;
    arr[lo] = arr[hi] as number;
    arr[hi] = t;
  }
  if (compareArchIdx(arr[hi] as number, arr[mid] as number) < 0) {
    const t = arr[mid] as number;
    arr[mid] = arr[hi] as number;
    arr[hi] = t;
  }

  const pivot = arr[mid] as number;
  const pivotPhi = gPhiRad[pivot] as number;
  const pivotSec = gSector[pivot] as string;
  const phis = gPhiRad;
  const sectors = gSector;
  let i = lo;
  let j = hi;
  for (;;) {
    for (;;) {
      i++;
      const idx = arr[i] as number;
      const p = phis[idx] as number;
      if (!(p < pivotPhi || (p === pivotPhi && (sectors[idx] as string) < pivotSec))) break;
    }
    for (;;) {
      j--;
      const idx = arr[j] as number;
      const p = phis[idx] as number;
      if (!(p > pivotPhi || (p === pivotPhi && (sectors[idx] as string) > pivotSec))) break;
    }
    if (i >= j) break;
    const t = arr[i] as number;
    arr[i] = arr[j] as number;
    arr[j] = t;
  }
  sortArchIndices(arr, lo, j);
  sortArchIndices(arr, j + 1, hi);
}

/** Returns `< 0` when `a` ranks strictly ahead of `b` (rally, count desc, chord asc, ASCII sector). */
function compareCombinedIdx(a: number, b: number): number {
  const ra = (gFlags[a] as number) & FLAG_HAS_RALLY;
  const rb = (gFlags[b] as number) & FLAG_HAS_RALLY;
  if (ra !== rb) return ra !== 0 ? -1 : 1;
  const ca = gCount[a] as number;
  const cb = gCount[b] as number;
  if (ca !== cb) return cb - ca;
  const da = gChordDistanceM[a] as number;
  const db = gChordDistanceM[b] as number;
  if (da !== db) return da - db;
  const sa = gSector[a] as string;
  const sb = gSector[b] as string;
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Sifts index `root` down in a max-heap (`arr[0..size-1]`, worst candidate at `arr[0]`). */
function siftDownWorst(arr: Int32Array, root: number, size: number): void {
  let i = root;
  const val = arr[i] as number;
  const half = size >> 1;
  while (i < half) {
    let child = (i << 1) + 1;
    const right = child + 1;
    if (right < size && compareCombinedIdx(arr[right] as number, arr[child] as number) > 0) {
      child = right;
    }
    const childVal = arr[child] as number;
    if (compareCombinedIdx(childVal, val) <= 0) break;
    arr[i] = childVal;
    i = child;
  }
  arr[i] = val;
}

/** Places the exact top `limit` indices in sorted best-first order in `arr[0..limit-1]`. */
function selectTopKCombined(arr: Int32Array, total: number, limit: number): void {
  if (total <= 1) return;
  if (total <= 24 && total <= limit) {
    for (let i = 1; i < total; i++) {
      const key = arr[i] as number;
      let j = i - 1;
      while (j >= 0 && compareCombinedIdx(arr[j] as number, key) > 0) {
        arr[j + 1] = arr[j] as number;
        j--;
      }
      arr[j + 1] = key;
    }
    return;
  }

  for (let i = (limit >> 1) - 1; i >= 0; i--) {
    siftDownWorst(arr, i, limit);
  }
  for (let i = limit; i < total; i++) {
    const cand = arr[i] as number;
    if (compareCombinedIdx(cand, arr[0] as number) < 0) {
      arr[0] = cand;
      siftDownWorst(arr, 0, limit);
    }
  }
  for (let end = limit - 1; end > 0; end--) {
    const worst = arr[0] as number;
    arr[0] = arr[end] as number;
    arr[end] = worst;
    siftDownWorst(arr, 0, end);
  }
}

function aggregateHeartbeats(
  heartbeats: readonly PresenceHeartbeat[],
  hbLen: number,
  simTimeS: number,
  staleTtlS: number,
): number {
  const keys = htKeys;
  const vals = htVals;
  const used = htUsed;
  const mask = htMask;
  const sectors = gSector;
  const counts = gCount;
  const weights = gAnchorWeight;
  const exacts = gExactPos;
  const sNorms = gSNorm;
  const uNorms = gUNorm;
  const flags = gFlags;
  const walks = gWalkCount;
  const glides = gGlideCount;
  const camps = gCampCount;
  const rallies = gRallyCount;

  let groupCount = 0;

  for (let i = 0; i < hbLen; i++) {
    const hb = heartbeats[i];
    if (!hb || typeof hb !== 'object' || Array.isArray(hb)) continue;
    const sector = hb.sector;
    if (typeof sector !== 'string' || sector.length === 0) continue;

    const activity = hb.activity;
    let actKind: number;
    if (activity === 'walking') actKind = 0;
    else if (activity === 'gliding') actKind = 1;
    else if (activity === 'camped') actKind = 2;
    else if (activity === 'rally') actKind = 3;
    else continue;

    const rawSNorm = hb.sNorm;
    const rawUNorm = hb.uNorm;
    const updatedSimS = hb.updatedSimS;
    if (!Number.isFinite(rawSNorm) || !Number.isFinite(rawUNorm) || !Number.isFinite(updatedSimS)) {
      continue;
    }
    if (simTimeS - updatedSimS > staleTtlS) continue;

    const rawCount = hb.count;
    let count: number;
    if (rawCount === undefined) {
      count = 1;
    } else {
      if (!Number.isFinite(rawCount) || rawCount <= 0) continue;
      count = Math.min(MAX_HEARTBEAT_COUNT, Math.floor(rawCount));
      if (count <= 0) continue;
    }

    const sNorm = rawSNorm >= 0 && rawSNorm < 1 ? rawSNorm : floorMod(rawSNorm, 1);
    const uNorm = Math.min(1, Math.max(-1, rawUNorm));
    const isRally = actKind === 3;
    const exactPos = isRally && hb.exactPos && isFinitePos(hb.exactPos) ? hb.exactPos : null;
    if (exactPos !== null) activeHasExactPos = true;

    let slot = hashSector(sector) & mask;
    let existingIdx = -1;
    for (;;) {
      const k = keys[slot] as string;
      if (k.length === 0) {
        const idx = groupCount++;
        activeGroupCount = groupCount;
        keys[slot] = sector;
        vals[slot] = idx;
        used[idx] = slot;
        sectors[idx] = sector;
        counts[idx] = count;
        weights[idx] = count;
        exacts[idx] = exactPos;
        sNorms[idx] = sNorm;
        uNorms[idx] = uNorm;
        flags[idx] = isRally ? FLAG_HAS_RALLY : 0;
        walks[idx] = actKind === 0 ? count : 0;
        glides[idx] = actKind === 1 ? count : 0;
        camps[idx] = actKind === 2 ? count : 0;
        rallies[idx] = isRally ? count : 0;
        break;
      }
      if (k === sector) {
        existingIdx = vals[slot] as number;
        break;
      }
      slot = (slot + 1) & mask;
    }

    if (existingIdx >= 0) {
      counts[existingIdx] = Math.min(
        Number.MAX_SAFE_INTEGER,
        (counts[existingIdx] as number) + count,
      );
      if (actKind === 0)
        walks[existingIdx] = Math.min(
          Number.MAX_SAFE_INTEGER,
          (walks[existingIdx] as number) + count,
        );
      else if (actKind === 1)
        glides[existingIdx] = Math.min(
          Number.MAX_SAFE_INTEGER,
          (glides[existingIdx] as number) + count,
        );
      else if (actKind === 2)
        camps[existingIdx] = Math.min(
          Number.MAX_SAFE_INTEGER,
          (camps[existingIdx] as number) + count,
        );
      else
        rallies[existingIdx] = Math.min(
          Number.MAX_SAFE_INTEGER,
          (rallies[existingIdx] as number) + count,
        );

      const curFlags = flags[existingIdx] as number;
      const hadRally = (curFlags & FLAG_HAS_RALLY) !== 0;
      if (isRally && !hadRally) {
        flags[existingIdx] = curFlags | FLAG_HAS_RALLY;
        weights[existingIdx] = count;
        exacts[existingIdx] = exactPos;
        sNorms[existingIdx] = sNorm;
        uNorms[existingIdx] = uNorm;
      } else if (isRally === hadRally && count > (weights[existingIdx] as number)) {
        weights[existingIdx] = count;
        exacts[existingIdx] = exactPos;
        sNorms[existingIdx] = sNorm;
        uNorms[existingIdx] = uNorm;
      }
    }
  }

  return groupCount;
}

function mergeArchGroups(archCount: number, archMergePhiRad: number): number {
  if (archMergePhiRad <= 0 || archCount <= 1) return archCount;
  const arr = gArchIdx;
  const phis = gPhiRad;
  sortArchIndices(arr, 0, archCount - 1);

  let write = 1;
  let prevIdx = arr[0] as number;
  for (let i = 1; i < archCount; i++) {
    const nextIdx = arr[i] as number;
    if (absWrappedPhiDiff(phis[nextIdx] as number, phis[prevIdx] as number) <= archMergePhiRad) {
      mergeGroupIntoIdx(prevIdx, nextIdx);
    } else {
      arr[write++] = nextIdx;
      prevIdx = nextIdx;
    }
  }
  if (write > 1) {
    const firstIdx = arr[0] as number;
    const lastIdx = arr[write - 1] as number;
    if (absWrappedPhiDiff(phis[lastIdx] as number, phis[firstIdx] as number) <= archMergePhiRad) {
      mergeGroupIntoIdx(firstIdx, lastIdx);
      write--;
    }
  }
  return write;
}

function runClusteringCore(
  C: number,
  twoR: number,
  halfW: number,
  tiles: number,
  viewerPos: RingPos,
  viewerSNorm: number,
  groupCount: number,
  onlyArch: boolean,
  onlyRegional: boolean,
  archMinPhiRad: number,
  archMergePhiRad: number,
  regionalMaxM: number,
  maxClusters: number,
): PresenceCluster[] {
  const exacts = gExactPos;
  const sNorms = gSNorm;
  const uNorms = gUNorm;
  const phis = gPhiRad;
  const chords = gChordDistanceM;
  const flags = gFlags;
  const archArr = gArchIdx;
  const combArr = gCombinedIdx;

  const viewerU = viewerPos.u;
  const invC = TWO_PI / C;
  let nearCount = 0;
  let archCount = 0;

  let usedWasmProj = false;
  if (groupCount >= WASM_CLUSTER_THRESHOLD) {
    if (activeHasExactPos) {
      for (let idx = 0; idx < groupCount; idx++) {
        const exactPos = exacts[idx];
        if (exactPos !== null && exactPos !== undefined) {
          const ds = safeDeltaPosS(viewerPos, exactPos, C);
          const du = exactPos.u - viewerU;
          if (Number.isFinite(ds) && Number.isFinite(du)) {
            phis[idx] = wrapPhiRad(ds * invC);
            chords[idx] = du;
            flags[idx] = (flags[idx] as number) | FLAG_EXACT_POS;
          } else {
            // Preserve TS parity: mark exactPos override as NaN so WASM skips invalid/infinite coords.
            phis[idx] = 0;
            chords[idx] = Number.NaN;
            flags[idx] = (flags[idx] as number) | FLAG_EXACT_POS;
          }
        }
      }
    }
    const proj = projectAndPartitionGroupsWasm(
      groupCount,
      twoR,
      halfW,
      viewerSNorm,
      viewerU,
      archMinPhiRad,
      regionalMaxM,
      onlyArch,
      onlyRegional,
      sNorms,
      uNorms,
      flags,
      phis,
      chords,
      archArr,
      combArr,
      activeHasExactPos,
    );
    if (proj.usedWasm) {
      archCount = proj.archCount;
      nearCount = proj.nearCount;
      usedWasmProj = true;
    } else if (activeHasExactPos) {
      for (let idx = 0; idx < groupCount; idx++) {
        flags[idx] = (flags[idx] as number) & ~FLAG_EXACT_POS;
      }
    }
  }

  if (!usedWasmProj) {
    for (let idx = 0; idx < groupCount; idx++) {
      let phiRad: number;
      let du: number;
      const exactPos = exacts[idx];
      if (exactPos !== null && exactPos !== undefined) {
        const ds = safeDeltaPosS(viewerPos, exactPos, C);
        if (!Number.isFinite(ds)) continue;
        phiRad = wrapPhiRad(ds * invC);
        du = exactPos.u - viewerU;
      } else {
        let dSNorm = (sNorms[idx] as number) - viewerSNorm;
        if (dSNorm <= -0.5) dSNorm += 1;
        else if (dSNorm > 0.5) dSNorm -= 1;
        phiRad = dSNorm * TWO_PI;
        if (phiRad <= -Math.PI) phiRad += TWO_PI;
        du = (uNorms[idx] as number) * halfW - viewerU;
      }

      const absPhi = phiRad >= 0 ? phiRad : -phiRad;
      const arcChordM = twoR * Math.sin(absPhi * 0.5);
      const chordDistanceM = fastHypot(arcChordM, du);
      if (!Number.isFinite(chordDistanceM)) continue;

      phis[idx] = phiRad;
      chords[idx] = chordDistanceM;
      const isOverheadArch = absPhi >= archMinPhiRad;
      if (isOverheadArch) {
        flags[idx] = (flags[idx] as number) | FLAG_OVERHEAD_ARCH;
      }

      if (onlyArch && !isOverheadArch) continue;
      if (onlyRegional && chordDistanceM > regionalMaxM) continue;
      if (isOverheadArch) {
        archArr[archCount++] = idx;
      } else {
        combArr[nearCount++] = idx;
      }
    }
  }

  archCount = mergeArchGroups(archCount, archMergePhiRad);

  let total = nearCount;
  for (let i = 0; i < archCount; i++) {
    combArr[total++] = archArr[i] as number;
  }
  if (total === 0) return [];

  const limit = Math.min(total, maxClusters);
  selectTopKCombined(combArr, total, limit);

  const sectors = gSector;
  const counts = gCount;
  const out: PresenceCluster[] = [];
  for (let i = 0; i < limit; i++) {
    const idx = combArr[i] as number;
    const sector = sectors[idx] as string;
    const f = flags[idx] as number;
    const isOverheadArch = (f & FLAG_OVERHEAD_ARCH) !== 0;
    const hasRally = (f & FLAG_HAS_RALLY) !== 0;
    const exactPos = exacts[idx];
    const sNorm = sNorms[idx] as number;
    const uNorm = uNorms[idx] as number;

    let repPos: RingPos;
    if (exactPos !== null && exactPos !== undefined) {
      repPos = { ts0: exactPos.ts0, s: exactPos.s, u: exactPos.u, h: exactPos.h };
    } else {
      const totalTiles = sNorm * tiles;
      let ts0 = Math.floor(totalTiles);
      let s = (totalTiles - ts0) * TILE_BASE_M;
      if (!(ts0 >= 0 && ts0 < tiles)) {
        ts0 = 0;
        s = 0;
      }
      repPos = { ts0, s, u: uNorm * halfW, h: 0 };
    }

    out.push({
      id: (isOverheadArch ? 'arch:' : 'near:') + sector,
      sector,
      count: counts[idx] as number,
      repPos,
      sNorm,
      uNorm,
      phiRad: phis[idx] as number,
      chordDistanceM: chords[idx] as number,
      isOverheadArch,
      primaryActivity: primaryActivityForIdx(idx),
      hasRally,
    });
  }
  return out;
}

/**
 * Batch-evaluates ring angular offsets (`phiRad in (-pi, pi]`) and 3D chord distances for `n`
 * normalised `(sNorm, uNorm)` targets around `viewerPos` via synchronous WAT/WASM or TS fallback.
 */
export function batchAngularOffsetsAndChords(
  spec: Pick<RingSpec, 'radiusM' | 'circumferenceM' | 'widthM'>,
  viewerPos: RingPos,
  sNorms: Float64Array,
  uNorms: Float64Array,
  n: number,
  outPhiRad: Float64Array,
  outChordM: Float64Array,
): boolean {
  if (!spec || typeof spec !== 'object' || !sNorms || !uNorms || !outPhiRad || !outChordM) {
    return false;
  }
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !isFinitePos(viewerPos) ||
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    n > sNorms.length ||
    n > uNorms.length ||
    n > outPhiRad.length ||
    n > outChordM.length
  ) {
    return false;
  }
  const twoR = resolveTwoR(spec, C);
  if (!Number.isFinite(twoR) || twoR <= 0) return false;
  const tiles = C / TILE_BASE_M;
  const viewerSNorm = computeViewerSNorm(viewerPos, tiles);
  return batchOffsetsAndChordsWasm(
    n,
    twoR,
    W * 0.5,
    viewerSNorm,
    viewerPos.u,
    sNorms,
    uNorms,
    outPhiRad,
    outChordM,
  );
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
  if (
    !spec ||
    typeof spec !== 'object' ||
    !options ||
    typeof options !== 'object' ||
    !Array.isArray(heartbeats)
  ) {
    return [];
  }
  const C = spec.circumferenceM;
  const W = spec.widthM;
  const simTimeS = options.simTimeS;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !isFinitePos(viewerPos) ||
    !Number.isFinite(simTimeS)
  ) {
    return [];
  }

  const filter = options.filter ?? 'all';
  const maxClusters =
    options.maxClusters !== undefined && Number.isFinite(options.maxClusters)
      ? Math.max(0, Math.floor(options.maxClusters))
      : MAX_PRESENCE_CLUSTERS;
  const hbLen = heartbeats.length;
  if (maxClusters === 0 || hbLen === 0 || hbLen > MAX_PRESENCE_INPUT) return [];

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

  const twoR = resolveTwoR(spec, C);
  if (!Number.isFinite(twoR) || twoR <= 0) return [];
  const halfW = W * 0.5;
  const tiles = C / TILE_BASE_M;
  const viewerSNorm = computeViewerSNorm(viewerPos, tiles);

  ensureScratch(hbLen);
  try {
    const groupCount = aggregateHeartbeats(heartbeats, hbLen, simTimeS, staleTtlS);
    if (groupCount === 0) return [];
    return runClusteringCore(
      C,
      twoR,
      halfW,
      tiles,
      viewerPos,
      viewerSNorm,
      groupCount,
      filter === 'arch',
      filter === 'regional',
      archMinPhiRad,
      archMergePhiRad,
      regionalMaxM,
      maxClusters,
    );
  } finally {
    if (activeGroupCount > 0) resetScratch();
  }
}
