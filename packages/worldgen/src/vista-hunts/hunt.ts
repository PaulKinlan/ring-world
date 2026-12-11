// The vista hunt generator (idea G7, design 57): for a ring and a UTC day, one hunt that is
// always solvable. Deterministic: the same ring and day give the same hunt on every machine.
import {
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, dcos, dsin, dsqrt } from '@arcward/detmath';
import { sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { provinceBlendAt, type RingContext } from '../context/ring-context.ts';
import { normaliseRingPos } from '../features/probe.ts';
import { sectorFeatures } from '../features/sector.ts';
import { featuresNear } from '../features/walking.ts';
import { heightAt } from '../terrain/layers.ts';
import { vistaClue, vistaPlainClue } from './clues.ts';
import { lookAlong, vistaSubjectDirs } from './predicate.ts';
import { vistaOffsetPos, vistaSightBlocked } from './sight.ts';
import { FALLBACK_TEMPLATE_ID, VISTA_TEMPLATES, vistaTemplate } from './templates.ts';
import type {
  VistaHunt,
  VistaLight,
  VistaPlace,
  VistaPlaceKind,
  VistaPose,
  VistaTemplate,
  VistaWindow,
} from './types.ts';
import { vistaWindow } from './window.ts';

const DAY_MS = 86_400_000;
/**
 * Radii around the landing ground searched in steps for near hunts before falling back to
 * sector landmarks: starts at walking scale (3 km) and widens only when no solvable place is found.
 */
const WALK_RADII_M = [3_000, 10_000, 30_000] as const;
/** Walking probe radius used around high-relief / coastal coarse anchors at widened radii (> 3 km). */
const WIDENED_PROBE_RADIUS_M = 2_000;
/** Maximum widened anchor pockets queried per widened radius step (keeps lookup well under 200 ms). */
const MAX_WIDENED_ANCHORS = 4;
/** Sector rings searched outward from the landing ground's sector before giving up on features. */
const MAX_SECTOR_RING = 3;
/** Places considered per template, best first. */
const TOP_CHOICES = 4;
const EYE_HEIGHT_M = 1.7;
/** How far off the subject the camera may point when the caller has no field of view to use. */
const AIM_TOLERANCE_RAD = 0.5;
const LANDING_SIZE_M = 100;
/**
 * Where a clear view is looked for: on the place itself, then on rings at these shares of the
 * allowed distance, this many spots each.
 */
const SOLUTION_RINGS: readonly (readonly [number, number])[] = [
  [0, 1],
  [0.45, 8],
  [0.9, 8],
];

export interface VistaHuntOptions {
  /** The landing ground hunts are measured from. Default: the ring's origin, on the centre line. */
  readonly start?: RingPos;
}

/** Whole days since 1970-01-01 for a civil date (proleptic Gregorian). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): string {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  const pad = (n: number, w: number) => String(n).padStart(w, '0');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** The UTC day index of a date given as `YYYY-MM-DD...`, milliseconds since the epoch, or a Date. */
export function vistaDayIndex(dateUTC: string | number | { getTime(): number }): number {
  if (typeof dateUTC === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(dateUTC);
    const year = Number(m?.[1]);
    const month = Number(m?.[2]);
    const day = Number(m?.[3]);
    if (!m || month < 1 || month > 12 || day < 1 || day > 31) {
      throw new RangeError(`vistaHunt: date "${dateUTC}" is not YYYY-MM-DD`);
    }
    return daysFromCivil(year, month, day);
  }
  const ms = typeof dateUTC === 'number' ? dateUTC : dateUTC?.getTime?.();
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    throw new RangeError('vistaHunt: date must be YYYY-MM-DD, finite milliseconds or a Date');
  }
  const days = Math.floor(ms / DAY_MS);
  if (!Number.isSafeInteger(days)) throw new RangeError('vistaHunt: date is out of range');
  return days;
}

interface Candidate {
  readonly feature: Feature;
  readonly ref: { i: number; j: number; id: number };
}

/** Per-day deterministic draws: `next()` is uniform in [0, 1). */
function dayDraws(ctx: RingContext, dayIndex: number): { seed: number; next(): number } {
  const seed = seed32(deriveSeed(ctx.spec.seed, 'vista-hunt', dayIndex));
  let n = 0;
  return { seed, next: () => toUnit(hash2(seed, n++, 0x51)) };
}

/** A seeded permutation of the templates for one block of days. */
function blockPermutation(ctx: RingContext, block: number): VistaTemplate[] {
  const seed = seed32(deriveSeed(ctx.spec.seed, 'vista-hunt-block', block));
  const order = VISTA_TEMPLATES.map((t) => t);
  for (let k = order.length - 1; k > 0; k--) {
    const pick = Math.floor(toUnit(hash2(seed, k, 0x7a)) * (k + 1));
    const tmp = order[k] as VistaTemplate;
    order[k] = order[pick] as VistaTemplate;
    order[pick] = tmp;
  }
  return order;
}

/**
 * Today's order of trying the templates. Days are dealt in blocks of six, each block a shuffle of
 * all six templates, so every template comes round once a block. A block that would open with the
 * template that closed the block before swaps its first two, so no two days running ask for the
 * same one (the swap never moves a block's last template, so the rule needs no history).
 */
function templateOrder(ctx: RingContext, dayIndex: number): VistaTemplate[] {
  const n = VISTA_TEMPLATES.length;
  const block = Math.floor(dayIndex / n);
  const perm = blockPermutation(ctx, block);
  if (perm[0] === blockPermutation(ctx, block - 1)[n - 1]) {
    const tmp = perm[0] as VistaTemplate;
    perm[0] = perm[1] as VistaTemplate;
    perm[1] = tmp;
  }
  const at = floorMod(dayIndex, n);
  return [...perm.slice(at), ...perm.slice(0, at)];
}

function sectorOf(
  ctx: RingContext,
  pos: RingPos,
): { i: number; j: number; S: number; countS: number } {
  const S = sectorSizeM(ctx.spec);
  const countS = Math.max(1, Math.ceil(ctx.spec.circumferenceM / S));
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  const i = clamp(Math.floor(absS / S), 0, countS - 1);
  return { i, j: Math.round(pos.u / S), S, countS };
}

function candidateFromFeature(feature: Feature, S: number, countS: number): Candidate {
  // Walking-scale ids are unique within the sector the feature itself lies in.
  const absS = feature.pos.ts0 * TILE_BASE_M + feature.pos.s;
  const i = clamp(Math.floor(absS / S), 0, countS - 1);
  return { feature, ref: { i, j: Math.round(feature.pos.u / S), id: feature.id } };
}

function horizDistSq(ctx: RingContext, a: RingPos, b: RingPos): number {
  const ds = deltaPosS(a, b, ctx.spec.circumferenceM);
  const du = b.u - a.u;
  return ds * ds + du * du;
}

/**
 * Sector-scale landmarks within `radiusM` of `start` (fast: queries only overlapping sectors).
 */
function sectorCandidatesWithin(ctx: RingContext, start: RingPos, radiusM: number): Candidate[] {
  const { i: i0, j: j0, S, countS } = sectorOf(ctx, start);
  const spanS = Math.min(Math.max(1, Math.ceil(radiusM / S)), Math.ceil(countS / 2));
  const spanU = Math.max(1, Math.ceil(radiusM / S));
  const rSq = radiusM * radiusM + 1e-6;
  const seenSec = new Set<string>();
  const out: Candidate[] = [];
  for (let di = -spanS; di <= spanS; di++) {
    const i = floorMod(i0 + di, countS);
    for (let dj = -spanU; dj <= spanU; dj++) {
      const j = j0 + dj;
      const key = `${i}/${j}`;
      if (seenSec.has(key)) continue;
      seenSec.add(key);
      let features: Feature[];
      try {
        features = sectorFeatures(ctx, i, j).features;
      } catch {
        continue;
      }
      for (const feature of features) {
        if (horizDistSq(ctx, start, feature.pos) <= rSq) {
          out.push({ feature, ref: { i, j, id: feature.id } });
        }
      }
    }
  }
  return out;
}

/**
 * Widened near search for radii beyond 3 km (10 km, 30 km): instead of scanning tens of thousands
 * of 256 m walking cells across empty ocean or flat plains, scans a coarse relief + coastline grid
 * inside `(prevRadiusM, radiusM]`, probes up to `MAX_WIDENED_ANCHORS` best-separated dry anchors
 * via `featuresNear(..., WIDENED_PROBE_RADIUS_M)`, and merges with any sector landmarks inside
 * `radiusM`. Fully deterministic (VH1) and stays well under the 200 ms budget even on open-sea rings.
 */
function widenedWalkPool(
  ctx: RingContext,
  start: RingPos,
  prevRadiusM: number,
  radiusM: number,
  prior: readonly Candidate[],
): Candidate[] {
  const { S, countS } = sectorOf(ctx, start);
  const C = ctx.spec.circumferenceM;
  const halfC = C * 0.5;
  const halfW = ctx.halfWidthM;
  const waterLevelM = ctx.waterLevelM;
  const rSq = radiusM * radiusM + 1e-6;
  const prevMinR = Math.max(0, prevRadiusM - WIDENED_PROBE_RADIUS_M * 0.5);
  const prevSq = prevMinR * prevMinR;

  const stride = radiusM <= 10_000 ? 1_000 : 1_500;
  const gridR = Math.ceil(radiusM / stride);
  const side = gridR * 2 + 1;
  const gridH = new Float64Array(side * side);
  gridH.fill(Number.NaN);
  const outerGridR = radiusM + stride;
  const outerGridRSq = outerGridR * outerGridR;

  for (let gy = -gridR; gy <= gridR; gy++) {
    const du = gy * stride;
    const u = start.u + du;
    if (Math.abs(u) > halfW) continue;
    for (let gx = -gridR; gx <= gridR; gx++) {
      const ds = gx * stride;
      if (Math.abs(ds) > halfC) continue;
      if (ds * ds + du * du > outerGridRSq) continue;
      const p = vistaOffsetPos(ctx.spec, start, ds, du);
      let h = Number.NaN;
      try {
        h = heightAt(ctx, p.ts0, p.s, p.u);
      } catch {
        continue;
      }
      if (Number.isFinite(h)) {
        gridH[(gy + gridR) * side + (gx + gridR)] = h;
      }
    }
  }

  interface Anchor {
    readonly ds: number;
    readonly du: number;
    readonly distSq: number;
    readonly priority: number;
  }
  const coastalAnchors: Anchor[] = [];
  const inlandAnchors: Anchor[] = [];
  const shoalAnchors: Anchor[] = [];
  for (let gy = -gridR; gy <= gridR; gy++) {
    const du = gy * stride;
    for (let gx = -gridR; gx <= gridR; gx++) {
      const ds = gx * stride;
      const dSq = ds * ds + du * du;
      if (dSq > rSq || dSq < prevSq) continue;
      const idx = (gy + gridR) * side + (gx + gridR);
      const h = gridH[idx] as number;
      if (!Number.isFinite(h)) continue;
      const isDry = h > waterLevelM + 0.5;
      if (!isDry && h <= waterLevelM - 45) continue;

      let relief = 0;
      let nearWater = false;
      const neighbors = [
        gx > -gridR ? idx - 1 : -1,
        gx < gridR ? idx + 1 : -1,
        gy > -gridR ? idx - side : -1,
        gy < gridR ? idx + side : -1,
      ];
      for (const nIdx of neighbors) {
        if (nIdx < 0) continue;
        const nh = gridH[nIdx] as number;
        if (!Number.isFinite(nh)) continue;
        const diff = Math.abs(h - nh);
        if (diff > relief) relief = diff;
        if (nh <= waterLevelM) nearWater = true;
      }
      if (isDry) {
        const anchor: Anchor = {
          ds,
          du,
          distSq: dSq,
          priority: relief + Math.max(0, h - waterLevelM) * 0.25,
        };
        if (nearWater) coastalAnchors.push(anchor);
        else inlandAnchors.push(anchor);
      } else {
        shoalAnchors.push({
          ds,
          du,
          distSq: dSq,
          priority: h - waterLevelM + relief,
        });
      }
    }
  }

  const byPriority = (a: Anchor, b: Anchor) =>
    b.priority - a.priority || a.distSq - b.distSq || a.ds - b.ds || a.du - b.du;
  coastalAnchors.sort(byPriority);
  inlandAnchors.sort(byPriority);
  shoalAnchors.sort(byPriority);

  const chosenAnchors: Anchor[] = [];
  const minSep = WIDENED_PROBE_RADIUS_M * 1.6;
  const minSepSq = minSep * minSep;
  const pickFrom = (list: readonly Anchor[], limit: number): void => {
    let picked = 0;
    for (const a of list) {
      if (picked >= limit || chosenAnchors.length >= MAX_WIDENED_ANCHORS) break;
      let tooClose = false;
      for (const c of chosenAnchors) {
        const dx = a.ds - c.ds;
        const dy = a.du - c.du;
        if (dx * dx + dy * dy < minSepSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      chosenAnchors.push(a);
      picked++;
    }
  };

  // Split widened probes between inland relief (peaks/ridges/canyons) and coasts (shores/basins)
  // so neither starves the other; fall back to shallow shoals only when no dry grid sample exists.
  if (inlandAnchors.length > 0 || coastalAnchors.length > 0) {
    const inlandQuota =
      coastalAnchors.length > 0 ? Math.ceil(MAX_WIDENED_ANCHORS / 2) : MAX_WIDENED_ANCHORS;
    pickFrom(inlandAnchors, inlandQuota);
    pickFrom(coastalAnchors, MAX_WIDENED_ANCHORS);
    pickFrom(inlandAnchors, MAX_WIDENED_ANCHORS);
  } else {
    pickFrom(shoalAnchors, MAX_WIDENED_ANCHORS);
  }

  const byKey = new Map<string, Candidate>();
  const addCandidate = (cand: Candidate): void => {
    const key = `${cand.ref.i}/${cand.ref.j}/${cand.ref.id}`;
    if (!byKey.has(key)) byKey.set(key, cand);
  };
  for (const cand of prior) addCandidate(cand);
  for (const cand of sectorCandidatesWithin(ctx, start, radiusM)) addCandidate(cand);

  for (const anchor of chosenAnchors) {
    const pos = vistaOffsetPos(ctx.spec, start, anchor.ds, anchor.du);
    let features: Feature[];
    try {
      features = featuresNear(ctx, pos, WIDENED_PROBE_RADIUS_M);
    } catch {
      continue;
    }
    for (const feature of features) {
      if (horizDistSq(ctx, start, feature.pos) <= rSq) {
        addCandidate(candidateFromFeature(feature, S, countS));
      }
    }
  }

  const merged = [...byKey.values()];
  merged.sort((a, b) => {
    if (b.feature.score !== a.feature.score) return b.feature.score - a.feature.score;
    return a.feature.id - b.feature.id;
  });
  return merged;
}

function walkPool(
  ctx: RingContext,
  start: RingPos,
  radiusM: number,
  prevRadiusM = 0,
  prior: readonly Candidate[] = [],
): Candidate[] {
  if (radiusM > WALK_RADII_M[0]) {
    return widenedWalkPool(ctx, start, prevRadiusM, radiusM, prior);
  }
  let features: Feature[];
  try {
    features = featuresNear(ctx, start, radiusM);
  } catch {
    return [];
  }
  const { S, countS } = sectorOf(ctx, start);
  return features.map((feature) => candidateFromFeature(feature, S, countS));
}

/**
 * Landmarks of the first sector with any, searching outward from the landing ground's sector.
 * The landing sector and its neighbours are tried in an order that changes with the day, so the
 * wider hunts move around; an empty sector (open sea) costs about a millisecond.
 */
function sectorPool(ctx: RingContext, start: RingPos, seed: number): Candidate[] {
  const { i: i0, j: j0, countS } = sectorOf(ctx, start);
  const seen = new Set<string>();
  for (let ring = 1; ring <= MAX_SECTOR_RING; ring++) {
    const cells: { i: number; j: number; order: number }[] = [];
    for (let di = -ring; di <= ring; di++) {
      for (let dj = -ring; dj <= ring; dj++) {
        const i = floorMod(i0 + di, countS);
        const j = j0 + dj;
        const key = `${i}/${j}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cells.push({ i, j, order: hash2(seed, i, j) });
      }
    }
    cells.sort((a, b) => a.order - b.order || a.i - b.i || a.j - b.j);
    for (const cell of cells) {
      let features: Feature[];
      try {
        features = sectorFeatures(ctx, cell.i, cell.j).features;
      } catch {
        continue; // Past the rim: no such sector.
      }
      if (features.length > 0) {
        return features.map((feature) => ({
          feature,
          ref: { i: cell.i, j: cell.j, id: feature.id },
        }));
      }
    }
  }
  return [];
}

function provinceName(ctx: RingContext, pos: RingPos): string {
  try {
    const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
    const name = ctx.provinceStyles[blend.dominantIndex]?.data.name;
    if (typeof name === 'string' && name.length > 0) return name;
  } catch {
    // Fall through to the neutral name.
  }
  return 'open';
}

/** Up to `TOP_CHOICES` of the best places of the wanted kinds, starting from the day's draw. */
function topCandidates(
  pool: readonly Candidate[],
  kinds: readonly FeatureKind[] | null,
  draw: number,
): Candidate[] {
  const matching = kinds ? pool.filter((c) => kinds.includes(c.feature.kind)) : pool;
  const top = matching.slice(0, TOP_CHOICES);
  if (top.length === 0) return top;
  const first = Math.min(top.length - 1, Math.floor(draw * top.length));
  return [...top.slice(first), ...top.slice(0, first)];
}

/**
 * The day's vista hunt for a ring: a template, the real place and time window that satisfy it,
 * and two clues. Every player on the ring gets the same hunt that UTC day (choice VH1). `light`
 * is `@arcward/light` (see `VistaLight`). Never unsolvable: when no template fits, the hunt is
 * the star at its height over any feature in reach, or over the landing ground itself.
 */
export function vistaHunt(
  ctx: RingContext,
  dateUTC: string | number | { getTime(): number },
  light: VistaLight,
  options: VistaHuntOptions = {},
): VistaHunt {
  if (!ctx?.spec || !Number.isFinite(ctx.spec.circumferenceM) || ctx.spec.circumferenceM <= 0) {
    throw new RangeError('vistaHunt: ctx must be a ring context');
  }
  const spec = ctx.spec;
  const dayIndex = vistaDayIndex(dateUTC);
  const draws = dayDraws(ctx, dayIndex);
  const start = normaliseRingPos(ctx, options.start ?? { ts0: 0, s: 0, u: 0, h: 0 });
  const startPos: RingPos = { ...start, u: clamp(start.u, -ctx.halfWidthM, ctx.halfWidthM) };

  let landing: RingPos | null = null;
  const walkByStep: (Candidate[] | undefined)[] = [];
  let sector: Candidate[] | null = null;
  const walkAtStep = (stepIdx: number): Candidate[] => {
    let cached = walkByStep[stepIdx];
    if (!cached) {
      const radiusM = WALK_RADII_M[stepIdx] as number;
      const prevRadiusM = stepIdx > 0 ? (WALK_RADII_M[stepIdx - 1] as number) : 0;
      const prior = stepIdx > 0 ? walkAtStep(stepIdx - 1) : [];
      cached = walkPool(ctx, startPos, radiusM, prevRadiusM, prior);
      walkByStep[stepIdx] = cached;
    }
    return cached;
  };
  const sectorCandidates = (): Candidate[] => {
    sector ??= sectorPool(ctx, startPos, draws.seed);
    return sector;
  };

  const order = templateOrder(ctx, dayIndex);

  const ground = (ts0: number, s: number, u: number): number => heightAt(ctx, ts0, s, u);
  const toleranceFor = (sizeM: number) => ({
    distanceM: Math.round(clamp(sizeM * 1.5, 40, 400)),
    aimRad: AIM_TOLERANCE_RAD,
  });

  /**
   * The window for `template` at a place, and a pose there with a clear view of the subject in
   * the middle of it. Null when the light never does what the template asks there, or when the
   * land hides the subject from everywhere within the tolerance (`mustBeClear`).
   */
  const solve = (
    template: VistaTemplate,
    pos: RingPos,
    sizeM: number,
    mustBeClear: boolean,
  ): { window: VistaWindow; pose: VistaPose; timeS: number } | null => {
    const absS = pos.ts0 * TILE_BASE_M + pos.s;
    const window = vistaWindow(spec, light, template.phase, absS, pos.u);
    if (!window) return null;
    const midFraction = floorMod(
      window.startFraction + floorMod(window.endFraction - window.startFraction, 1) / 2,
      1,
    );
    const rawTime = window.dayLengthS > 0 ? light.timeForDayFraction(spec, absS, midFraction) : 0;
    const timeS = Number.isFinite(rawTime) ? rawTime : 0;
    const dirs = vistaSubjectDirs(spec, template.subject, light, absS, pos.u, timeS);
    const reach = toleranceFor(sizeM).distanceM;
    for (const [ringShare, steps] of SOLUTION_RINGS) {
      for (let k = 0; k < steps; k++) {
        const angle = (k / steps) * 2 * Math.PI;
        const at = vistaOffsetPos(
          spec,
          pos,
          ringShare * reach * dcos(angle),
          ringShare * reach * dsin(angle),
        );
        if (Math.abs(at.u) > ctx.halfWidthM) continue;
        let h = pos.h;
        if (ringShare > 0) {
          h = ground(at.ts0, at.s, at.u);
          // Somewhere to stand: dry land, not a cliff away from the place.
          if (!Number.isFinite(h) || h <= ctx.waterLevelM + 0.5) continue;
          if (Math.abs(h - pos.h) > ringShare * reach) continue;
        }
        const eye: RingPos = { ...at, h: h + EYE_HEIGHT_M };
        for (const dir of dirs) {
          if (!vistaSightBlocked(spec, ground, eye, dir)) {
            return { window, pose: { pos: eye, look: lookAlong(dir) }, timeS };
          }
        }
      }
    }
    if (mustBeClear) return null;
    const dir = dirs[0] as readonly [number, number, number];
    return {
      window,
      pose: { pos: { ...pos, h: pos.h + EYE_HEIGHT_M }, look: lookAlong(dir) },
      timeS,
    };
  };

  type Solved = NonNullable<ReturnType<typeof solve>>;
  let chosen: { template: VistaTemplate; cand: Candidate | null; solved: Solved } | null = null;
  const tryPool = (
    template: VistaTemplate,
    candidates: readonly Candidate[],
    draw: number,
  ): boolean => {
    for (const cand of topCandidates(candidates, template.search.kinds, draw)) {
      const solved = solve(template, cand.feature.pos, cand.feature.sizeM, true);
      if (solved) {
        chosen = { template, cand, solved };
        return true;
      }
    }
    return false;
  };
  for (const template of order) {
    const draw = draws.next();
    const second = template.search.first === 'walk' ? 'sector' : 'walk';
    for (const which of [template.search.first, second] as const) {
      if (which === 'walk') {
        const steps = template.search.first === 'walk' ? WALK_RADII_M.length : 1;
        for (let stepIdx = 0; stepIdx < steps; stepIdx++) {
          if (tryPool(template, walkAtStep(stepIdx), draw)) break;
        }
      } else {
        tryPool(template, sectorCandidates(), draw);
      }
      if (chosen) break;
    }
    if (chosen) break;
  }
  if (!chosen) {
    // No template found a place of its kind with its light and a clear view. Midday holds under
    // any light: take any feature in reach with a clear view of the star at its height, then any
    // feature at all, and with no feature, the landing ground.
    const template = vistaTemplate(FALLBACK_TEMPLATE_ID) as VistaTemplate;
    const draw = draws.next();
    let nearAll: Candidate[] = [];
    for (let stepIdx = 0; stepIdx < WALK_RADII_M.length; stepIdx++) {
      const atStep = walkAtStep(stepIdx);
      if (atStep.length > 0) {
        nearAll = atStep;
        break;
      }
    }
    const all = [
      ...topCandidates(nearAll, null, draw),
      ...topCandidates(sectorCandidates(), null, draw),
    ];
    for (const mustBeClear of [true, false]) {
      for (const cand of all) {
        const solved = solve(template, cand.feature.pos, cand.feature.sizeM, mustBeClear);
        if (solved) {
          chosen = { template, cand, solved };
          break;
        }
      }
      if (chosen) break;
    }
    if (!chosen) {
      let h = 0;
      try {
        const g = ground(startPos.ts0, startPos.s, startPos.u);
        if (Number.isFinite(g)) h = g;
      } catch {
        // Keep the datum.
      }
      landing = { ...startPos, h };
      chosen = {
        template,
        cand: null,
        solved: solve(template, landing, LANDING_SIZE_M, false) as Solved,
      };
    }
  }

  const { template, cand, solved } = chosen;
  const { window } = solved;
  const pos: RingPos = cand ? { ...cand.feature.pos } : (landing as RingPos);
  const kind: VistaPlaceKind = cand ? cand.feature.kind : 'landing';
  const tolerance = toleranceFor(cand ? cand.feature.sizeM : LANDING_SIZE_M);

  const alongM = deltaPosS(startPos, pos, spec.circumferenceM);
  const acrossM = pos.u - startPos.u;
  const place: VistaPlace = {
    pos,
    kind,
    ...(cand ? { feature: cand.ref, nameSeed: cand.feature.nameSeed } : {}),
    province: provinceName(ctx, pos),
    distanceFromStartM: dsqrt(alongM * alongM + acrossM * acrossM),
  };
  const clueInput = {
    spec,
    template: template.id,
    subject: template.subject,
    kind,
    province: place.province,
    window,
    tolerance,
    alongM,
    acrossM,
  };
  return {
    v: 1,
    ringKey: ctx.ringKey,
    date: civilFromDays(dayIndex),
    dayIndex,
    template: template.id,
    subject: template.subject,
    place,
    window,
    clue: vistaClue(clueInput),
    plainClue: vistaPlainClue(clueInput),
    tolerance,
    solution: { pose: solved.pose, timeS: solved.timeS },
  };
}
