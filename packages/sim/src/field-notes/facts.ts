// What is in view: the facts for a photo (idea W9, design 49, task `sim-field-note-facts`,
// #4915). For a camera pose, lens and time, gathers a small bundle of true facts from the
// generator's own functions: the province, the lie of the land, the named features in the
// frame, the lineages that live here, the weather, the season, the star and any eclipse.
// Pure and deterministic. It writes no sentences (that is `web-field-note-template`) and it
// carries no player text: see `types.ts` and `fieldNoteFactsAreGenerated`.

import { decodeSector, featureName } from '@arcward/address';
import {
  FEATURE_KIND_IDS,
  type Feature,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { dayLengthS, lightAt } from '@arcward/light';
import {
  classifySeasonQuarter,
  climateInto,
  createClimateSample,
  type FaunaSpecies,
  featuresNear,
  generateFaunaCatalog,
  generateTreeOfLife,
  heightAt,
  type Lineage,
  materialAt,
  type ProvinceAssemblage,
  provinceAssemblage,
  provinceBlendAt,
  type RingContext,
  type Species,
  type TreeOfLife,
  vistaOffsetPos,
  vistaSightBlocked,
  weatherAt,
} from '@arcward/worldgen';
import { isEcologyRingSterile } from '../ecology/option-b.ts';
import { intersectRingArch, sectorNameAt, viewDirection } from '../survey/arch.ts';
import {
  type ContentWord,
  FIELD_NOTE_AIRS,
  FIELD_NOTE_ECLIPSES,
  FIELD_NOTE_HEADINGS,
  FIELD_NOTE_MAX_FEATURES,
  FIELD_NOTE_MAX_LINEAGES,
  FIELD_NOTE_PHASES,
  FIELD_NOTE_PRECIP_LEVELS,
  FIELD_NOTE_SHARES,
  FIELD_NOTE_SKIES,
  FIELD_NOTE_STORMS,
  FIELD_NOTE_TERRAIN_FORMS,
  FIELD_NOTE_WINDS,
  type FieldNoteEclipse,
  type FieldNoteFacts,
  type FieldNoteFeature,
  type FieldNoteHeading,
  type FieldNoteLineage,
  type FieldNoteOptions,
  type FieldNotePhase,
  type FieldNotePose,
  type FieldNoteProvince,
  type FieldNoteShare,
  type FieldNoteStar,
  type FieldNoteSubject,
  type FieldNoteTerrain,
  type FieldNoteTerrainForm,
  type FieldNoteWaterKind,
  type FieldNoteWeather,
  type GeneratedName,
} from './types.ts';

/** How far from the camera named features are looked for, metres. */
export const FIELD_NOTE_FEATURE_RANGE_M = 2500;
const DEFAULT_FOV_DEG = 60;
const MIN_FOV_DEG = 5;
const MAX_FOV_DEG = 150;
const DEFAULT_ASPECT = 16 / 9;
/** A feature counts as in the frame inside this share of the half field of view. */
const FRAME_SHARE = 0.95;
/** Sight lines are checked for this many candidates at most, to hold the time budget. */
const MAX_SIGHT_CHECKS = 8;
const SLOPE_STEP_M = 4;
const SHORE_PROBE_M = 40;
/** How far the middle of the picture is followed over the ground before the arch is tried. */
const SUBJECT_RANGE_M = 6000;
const SUBJECT_FIRST_STEP_M = 2;
const SUBJECT_STEP_GROWTH = 1.12;
const VACUUM_DENSITY = 0.02;
const DEG = 180 / Math.PI;

const FEATURE_KINDS = Object.keys(FEATURE_KIND_IDS);
/** The kind passed to the name generator for a lineage: an unknown kind gives a bare name. */
const LINEAGE_NAME_KIND = '';

/** Every fixed word a bundle may hold. */
const VOCABULARY: ReadonlySet<string> = new Set<string>([
  ...FIELD_NOTE_TERRAIN_FORMS,
  ...FIELD_NOTE_HEADINGS,
  ...FIELD_NOTE_SHARES,
  ...FIELD_NOTE_SKIES,
  ...FIELD_NOTE_WINDS,
  ...FIELD_NOTE_AIRS,
  ...FIELD_NOTE_STORMS,
  ...FIELD_NOTE_PRECIP_LEVELS,
  ...FIELD_NOTE_PHASES,
  ...FIELD_NOTE_ECLIPSES,
  ...FEATURE_KINDS,
  // Subject and water kinds.
  ...['ground', 'water', 'arch', 'sky', 'sea', 'lake', 'river', 'stream'],
  // Light schemes.
  ...['squares', 'orbital', 'artificial'],
  // Precipitation and seasons.
  ...['rain', 'snow', 'dust', 'spring-bloom', 'summer-peak', 'autumn-drift', 'winter-refuge'],
  // Lineage traits: kingdom, habitat, surface, gait, role.
  ...['flora', 'fauna', 'drifters', 'land', 'air', 'wall'],
  ...['bark', 'scale', 'fur', 'chitin', 'glassy'],
  ...['sessile', 'drift', 'walk', 'crawl', 'swim', 'wing'],
  ...['producer', 'grazer', 'browser', 'predator', 'scavenger', 'pollinator', 'decomposer'],
  'filter-feeder',
  // Animal builds ('grazer' is above).
  ...['glider', 'shoaler', 'burrower', 'construct'],
]);

function round(x: number, digits: number): number {
  if (!Number.isFinite(x)) return 0;
  const k = 10 ** digits;
  const r = Math.round(x * k) / k;
  return r === 0 ? 0 : r;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function degrees360(rad: number): number {
  const d = round(floorMod(rad * DEG, 360), 1);
  return d >= 360 ? 0 : d;
}

function headingOf(yawRad: number): FieldNoteHeading {
  const q = floorMod(Math.round(yawRad / (Math.PI / 2)), 4);
  return q === 0 ? 'spinward' : q === 1 ? 'plus-rim' : q === 2 ? 'antispinward' : 'minus-rim';
}

function validSpec(ctx: RingContext | null | undefined): ctx is RingContext {
  const spec = ctx && typeof ctx === 'object' ? ctx.spec : null;
  return (
    !!spec &&
    typeof spec === 'object' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

function safePos(spec: RingSpec, pos: Partial<RingPos> | null | undefined): RingPos | null {
  if (!pos || typeof pos !== 'object') return null;
  const { ts0, s, u, h } = pos;
  if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u) || !Number.isFinite(h)) {
    return null;
  }
  const tiles = spec.circumferenceM / TILE_BASE_M;
  const along = s as number;
  const carry = Math.floor(along / TILE_BASE_M);
  const half = spec.widthM / 2;
  return {
    ts0: floorMod((ts0 as number) + carry, tiles),
    s: along - carry * TILE_BASE_M,
    u: clamp(u as number, -half, half),
    h: h as number,
  };
}

const STAR_UNKNOWN: FieldNoteStar = Object.freeze({
  scheme: 'artificial',
  phase: 'day',
  visible: 1,
  elevationDeg: 90,
  azimuthDeg: 0,
  inFrame: false,
});

function emptyFacts(star: FieldNoteStar = STAR_UNKNOWN): FieldNoteFacts {
  return {
    v: 1,
    place: null,
    province: null,
    terrain: null,
    subject: null,
    features: [],
    lineages: [],
    weather: null,
    season: null,
    star,
    eclipse: 'none',
  };
}

/** The camera's lens as angles, and its axes in the local (s, u, h) frame. */
interface Frame {
  readonly forward: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  readonly halfH: number;
  readonly halfV: number;
}

function frameFor(yaw: number, pitch: number, fovDeg: number, aspect: number): Frame {
  const fov =
    Number.isFinite(fovDeg) && fovDeg > 0
      ? clamp(fovDeg, MIN_FOV_DEG, MAX_FOV_DEG)
      : DEFAULT_FOV_DEG;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? clamp(aspect, 0.2, 5) : DEFAULT_ASPECT;
  const halfV = (fov * Math.PI) / 360;
  const halfH = Math.atan(Math.tan(halfV) * safeAspect);
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);
  return {
    forward: viewDirection(yaw, pitch),
    right: [-sy, cy, 0],
    up: [-sp * cy, -sp * sy, cp],
    halfH,
    halfV,
  };
}

/** Angles of direction `d` from the middle of the picture, or `null` when it is behind. */
function frameAngles(
  frame: Frame,
  d: readonly [number, number, number],
): { h: number; v: number } | null {
  const f = d[0] * frame.forward[0] + d[1] * frame.forward[1] + d[2] * frame.forward[2];
  if (!(f > 1e-9)) return null;
  const r = d[0] * frame.right[0] + d[1] * frame.right[1] + d[2] * frame.right[2];
  const u = d[0] * frame.up[0] + d[1] * frame.up[1] + d[2] * frame.up[2];
  return { h: Math.atan2(r, f), v: Math.atan2(u, f) };
}

function inFrame(frame: Frame, d: readonly [number, number, number], share: number): boolean {
  const a = frameAngles(frame, d);
  return !!a && Math.abs(a.h) <= frame.halfH * share && Math.abs(a.v) <= frame.halfV * share;
}

type Ground = (ts0: number, s: number, u: number) => number;

function groundFor(ctx: RingContext, options: FieldNoteOptions): Ground {
  const custom = typeof options.heightAt === 'function' ? options.heightAt : null;
  return (ts0, s, u) => {
    if (custom) {
      try {
        const h = custom(ts0, s, u);
        if (Number.isFinite(h)) return h;
      } catch {
        // Fall through to the ring as generated.
      }
    }
    return heightAt(ctx, ts0, s, u);
  };
}

function waterKindAt(
  options: FieldNoteOptions,
  ts0: number,
  s: number,
  u: number,
): FieldNoteWaterKind | null {
  const water = options.water;
  if (!water || typeof water.waterAt !== 'function') return null;
  try {
    const w = water.waterAt(ts0, s, u);
    if (!w || !(w.depthM > 0) || w.kind === 'none' || w.kind === 'groundwater') return null;
    return w.kind;
  } catch {
    return null;
  }
}

function provinceFacts(
  ctx: RingContext,
  pos: RingPos,
): {
  province: FieldNoteProvince | null;
  styleIndex: number;
  cellS: number;
  cellU: number;
} {
  try {
    const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
    const data = ctx.provinceStyles[blend.dominantIndex]?.data;
    if (data && typeof data.id === 'string' && typeof data.name === 'string') {
      return {
        province: { styleId: data.id as ContentWord, name: data.name as ContentWord },
        styleIndex: blend.dominantIndex,
        cellS: blend.cellS,
        cellU: blend.cellU,
      };
    }
  } catch {
    // No province here.
  }
  return { province: null, styleIndex: -1, cellS: 0, cellU: 0 };
}

function terrainFacts(
  ctx: RingContext,
  pos: RingPos,
  ground: Ground,
  options: FieldNoteOptions,
): FieldNoteTerrain {
  const { spec } = ctx;
  const g = ground(pos.ts0, pos.s, pos.u);
  const at = (alongM: number, acrossM: number): RingPos =>
    vistaOffsetPos(spec, pos, alongM, acrossM);
  const heightOf = (p: RingPos): number => ground(p.ts0, p.s, p.u);
  const dS = (heightOf(at(SLOPE_STEP_M, 0)) - heightOf(at(-SLOPE_STEP_M, 0))) / (2 * SLOPE_STEP_M);
  const dU = (heightOf(at(0, SLOPE_STEP_M)) - heightOf(at(0, -SLOPE_STEP_M))) / (2 * SLOPE_STEP_M);
  const grade = Math.sqrt(dS * dS + dU * dU);
  const slopeDeg = Number.isFinite(grade) ? Math.atan(grade) * DEG : 0;

  let material: ContentWord | null = null;
  try {
    const key = ctx.materialsById[materialAt(ctx, pos.ts0, pos.s, pos.u)]?.key;
    if (typeof key === 'string') material = key as ContentWord;
  } catch {
    material = null;
  }

  const water = waterKindAt(options, pos.ts0, pos.s, pos.u);
  let form: FieldNoteTerrainForm;
  if (material === 'foundation') form = 'foundation';
  else if (water === 'sea' || water === 'lake') form = 'open-water';
  else {
    let shore = water !== null;
    if (!shore && options.water) {
      const probes: readonly [number, number][] = [
        [SHORE_PROBE_M, 0],
        [-SHORE_PROBE_M, 0],
        [0, SHORE_PROBE_M],
        [0, -SHORE_PROBE_M],
      ];
      for (const [a, b] of probes) {
        const p = at(a, b);
        if (waterKindAt(options, p.ts0, p.s, p.u)) {
          shore = true;
          break;
        }
      }
    }
    form = shore
      ? 'shore'
      : slopeDeg < 4
        ? 'flat'
        : slopeDeg < 14
          ? 'rolling'
          : slopeDeg < 35
            ? 'steep'
            : 'cliff';
  }
  return {
    form,
    groundM: round(g, 1),
    aboveGroundM: round(Math.max(0, pos.h - g), 1),
    slopeDeg: round(slopeDeg, 1),
    material,
    water,
  };
}

/**
 * What the middle of the picture lands on. A short march along the view over the ground (and
 * the water, when given), then the ring's own arch, then the sky. The survey ray
 * (`surveyView`) answers the same question to the metre but takes several milliseconds; a note
 * needs "ground, water, arch or sky" and a rough distance, inside the 2 ms budget.
 */
function subjectFacts(
  ctx: RingContext,
  pos: RingPos,
  dir: readonly [number, number, number],
  ground: Ground,
  options: FieldNoteOptions,
): FieldNoteSubject {
  const { spec } = ctx;
  const water = options.water && typeof options.water.waterAt === 'function' ? options.water : null;
  const flat = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1]);
  const halfWidth = spec.widthM / 2;
  const range = Math.min(SUBJECT_RANGE_M, spec.radiusM * 0.5);
  let prevT = 0;
  for (let t = SUBJECT_FIRST_STEP_M; t <= range && flat > 1e-6; t *= SUBJECT_STEP_GROWTH) {
    const along = dir[0] * t;
    const across = dir[1] * t;
    const at = vistaOffsetPos(spec, pos, along, across);
    if (Math.abs(at.u) > halfWidth) break;
    // The ring curves up ahead and behind: ground that far along stands higher by d^2 / 2R.
    const rise = (along * along) / (2 * spec.radiusM);
    const rayH = pos.h + dir[2] * t - rise;
    if (water) {
      try {
        const w = water.waterAt(at.ts0, at.s, at.u);
        if (
          w &&
          w.depthM > 0 &&
          w.kind !== 'none' &&
          w.kind !== 'groundwater' &&
          Number.isFinite(w.surfaceM) &&
          rayH <= w.surfaceM
        ) {
          return { kind: 'water', distanceM: round((prevT + t) / 2, 0), water: w.kind };
        }
      } catch {
        // No water known here.
      }
    }
    const g = ground(at.ts0, at.s, at.u);
    if (Number.isFinite(g) && rayH <= g) {
      return { kind: 'ground', distanceM: round((prevT + t) / 2, 0), water: null };
    }
    prevT = t;
  }
  if (flat <= 1e-6 && dir[2] < 0) {
    return {
      kind: 'ground',
      distanceM: round(Math.max(0, pos.h - ground(pos.ts0, pos.s, pos.u)), 0),
      water: null,
    };
  }
  const arch = intersectRingArch(spec, pos, dir);
  if (arch && Number.isFinite(arch.distanceM)) {
    return { kind: 'arch', distanceM: round(arch.distanceM, 0), water: null };
  }
  return { kind: 'sky', distanceM: null, water: null };
}

/** Local (s, u, h) vector from the eye to a feature, following the ring's curve. */
function vectorTo(spec: RingSpec, eye: RingPos, target: RingPos): [number, number, number] {
  const c = spec.circumferenceM;
  let ds = (target.ts0 - eye.ts0) * TILE_BASE_M + (target.s - eye.s);
  ds = floorMod(ds + c / 2, c) - c / 2;
  const r = spec.radiusM;
  const phi = ds / r;
  const half = Math.sin(phi / 2);
  return [
    (r - target.h) * Math.sin(phi),
    target.u - eye.u,
    2 * r * half * half + target.h * Math.cos(phi) - eye.h,
  ];
}

function featureFacts(
  ctx: RingContext,
  pos: RingPos,
  frame: Frame,
  ground: Ground,
): FieldNoteFeature[] {
  let near: Feature[];
  try {
    near = featuresNear(ctx, pos, FIELD_NOTE_FEATURE_RANGE_M);
  } catch {
    return [];
  }
  interface Candidate {
    readonly feature: Feature;
    readonly dir: [number, number, number];
    readonly distM: number;
    readonly offset: number;
    readonly rank: number;
  }
  const candidates: Candidate[] = [];
  for (const feature of near) {
    if (!feature || !FEATURE_KINDS.includes(feature.kind) || !Number.isFinite(feature.nameSeed)) {
      continue;
    }
    const v = vectorTo(ctx.spec, pos, feature.pos);
    const distM = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (!(distM > 1) || !Number.isFinite(distM)) continue;
    const dir: [number, number, number] = [v[0] / distM, v[1] / distM, v[2] / distM];
    const angles = frameAngles(frame, dir);
    if (
      !angles ||
      Math.abs(angles.h) > frame.halfH * FRAME_SHARE ||
      Math.abs(angles.v) > frame.halfV * FRAME_SHARE
    ) {
      continue;
    }
    const score = Number.isFinite(feature.score) ? feature.score : 0;
    candidates.push({ feature, dir, distM, offset: angles.h, rank: score / (1 + distM / 800) });
  }
  candidates.sort(
    (a, b) => b.rank - a.rank || a.distM - b.distM || a.feature.nameSeed - b.feature.nameSeed,
  );
  const out: FieldNoteFeature[] = [];
  const limit = Math.min(candidates.length, MAX_SIGHT_CHECKS);
  for (let i = 0; i < limit && out.length < FIELD_NOTE_MAX_FEATURES; i++) {
    const c = candidates[i] as Candidate;
    if (vistaSightBlocked(ctx.spec, ground, pos, c.dir)) continue;
    const bearing = Math.atan2(c.dir[1], c.dir[0]);
    out.push({
      kind: c.feature.kind,
      name: featureName(c.feature.kind, c.feature.nameSeed) as GeneratedName,
      nameSeed: c.feature.nameSeed,
      bearingDeg: degrees360(bearing),
      heading: headingOf(bearing),
      offsetDeg: round(c.offset * DEG, 1),
      distanceM: round(c.distM, 0),
    });
  }
  return out;
}

interface LifeCache {
  readonly tree: TreeOfLife;
  readonly speciesById: ReadonlyMap<string, Species>;
  readonly lineagesByIndex: ReadonlyMap<number, Lineage>;
  readonly assemblages: Map<string, ProvinceAssemblage>;
  readonly fauna: readonly FaunaSpecies[];
}

const lifeCaches = new WeakMap<RingContext, LifeCache | null>();
const ASSEMBLAGE_CACHE_LIMIT = 64;

function lifeFor(ctx: RingContext): LifeCache | null {
  const cached = lifeCaches.get(ctx);
  if (cached !== undefined) return cached;
  let made: LifeCache | null = null;
  try {
    if (!isEcologyRingSterile(ctx.spec)) {
      const tree = generateTreeOfLife(ctx.spec);
      let fauna: readonly FaunaSpecies[] = [];
      try {
        fauna = generateFaunaCatalog(ctx.spec).species;
      } catch {
        fauna = [];
      }
      made = {
        tree,
        fauna,
        speciesById: new Map(tree.species.map((sp) => [sp.id, sp])),
        lineagesByIndex: new Map(tree.lineages.map((l) => [l.index, l])),
        assemblages: new Map(),
      };
    }
  } catch {
    made = null;
  }
  lifeCaches.set(ctx, made);
  return made;
}

/** The same province seed the biome scanner uses, so both name the same living things. */
function provinceSeed(ringSeed: bigint, cellS: number, cellU: number): bigint {
  const sBits = BigInt.asUintN(32, BigInt(Math.trunc(cellS)));
  const uBits = BigInt.asUintN(32, BigInt(Math.trunc(cellU) + 1024));
  return BigInt.asUintN(64, ringSeed ^ (sBits * 0x9e37_79b9n) ^ (uBits * 0xbf58_476dn));
}

function shareOf(abundance: number): FieldNoteShare {
  return abundance >= 0.3 ? 'dominant' : abundance >= 0.1 ? 'common' : 'scattered';
}

const climateScratch = createClimateSample();

/** Animals whose liking for warmth and wet fits this place, best fit first. */
function animalFacts(
  ctx: RingContext,
  life: LifeCache,
  pos: RingPos,
  groundM: number,
  overWater: boolean,
  limit: number,
): FieldNoteLineage[] {
  if (limit <= 0 || life.fauna.length === 0) return [];
  let normTemp: number;
  let normWet: number;
  try {
    const sNorm = clamp((pos.ts0 + pos.s / TILE_BASE_M) * ctx.invTilesAround0, 0, 0.999_999_999);
    const uNorm = clamp(pos.u * ctx.invHalfWidthM, -1, 1);
    const climate = climateInto(ctx, sNorm, uNorm, climateScratch, groundM);
    normTemp = clamp((climate.tempC + 20) / 60, 0, 1);
    normWet = clamp(climate.wetness, 0, 1);
  } catch {
    return [];
  }
  if (!Number.isFinite(normTemp) || !Number.isFinite(normWet)) return [];
  const scored: { sp: FaunaSpecies; fit: number }[] = [];
  for (const sp of life.fauna) {
    if (
      overWater ? sp.bodyPlan !== 'shoaler' && sp.bodyPlan !== 'glider' : sp.bodyPlan === 'shoaler'
    ) {
      continue;
    }
    const fit =
      1 -
      Math.abs(sp.preferredTemp - normTemp) * 0.6 -
      Math.abs(sp.preferredMoisture - normWet) * 0.4;
    if (fit >= 0.6) scored.push({ sp, fit });
  }
  scored.sort((a, b) => b.fit - a.fit || a.sp.id - b.sp.id);
  const out: FieldNoteLineage[] = [];
  const seen = new Set<number>();
  for (const { sp, fit } of scored) {
    if (out.length >= limit) break;
    const l = life.lineagesByIndex.get(sp.lineageId);
    if (!l || seen.has(l.index) || !Number.isFinite(l.nameSeed)) continue;
    const role = sp.ecologySpeciesId
      ? (life.speciesById.get(sp.ecologySpeciesId)?.role ?? null)
      : null;
    const words = [l.kingdom, l.habitat, l.surface, l.gait, sp.bodyPlan, role ?? 'grazer'];
    if (!words.every((w) => VOCABULARY.has(w))) continue;
    seen.add(l.index);
    out.push({
      name: featureName(LINEAGE_NAME_KIND, l.nameSeed) as GeneratedName,
      nameSeed: l.nameSeed,
      kingdom: l.kingdom,
      habitat: l.habitat,
      surface: l.surface,
      gait: l.gait,
      role,
      body: sp.bodyPlan,
      share: fit >= 0.85 ? 'common' : 'scattered',
    });
  }
  return out;
}

function lineageFacts(
  ctx: RingContext,
  pos: RingPos,
  terrain: FieldNoteTerrain | null,
  styleIndex: number,
  cellS: number,
  cellU: number,
  nearWater: boolean,
): FieldNoteLineage[] {
  const life = lifeFor(ctx);
  const style = ctx.provinceStyles[styleIndex]?.data;
  if (!life || !style || !Number.isFinite(cellS) || !Number.isFinite(cellU)) return [];
  const overWater = terrain?.form === 'open-water';
  const animals = animalFacts(ctx, life, pos, terrain?.groundM ?? 0, overWater, 2);
  const plantLimit = FIELD_NOTE_MAX_LINEAGES - Math.min(animals.length, 1);
  const key = `${style.id}:${cellS}:${cellU}`;
  let assemblage = life.assemblages.get(key);
  if (!assemblage) {
    try {
      assemblage = provinceAssemblage(life.tree, style, provinceSeed(ctx.spec.seed, cellS, cellU));
    } catch {
      return [];
    }
    if (life.assemblages.size >= ASSEMBLAGE_CACHE_LIMIT) {
      const oldest = life.assemblages.keys().next().value;
      if (oldest !== undefined) life.assemblages.delete(oldest);
    }
    life.assemblages.set(key, assemblage);
  }
  interface Tally {
    readonly lineage: Lineage;
    abundance: number;
    top: Species;
    topAbundance: number;
  }
  const tallies = new Map<number, Tally>();
  for (const member of assemblage.members) {
    const species = life.speciesById.get(member.speciesId);
    const lineage = life.lineagesByIndex.get(member.lineageIndex);
    if (!species || !lineage || !(member.abundance > 0)) continue;
    if (lineage.habitat === 'sea' && !nearWater) continue;
    // Over open water the land's plants are not what the picture shows.
    if (overWater && (lineage.habitat === 'land' || lineage.habitat === 'wall')) continue;
    const tally = tallies.get(lineage.index);
    if (!tally) {
      tallies.set(lineage.index, {
        lineage,
        abundance: member.abundance,
        top: species,
        topAbundance: member.abundance,
      });
    } else {
      tally.abundance += member.abundance;
      if (member.abundance > tally.topAbundance) {
        tally.top = species;
        tally.topAbundance = member.abundance;
      }
    }
  }
  const ranked = [...tallies.values()].sort(
    (a, b) => b.abundance - a.abundance || a.lineage.index - b.lineage.index,
  );
  const out: FieldNoteLineage[] = [];
  for (const t of ranked) {
    if (out.length >= plantLimit) break;
    const l = t.lineage;
    const words = [l.kingdom, l.habitat, l.surface, l.gait, t.top.role];
    if (!words.every((w) => VOCABULARY.has(w)) || !Number.isFinite(l.nameSeed)) continue;
    out.push({
      name: featureName(LINEAGE_NAME_KIND, l.nameSeed) as GeneratedName,
      nameSeed: l.nameSeed,
      kingdom: l.kingdom,
      habitat: l.habitat,
      surface: l.surface,
      gait: l.gait,
      role: t.top.role,
      body: null,
      share: shareOf(t.abundance),
    });
  }
  for (const animal of animals) {
    if (out.length >= FIELD_NOTE_MAX_LINEAGES) break;
    if (!out.some((o) => o.nameSeed === animal.nameSeed)) out.push(animal);
  }
  return out;
}

/** How bright the star stands at a place and time, 0 to 1: how much shows, and how high. */
function starLevel(spec: RingSpec, absS: number, u: number, timeS: number): number {
  const light = lightAt(spec, absS, u, timeS);
  const z = Number.isFinite(light.sunDirLocal[2]) ? light.sunDirLocal[2] : 0;
  const visible = Number.isFinite(light.sunVisible) ? clamp(light.sunVisible, 0, 1) : 0;
  return visible * clamp(z / 0.2, 0, 1);
}

function starFacts(
  spec: RingSpec,
  pos: RingPos,
  timeS: number,
  frame: Frame | null,
): { star: FieldNoteStar; eclipse: FieldNoteEclipse; level: number } {
  const scheme = spec.light?.kind;
  if (scheme !== 'squares' && scheme !== 'orbital' && scheme !== 'artificial') {
    return { star: STAR_UNKNOWN, eclipse: 'none', level: 1 };
  }
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  const light = lightAt(spec, absS, pos.u, timeS);
  const [x, y, z] = light.sunDirLocal;
  const ok = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
  // A star under the horizon does not show, whatever the scheme says of its disc.
  const disc = Number.isFinite(light.sunVisible) ? clamp(light.sunVisible, 0, 1) : 0;
  const visible = ok && z > 0 ? disc : 0;
  const level = ok ? visible * clamp(z / 0.2, 0, 1) : 0;

  let phase: FieldNotePhase;
  if (level >= 0.9) phase = 'day';
  else if (visible <= 0.05) phase = 'night';
  else {
    const dayS = dayLengthS(spec);
    const stepS = Number.isFinite(dayS) && dayS > 0 ? dayS / 400 : 60;
    phase = starLevel(spec, absS, pos.u, timeS + stepS) >= level ? 'dawn' : 'dusk';
  }
  const eclipse: FieldNoteEclipse =
    scheme !== 'squares' ? 'none' : disc <= 0.02 ? 'total' : disc < 0.98 ? 'partial' : 'none';
  const showing = visible > 0.02;
  return {
    star: {
      scheme,
      phase,
      visible: round(visible, 2),
      elevationDeg: ok ? round(Math.asin(clamp(z, -1, 1)) * DEG, 1) : 0,
      azimuthDeg: ok ? degrees360(Math.atan2(y, x)) : 0,
      inFrame: !!frame && showing && inFrame(frame, [x, y, z], 1),
    },
    eclipse,
    level,
  };
}

function weatherFacts(
  ctx: RingContext,
  pos: RingPos,
  timeS: number,
  lit: number,
): { weather: FieldNoteWeather; seasonPhase: number } | null {
  const density = ctx.spec.atmosphere?.density;
  if (typeof density === 'number' && Number.isFinite(density) && density <= VACUUM_DENSITY) {
    return null;
  }
  try {
    const w = weatherAt(ctx, pos, timeS, { lit, litGradS: 0 });
    const windMps = Math.sqrt(w.windS_mps * w.windS_mps + w.windU_mps * w.windU_mps);
    const precip = VOCABULARY.has(w.precipKind) || w.precipKind === 'none' ? w.precipKind : 'none';
    const rate = precip === 'none' || !Number.isFinite(w.precipRate) ? 0 : w.precipRate;
    if (!Number.isFinite(windMps) || !Number.isFinite(w.tempC)) return null;
    return {
      weather: {
        sky: w.cloudCover < 0.2 ? 'clear' : w.cloudCover < 0.7 ? 'broken' : 'overcast',
        precip,
        precipLevel: rate <= 0 ? 'none' : rate < 0.5 ? 'light' : 'heavy',
        wind: windMps < 2 ? 'calm' : windMps < 8 ? 'breeze' : windMps < 17 ? 'strong' : 'gale',
        windMps: round(windMps, 1),
        windHeading: headingOf(Math.atan2(w.windU_mps, w.windS_mps)),
        tempC: round(w.tempC, 0),
        air: w.visibilityM >= 20_000 ? 'clear' : w.visibilityM >= 2000 ? 'hazy' : 'thick',
        storm: w.stormCellDistM < 2000 ? 'overhead' : w.stormCellDistM < 20_000 ? 'near' : 'none',
      },
      seasonPhase: w.seasonPhase,
    };
  } catch {
    return null;
  }
}

/**
 * Does the slow, cached parts ahead of time so the first photo does not pay for them: the
 * ring's tree of life (once a ring) and, when `near` is given, the feature cells round that
 * place. Tens of milliseconds; call it when photo mode opens. Safe to skip: `fieldNoteFacts`
 * builds what it needs.
 */
export function prepareFieldNoteFacts(ctx: RingContext, near?: RingPos | null): void {
  if (!validSpec(ctx)) return;
  lifeFor(ctx);
  const pos = safePos(ctx.spec, near);
  if (!pos) return;
  try {
    featuresNear(ctx, pos, FIELD_NOTE_FEATURE_RANGE_M);
  } catch {
    // Nothing to warm here.
  }
}

/**
 * True facts about what a photo shows, for a camera at `pose` with a vertical field of view of
 * `fovDeg` at game time `timeS`. The same inputs always give the same bundle. Never throws: a
 * bad pose, lens or time gives a bundle with less in it.
 */
export function fieldNoteFacts(
  ctx: RingContext,
  pose: FieldNotePose,
  fovDeg: number,
  timeS: number,
  options: FieldNoteOptions = {},
): FieldNoteFacts {
  if (!validSpec(ctx)) return emptyFacts();
  const { spec } = ctx;
  const opts = options && typeof options === 'object' ? options : {};
  const t = Number.isFinite(timeS) ? timeS : 0;
  const pos = safePos(spec, pose && typeof pose === 'object' ? pose.pos : null);
  if (!pos) return emptyFacts();
  const look = pose.look && typeof pose.look === 'object' ? pose.look : null;
  const aimed = !!look && Number.isFinite(look.yaw) && Number.isFinite(look.pitch);
  const yaw = aimed ? look.yaw : 0;
  const pitch = aimed ? clamp(look.pitch, -Math.PI / 2, Math.PI / 2) : 0;
  const frame = aimed ? frameFor(yaw, pitch, fovDeg, opts.aspect ?? DEFAULT_ASPECT) : null;

  let star: ReturnType<typeof starFacts>;
  try {
    star = starFacts(spec, pos, t, frame);
  } catch {
    star = { star: STAR_UNKNOWN, eclipse: 'none', level: 1 };
  }
  const facts = emptyFacts(star.star);
  const ground = groundFor(ctx, opts);
  let terrain: FieldNoteTerrain | null = null;
  try {
    terrain = terrainFacts(ctx, pos, ground, opts);
  } catch {
    terrain = null;
  }
  let subject: FieldNoteSubject | null = null;
  if (frame) {
    try {
      subject = subjectFacts(ctx, pos, frame.forward, ground, opts);
    } catch {
      subject = null;
    }
  }
  const where = provinceFacts(ctx, pos);
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  let sector: string | null = null;
  try {
    sector = sectorNameAt(spec, absS, pos.u);
    if (decodeSector(sector) === null) sector = null;
  } catch {
    sector = null;
  }
  const weather = opts.weather === false ? null : weatherFacts(ctx, pos, t, star.level);
  const nearWater = !!terrain?.water || terrain?.form === 'shore' || subject?.kind === 'water';

  return {
    ...facts,
    place: sector ? { sector: sector as GeneratedName } : null,
    province: where.province,
    terrain,
    subject,
    features: frame && opts.features !== false ? featureFacts(ctx, pos, frame, ground) : [],
    lineages:
      opts.lineages === false
        ? []
        : lineageFacts(ctx, pos, terrain, where.styleIndex, where.cellS, where.cellU, nearWater),
    weather: weather ? weather.weather : null,
    season: weather
      ? classifySeasonQuarter(Math.round(floorMod(weather.seasonPhase, 1) * 65_536))
      : null,
    eclipse: star.eclipse,
  };
}

function isPlain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Whether every string in `facts` is one the game made: a fixed word, a word from this ring's
 * content tables, a sector address, or a name that comes out the same when made again from the
 * seed beside it. Anything else (a player's note, a sign, a pasted prompt) gives `false`. Run
 * it on any bundle that has been stored or sent before it goes into a note or a model's brief.
 */
export function fieldNoteFactsAreGenerated(ctx: RingContext, facts: FieldNoteFacts): boolean {
  if (!isPlain(facts) || facts.v !== 1) return false;
  const content = new Set<string>();
  if (ctx && typeof ctx === 'object') {
    for (const entry of ctx.provinceStyles ?? []) {
      if (typeof entry?.data?.id === 'string') content.add(entry.data.id);
      if (typeof entry?.data?.name === 'string') content.add(entry.data.name);
    }
    for (const m of ctx.materialsById ?? []) if (typeof m?.key === 'string') content.add(m.key);
  }

  const nameOk = (parent: Record<string, unknown>, list: string, value: string): boolean => {
    const seed = parent.nameSeed;
    if (typeof seed !== 'number' || !Number.isFinite(seed)) return false;
    if (list === 'lineages') return featureName(LINEAGE_NAME_KIND, seed) === value;
    const kind = parent.kind;
    return (
      typeof kind === 'string' && FEATURE_KINDS.includes(kind) && featureName(kind, seed) === value
    );
  };

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string') {
      if (path === 'place.sector') return decodeSector(value) !== null;
      if (path === 'province.styleId' || path === 'province.name' || path === 'terrain.material') {
        return content.has(value);
      }
      return VOCABULARY.has(value) || value === 'none';
    }
    if (depth > 4) return false;
    if (Array.isArray(value)) {
      if (path !== 'features' && path !== 'lineages') return false;
      if (value.length > Math.max(FIELD_NOTE_MAX_FEATURES, FIELD_NOTE_MAX_LINEAGES)) return false;
      for (const item of value) {
        if (!isPlain(item)) return false;
        for (const [k, v] of Object.entries(item)) {
          if (k === 'name') {
            if (typeof v !== 'string' || !nameOk(item, path, v)) return false;
          } else if (!walk(v, `${path}[].${k}`, depth + 1)) return false;
        }
      }
      return true;
    }
    if (!isPlain(value)) return false;
    for (const [k, v] of Object.entries(value)) {
      if (!walk(v, path ? `${path}.${k}` : k, depth + 1)) return false;
    }
    return true;
  };
  return walk(facts, '', 0);
}
