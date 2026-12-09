// Deterministic Ringworld & O'Neill Habitat Aerial Gate Race Course Generator
// (`coastal-skimmer`, `canyon-slalom`, `arch-sprint`).
// Guarantees: 0 `Math.random`, wrap-safe tile-relative coordinates up to Great Ring scale
// (`9.42e11 m`), exact O'Neill Option B glass window-strip exclusion (`bands` odd/even parity
// matching `packages/render/src/sky/oneill.ts`), `>= 22 m` clearance above land/sea, and
// `h <= 0.82 * R` / `|u| <= 0.38 * W` cylinder corridor safety.
import {
  absS,
  deltaPosS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { heightAt, ringContext } from '@arcward/worldgen';
import {
  type GenerateRaceCourseOptions,
  RACE_COURSE_KINDS,
  RACE_CYLINDER_MAX_ALT_FRAC,
  RACE_CYLINDER_MAX_U_FRAC,
  RACE_MAX_GATES,
  RACE_MIN_CLEARANCE_M,
  RACE_MIN_GATES,
  type RaceCourse,
  type RaceCourseKind,
  type RaceGate,
  type RaceGroundSampler,
} from './types.ts';

const MAX_WINDOW_BAND_PAIRS = 12;
const WINDOW_SAFETY_MARGIN = 0.035;

interface CourseProfile {
  readonly title: string;
  readonly salt: number;
  readonly baseGates: number;
  readonly spacingOpenM: number;
  readonly spacingCylM: number;
  readonly radiusM: number;
  readonly boostImpulseMps: number;
  readonly minAglM: number;
  readonly maxAglM: number;
  readonly weaveAmpM: number;
  readonly goldSpeedMps: number;
}

const COURSE_PROFILES: Readonly<Record<RaceCourseKind, CourseProfile>> = {
  'coastal-skimmer': {
    title: 'Coastal Skimmer',
    salt: 0x13a7_5c11,
    baseGates: 10,
    spacingOpenM: 520,
    spacingCylM: 360,
    radiusM: 24,
    boostImpulseMps: 18,
    minAglM: 24,
    maxAglM: 58,
    weaveAmpM: 260,
    goldSpeedMps: 95,
  },
  'canyon-slalom': {
    title: 'Canyon Slalom',
    salt: 0x4b29_e83d,
    baseGates: 12,
    spacingOpenM: 440,
    spacingCylM: 320,
    radiusM: 19,
    boostImpulseMps: 22,
    minAglM: 26,
    maxAglM: 135,
    weaveAmpM: 420,
    goldSpeedMps: 105,
  },
  'arch-sprint': {
    title: 'Arch Sprint',
    salt: 0x7f91_3d6b,
    baseGates: 10,
    spacingOpenM: 760,
    spacingCylM: 460,
    radiusM: 28,
    boostImpulseMps: 28,
    minAglM: 42,
    maxAglM: 280,
    weaveAmpM: 190,
    goldSpeedMps: 145,
  },
};

function clampFinite(v: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb_352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846c_a68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function seedToU32(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffff_ffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e37_79b1));
  }
  const n = typeof seed === 'number' && Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

function hashUnit(seed: number, idx: number, salt: number): number {
  const h = hashU32(
    (seed ^ Math.imul(idx | 0, 0x9e37_79b1) ^ Math.imul(salt | 0, 0x85eb_ca77)) >>> 0,
  );
  return (h & 0x00ff_ffff) * (1 / 16_777_216);
}

/**
 * Resolves O'Neill Option B alternating `(land + window)` strip pair count matching
 * `packages/render/src/sky/oneill.ts` (`bands = 6` => `3` pairs, odd `bands = 3` => `3` pairs,
 * open rings or Option A `bands <= 1` => `0`).
 */
export function resolveRaceBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const n = Math.floor(raw);
  if (n < 2) return 0;
  const pairs = n % 2 === 0 ? n / 2 : n;
  return Math.min(MAX_WINDOW_BAND_PAIRS, Math.max(1, pairs));
}

/**
 * True when normalised circumference fraction `sNorm` falls inside (or within `margin` of)
 * an O'Neill Option B glass window strip (`p >= 0.5` window, `< 0.5` land).
 */
export function isRaceOneillWindowStrip(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
  sNorm: number,
  margin = WINDOW_SAFETY_MARGIN,
): boolean {
  const pairs = resolveRaceBandPairs(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  const safeMargin = clampFinite(margin, 0, 0.2, WINDOW_SAFETY_MARGIN);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/** Adds circumferential offset `dsM` to `origin` with tile-relative precision for Great Rings. */
function offsetRingPos(
  origin: RingPos,
  dsM: number,
  uM: number,
  hM: number,
  circumferenceM: number,
): RingPos {
  const safeDs = Number.isFinite(dsM) ? dsM : 0;
  const sSum = origin.s + safeDs;
  const carry = Math.floor(sSum / TILE_BASE_M);
  const ts0 = origin.ts0 + carry;
  const s = sSum - carry * TILE_BASE_M;
  return normalisePos(
    {
      ts0,
      s,
      u: Number.isFinite(uM) ? uM : 0,
      h: Number.isFinite(hM) ? hM : 0,
    },
    circumferenceM,
  );
}

/** Snaps any RingPos cleanly inside the safe interior `[0.06, 0.44]` of a Land Strip on Option B cylinders. */
function clampToSafeLandStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'>,
  pos: RingPos,
): RingPos {
  const pairs = resolveRaceBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return normalisePos(pos, C);
  const sAbs = floorMod(absS(pos), C);
  const scaled = (sAbs / C) * pairs;
  const pairIdx = Math.floor(scaled) % pairs;
  const phase = scaled - Math.floor(scaled);
  const lo = 0.06;
  const hi = 0.44;
  let safePhase = phase;
  let targetPair = pairIdx;
  if (phase > 0.75) {
    targetPair = (pairIdx + 1) % pairs;
    safePhase = lo;
  } else if (phase > hi) {
    safePhase = hi;
  } else if (phase < lo) {
    safePhase = lo;
  }
  const targetAbs = floorMod(((targetPair + safePhase) / pairs) * C, C);
  const ts0 = Math.floor(targetAbs / TILE_BASE_M);
  const s = targetAbs - ts0 * TILE_BASE_M;
  return normalisePos({ ts0, s, u: pos.u, h: pos.h }, C);
}

function defaultGroundSamplerForSpec(spec: RingSpec): RaceGroundSampler {
  try {
    const ctx = ringContext(spec);
    return (ts0, s, u) => {
      try {
        const h = heightAt(ctx, ts0, s, u);
        return Number.isFinite(h) ? h : 0;
      } catch {
        return 0;
      }
    };
  } catch {
    return () => 0;
  }
}

function safeSampleGround(sampler: RaceGroundSampler, pos: RingPos): number {
  try {
    const h = sampler(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

/**
 * Deterministically generates a wrap-safe, terrain-cleared aerial gate race circuit for `spec`
 * and `kind` (`'coastal-skimmer' | 'canyon-slalom' | 'arch-sprint'`).
 */
export function generateRaceCourse(
  spec: RingSpec,
  kind: RaceCourseKind,
  options: GenerateRaceCourseOptions = {},
): RaceCourse {
  const profile = COURSE_PROFILES[kind];
  const C =
    Number.isFinite(spec?.circumferenceM) && spec.circumferenceM >= TILE_BASE_M * 4
      ? spec.circumferenceM
      : 262_144;
  const W = Number.isFinite(spec?.widthM) && spec.widthM > 0 ? spec.widthM : 32_000;
  const R = Number.isFinite(spec?.radiusM) && spec.radiusM > 0 ? spec.radiusM : C / (2 * Math.PI);
  const isCylinder = spec?.ends === 'caps';
  const bandPairs = resolveRaceBandPairs(spec);
  const seedU32 = hashU32((seedToU32(spec?.seed) ^ profile.salt) >>> 0);
  const sampler = options.groundSampler ?? defaultGroundSamplerForSpec(spec);

  const maxCorridorU = Math.max(32, W * RACE_CYLINDER_MAX_U_FRAC);
  const maxAltM = isCylinder
    ? Math.max(RACE_MIN_CLEARANCE_M, R * RACE_CYLINDER_MAX_ALT_FRAC)
    : Number.POSITIVE_INFINITY;

  // Deterministic gate count strictly in [8, 14].
  const extraGates = Math.floor(hashUnit(seedU32, 0, 11) * 3); // 0..2
  const gateCount = Math.max(
    RACE_MIN_GATES,
    Math.min(RACE_MAX_GATES, profile.baseGates + extraGates),
  );

  // Resolve clean starting anchor (snapped inside Land Strip 0..pairs-1 on Option B cylinders).
  let startAnchor: RingPos;
  if (
    options.origin &&
    Number.isFinite(options.origin.ts0) &&
    Number.isFinite(options.origin.s) &&
    Number.isFinite(options.origin.u) &&
    Number.isFinite(options.origin.h)
  ) {
    startAnchor = normalisePos(
      {
        ts0: options.origin.ts0,
        s: options.origin.s,
        u: clampFinite(options.origin.u, -maxCorridorU, maxCorridorU, 0),
        h: 0,
      },
      C,
    );
  } else {
    const startFrac = hashUnit(seedU32, 1, 23);
    const startAbsS = floorMod(startFrac * C, C);
    const ts0 = Math.floor(startAbsS / TILE_BASE_M);
    const s = startAbsS - ts0 * TILE_BASE_M;
    const startU = (hashUnit(seedU32, 2, 29) - 0.5) * maxCorridorU * 0.6;
    startAnchor = normalisePos({ ts0, s, u: startU, h: 0 }, C);
  }
  if (bandPairs > 0) {
    startAnchor = clampToSafeLandStrip(spec, startAnchor);
  }

  // On Option B banded cylinders (`bandPairs > 0`), always route along the sunlit Land Strip's
  // axial valley (`u`) while weaving inside the strip interior `[0.06, 0.44]` so gates stay
  // evenly spaced and never bunch up against or cross transparent glass window strips.
  // On open rings & Option A continuous cylinders, advance along `s` (wrapping cleanly across s=0/C).
  const landStripSpanM = bandPairs > 0 ? (0.38 / bandPairs) * C : C;
  const useAxialCorridor = bandPairs > 0;
  if (useAxialCorridor) {
    // Center the anchor safely inside the strip interior [0.14, 0.36] so weaving stays unclamped.
    const sAbs = floorMod(absS(startAnchor), C);
    const scaled = (sAbs / C) * bandPairs;
    const pairIdx = Math.floor(scaled) % bandPairs;
    const phase = clampFinite(scaled - Math.floor(scaled), 0.16, 0.34, 0.25);
    const targetAbs = floorMod(((pairIdx + phase) / bandPairs) * C, C);
    const ts0 = Math.floor(targetAbs / TILE_BASE_M);
    const s = targetAbs - ts0 * TILE_BASE_M;
    startAnchor = normalisePos({ ts0, s, u: startAnchor.u, h: 0 }, C);
  }

  const baseSpacing = isCylinder ? profile.spacingCylM : profile.spacingOpenM;
  const maxTotalAxial = maxCorridorU * 1.6;
  const maxFitAxialSpacing = maxTotalAxial / Math.max(1, gateCount - 1);
  const spacingM = useAxialCorridor
    ? Math.min(baseSpacing, maxFitAxialSpacing)
    : Math.max(140, Math.min(baseSpacing, (C * 0.42) / Math.max(1, gateCount - 1)));

  const weaveScale = Math.min(
    profile.weaveAmpM,
    useAxialCorridor ? landStripSpanM * 0.22 : maxCorridorU * 0.45,
  );

  // Determine axial travel direction when routing along an Option B land strip.
  const axialStartU = useAxialCorridor
    ? clampFinite(-maxCorridorU * 0.8, -maxCorridorU, maxCorridorU, 0)
    : startAnchor.u;
  const axialDir = axialStartU <= 0 ? 1 : -1;

  // Build raw gate positions with terrain clearance & cylinder/window invariants.
  const rawPositions: RingPos[] = [];
  const rawGrounds: number[] = [];

  for (let i = 0; i < gateCount; i++) {
    const frac = gateCount > 1 ? i / (gateCount - 1) : 0;
    const jitterAlong = (hashUnit(seedU32, i, 41) - 0.5) * spacingM * 0.16;
    const jitterLat = (hashUnit(seedU32, i, 53) - 0.5) * weaveScale * 0.35;
    const wave = Math.sin(frac * Math.PI * (kind === 'canyon-slalom' ? 3.5 : 2.0));

    let candPos: RingPos;
    if (useAxialCorridor) {
      const ds = wave * weaveScale + jitterLat;
      const u = clampFinite(
        axialStartU + axialDir * (i * spacingM + jitterAlong),
        -maxCorridorU,
        maxCorridorU,
        0,
      );
      candPos = clampToSafeLandStrip(spec, offsetRingPos(startAnchor, ds, u, 0, C));
    } else {
      const ds = i * spacingM + jitterAlong;
      const u = clampFinite(
        startAnchor.u + wave * weaveScale + jitterLat,
        -maxCorridorU,
        maxCorridorU,
        0,
      );
      candPos = offsetRingPos(startAnchor, ds, u, 0, C);
      if (bandPairs > 0) {
        candPos = clampToSafeLandStrip(spec, candPos);
      }
    }

    // Coastal skimmer gently probes nearby lateral offsets for lower coastal relief.
    let bestPos = candPos;
    let bestGround = safeSampleGround(sampler, candPos);
    if (kind === 'coastal-skimmer' && i > 0) {
      for (const offsetSign of [-1, 1]) {
        const probeU = clampFinite(
          candPos.u + offsetSign * Math.min(120, maxCorridorU * 0.15),
          -maxCorridorU,
          maxCorridorU,
          candPos.u,
        );
        const probePos = normalisePos({ ...candPos, u: probeU }, C);
        const probeG = safeSampleGround(sampler, probePos);
        if (Math.abs(probeG) < Math.abs(bestGround)) {
          bestGround = probeG;
          bestPos = probePos;
        }
      }
    }

    const surfaceH = Math.max(0, bestGround);
    const altArc =
      kind === 'arch-sprint'
        ? Math.sin(frac * Math.PI)
        : 0.5 + 0.5 * Math.sin(frac * Math.PI * 2.5 + hashUnit(seedU32, i, 67) * 1.4);
    const desiredAgl = profile.minAglM + (profile.maxAglM - profile.minAglM) * altArc;
    const minClearedH = surfaceH + RACE_MIN_CLEARANCE_M;
    const gateH = Math.min(maxAltM, Math.max(minClearedH, surfaceH + desiredAgl));

    rawPositions.push({ ts0: bestPos.ts0, s: bestPos.s, u: bestPos.u, h: gateH });
    rawGrounds.push(bestGround);
  }

  // Compute wrap-safe sector distances, forward hoop normals, and Gold/Silver/Bronze par times.
  const gates: RaceGate[] = [];
  let totalLengthM = 0;
  let cumulativeParS = 0;

  for (let i = 0; i < gateCount; i++) {
    const cur = rawPositions[i] as RingPos;
    const prev = i > 0 ? (rawPositions[i - 1] as RingPos) : cur;
    const next = i + 1 < gateCount ? (rawPositions[i + 1] as RingPos) : cur;

    let sectorDistM = 0;
    if (i > 0) {
      const dsPrev = deltaPosS(prev, cur, C);
      const duPrev = cur.u - prev.u;
      const dhPrev = cur.h - prev.h;
      sectorDistM = Math.hypot(dsPrev, duPrev, dhPrev);
      totalLengthM += sectorDistM;
      // Add slight launch allowance on the opening sector.
      const sectorSpeed = i === 1 ? profile.goldSpeedMps * 0.84 : profile.goldSpeedMps;
      cumulativeParS += sectorDistM / sectorSpeed;
    }

    // Forward hoop normal points toward next gate (final gate inherits arrival tangent).
    const fromPt = i + 1 < gateCount ? cur : prev;
    const toPt = i + 1 < gateCount ? next : cur;
    const nDs = deltaPosS(fromPt, toPt, C);
    const nDu = toPt.u - fromPt.u;
    const nDh = toPt.h - fromPt.h;
    const nLen = Math.hypot(nDs, nDu, nDh);
    const normalS = nLen > 1e-5 ? nDs / nLen : 1;
    const normalU = nLen > 1e-5 ? nDu / nLen : 0;
    const normalH = nLen > 1e-5 ? nDh / nLen : 0;

    gates.push({
      index: i,
      pos: cur,
      normalS,
      normalU,
      normalH,
      radiusM: profile.radiusM,
      boostImpulseMps: profile.boostImpulseMps,
      groundH: rawGrounds[i] ?? 0,
      sectorDistanceM: sectorDistM,
      parSplitS: cumulativeParS,
    });
  }

  const goldTimeS = Math.max(1, Math.round(cumulativeParS * 100) / 100);
  const silverTimeS = Math.round(goldTimeS * 1.18 * 100) / 100;
  const bronzeTimeS = Math.round(goldTimeS * 1.38 * 100) / 100;
  const lastGate = gates[gates.length - 1];
  if (lastGate) {
    gates[gates.length - 1] = { ...lastGate, parSplitS: goldTimeS };
  }
  const ringName = spec?.name || 'ring';

  return {
    id: `${ringName}:${kind}`,
    kind,
    title: profile.title,
    ringName,
    seedU32,
    circumferenceM: C,
    isCylinder,
    bandPairs,
    gates,
    totalLengthM,
    goldTimeS,
    silverTimeS,
    bronzeTimeS,
  };
}

/** Generates all 3 deterministic flight race circuits (`coastal-skimmer`, `canyon-slalom`, `arch-sprint`) for `spec`. */
export function generateAllRaceCourses(
  spec: RingSpec,
  options: GenerateRaceCourseOptions = {},
): readonly RaceCourse[] {
  const sharedSampler = options.groundSampler ?? defaultGroundSamplerForSpec(spec);
  const opts: GenerateRaceCourseOptions = {
    origin: options.origin,
    groundSampler: sharedSampler,
  };
  return RACE_COURSE_KINDS.map((kind) => generateRaceCourse(spec, kind, opts));
}
