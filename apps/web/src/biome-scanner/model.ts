// Pure deterministic terrain, climate, biome, and native species sampler for `?flags=biome-scanner` (#2330).
// Consumes `@arcward/worldgen`, `@arcward/core`, and `@arcward/detmath` with zero DOM dependencies
// and zero banned `Math.*` / `Date` / `**` / IP terms.
import { floorMod, normalisePos, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import {
  type ClimateSample,
  climateInto,
  createClimateSample,
  type FaunaCatalog,
  type FaunaSpecies,
  generateFaunaCatalog,
  generateTreeOfLife,
  heightAt,
  materialAt,
  type ProvinceAssemblage,
  provinceAssemblage,
  provinceBlendAt,
  type RingContext,
  ringContext,
  type Species,
  type TreeOfLife,
} from '@arcward/worldgen';

export interface BiomeSpeciesSummary {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly score: number;
}

export interface BiomeScannerSnapshot {
  readonly valid: boolean;
  readonly ringName: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly elevationM: number;
  readonly slopeRatio: number;
  readonly slopePct: number;
  readonly materialKey: string;
  readonly materialName: string;
  readonly terrainClass: string;
  readonly biomeName: string;
  readonly provinceId: string;
  readonly provinceName: string;
  readonly tempC: number;
  readonly wetness: number;
  readonly wetnessPct: number;
  readonly rainMm: number;
  readonly barrenReason: string | null;
  readonly nativeFlora: readonly BiomeSpeciesSummary[];
  readonly nativeFauna: readonly BiomeSpeciesSummary[];
}

export interface BiomeScannerSession {
  readonly spec: RingSpec;
  readonly ctx: RingContext | null;
  readonly tree: TreeOfLife | null;
  readonly fauna: FaunaCatalog | null;
  readonly climateScratch: ClimateSample;
  readonly speciesById: ReadonlyMap<string, Species>;
  readonly assemblageCache: Map<string, ProvinceAssemblage>;
}

const SYLLABLES = [
  'al',
  'ar',
  'cor',
  'dra',
  'el',
  'fen',
  'gal',
  'hal',
  'ir',
  'kal',
  'lor',
  'mer',
  'nal',
  'or',
  'pel',
  'ril',
  'sel',
  'tal',
  'ul',
  'var',
  'wel',
  'zar',
] as const;

function zeroFix(v: number): number {
  return v === 0 ? 0 : v;
}

function mixU32(seed: number): number {
  let x = (seed >>> 0) ^ 0x9e37_79b9;
  x = Math.imul(x ^ (x >>> 16), 0x85eb_ca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2_ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function titleWord(seed: number): string {
  const h = mixU32(seed);
  const a = SYLLABLES[h % SYLLABLES.length] ?? 'al';
  const b = SYLLABLES[(h >>> 5) % SYLLABLES.length] ?? 'or';
  const c = (h & 0x300) !== 0 ? (SYLLABLES[(h >>> 10) % SYLLABLES.length] ?? '') : '';
  const raw = `${a}${b}${c}`;
  return `${raw.charAt(0).toUpperCase()}${raw.slice(1)}`;
}

function wrapRingPosSafe(spec: RingSpec, pos: Partial<RingPos> | null | undefined): RingPos {
  const circumferenceM = spec.circumferenceM;
  const halfWidthM = spec.widthM * 0.5;
  const rawTs0 = Number.isFinite(pos?.ts0) ? (pos?.ts0 as number) : 0;
  const rawS = Number.isFinite(pos?.s) ? (pos?.s as number) : 0;
  const rawU = Number.isFinite(pos?.u) ? (pos?.u as number) : 0;
  const rawH = Number.isFinite(pos?.h) ? (pos?.h as number) : 0;

  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { ts0: 0, s: 0, u: 0, h: zeroFix(rawH) };
  }

  const tiles = circumferenceM / TILE_BASE_M;
  const wrappedTs0 = Number.isFinite(tiles) && tiles > 0 ? zeroFix(floorMod(rawTs0, tiles)) : 0;
  const clampedU =
    Number.isFinite(halfWidthM) && halfWidthM > 0
      ? zeroFix(clamp(rawU, -halfWidthM, halfWidthM))
      : 0;
  const norm = normalisePos({ ts0: wrappedTs0, s: rawS, u: clampedU, h: rawH }, circumferenceM);
  return {
    ts0: zeroFix(norm.ts0),
    s: zeroFix(norm.s),
    u: zeroFix(norm.u),
    h: zeroFix(norm.h),
  };
}

function deriveProvinceSeed(ringSeed: bigint, cellS: number, cellU: number): bigint {
  const sBits = BigInt.asUintN(32, BigInt(Math.trunc(cellS)));
  const uBits = BigInt.asUintN(32, BigInt(Math.trunc(cellU) + 1024));
  return BigInt.asUintN(64, ringSeed ^ (sBits * 0x9e37_79b9n) ^ (uBits * 0xbf58_476dn));
}

function classifyTerrainClass(
  elevationM: number,
  slopeRatio: number,
  materialKey: string,
  waterLevelM: number,
): string {
  if (materialKey === 'foundation') return 'Foundation Deck';
  if (elevationM <= waterLevelM || materialKey === 'water') {
    return elevationM < -80 ? 'Deep Pelagic' : 'Coastal Shallows';
  }
  if (materialKey === 'snow' || elevationM >= 1400) {
    return slopeRatio >= 0.65 ? 'Alpine Crags' : 'Glacial Highlands';
  }
  if (slopeRatio >= 0.75) return 'Steep Cliffs';
  if (slopeRatio >= 0.35) return 'Upland Ridges';
  if (elevationM < 25 && materialKey === 'sand') return 'Tidal Littoral';
  return 'Rolling Lowlands';
}

function classifyBiomeName(
  spec: RingSpec,
  elevationM: number,
  materialKey: string,
  tempC: number,
  wetness: number,
  waterLevelM: number,
): string {
  const atmoDensity = spec.atmosphere?.density;
  if (typeof atmoDensity === 'number' && Number.isFinite(atmoDensity) && atmoDensity <= 0.02) {
    return 'Vacuum Basin';
  }
  if (materialKey === 'foundation') {
    return 'Engineered Hull Bay';
  }
  if (spec.condition === 'wrecked') {
    return 'Wrecked Ruins';
  }
  if (elevationM <= waterLevelM || materialKey === 'water') {
    return tempC < 2 ? 'Polar Sea' : 'Ring Sea';
  }
  if (tempC < -5) return 'Nival Tundra';
  if (tempC < 4 && wetness >= 0.35) return 'Boreal Highlands';
  if (wetness < 0.22) return tempC >= 22 ? 'Arid Erg' : 'Cold Steppe';
  if (wetness >= 0.62) return tempC >= 18 ? 'Lush Rainforest' : 'Temperate Mire';
  if (wetness >= 0.42) return 'Temperate Forest';
  return 'Savanna Grassland';
}

function formatFloraSummary(sp: Species, abundance: number): BiomeSpeciesSummary {
  const genus = titleWord(sp.nameSeed);
  const roleDesc = sp.plant?.kind === 'tree' ? 'canopy tree' : sp.role;
  const pct = Math.max(1, Math.round(clamp(abundance, 0, 1) * 100));
  return {
    id: sp.id,
    name: `${genus} ${sp.plant?.kind === 'tree' ? 'Canopy' : 'Flora'}`,
    detail: `${roleDesc} · ${pct}% share`,
    score: abundance,
  };
}

function formatFaunaSummary(f: FaunaSpecies, score: number): BiomeSpeciesSummary {
  const genus = titleWord(f.nameSeed);
  const planLabel =
    f.bodyPlan === 'glider'
      ? 'Glider'
      : f.bodyPlan === 'shoaler'
        ? 'Shoaler'
        : f.bodyPlan === 'burrower'
          ? 'Burrower'
          : f.bodyPlan === 'construct'
            ? 'Construct'
            : 'Grazer';
  return {
    id: f.speciesKey,
    name: `${genus} ${planLabel}`,
    detail: `${f.surface} · ${f.activityCycle}`,
    score,
  };
}

function selectLocalFlora(
  session: BiomeScannerSession,
  styleIndex: number,
  cellS: number,
  cellU: number,
  barrenReason: string | null,
): BiomeSpeciesSummary[] {
  if (barrenReason || !session.ctx || !session.tree) return [];
  const style = session.ctx.provinceStyles[styleIndex]?.data ?? session.ctx.provinceStyles[0]?.data;
  if (!style) return [];
  const key = `${style.id}:${cellS}:${cellU}`;
  let assemblage = session.assemblageCache.get(key);
  if (!assemblage) {
    const provSeed = deriveProvinceSeed(session.ctx.spec.seed, cellS, cellU);
    assemblage = provinceAssemblage(session.tree, style, provSeed);
    // Bound cache size across long traversals without dropping hot sectors.
    if (session.assemblageCache.size >= 64) {
      const oldest = session.assemblageCache.keys().next().value;
      if (oldest !== undefined) session.assemblageCache.delete(oldest);
    }
    session.assemblageCache.set(key, assemblage);
  }
  const top: BiomeSpeciesSummary[] = [];
  for (let i = 0; i < assemblage.members.length && top.length < 3; i++) {
    const member = assemblage.members[i];
    if (!member) continue;
    const sp = session.speciesById.get(member.speciesId);
    if (sp) {
      top.push(formatFloraSummary(sp, member.abundance));
    } else {
      const pct = Math.max(1, Math.round(clamp(member.abundance, 0, 1) * 100));
      top.push({
        id: member.speciesId,
        name: member.speciesId,
        detail: `${member.role} · ${pct}% share`,
        score: member.abundance,
      });
    }
  }
  return top;
}

function selectLocalFauna(
  session: BiomeScannerSession,
  isWater: boolean,
  tempC: number,
  wetness: number,
  barrenReason: string | null,
): BiomeSpeciesSummary[] {
  if (!session.fauna || session.fauna.species.length === 0) return [];
  if (barrenReason && barrenReason !== 'Engineered foundation bay (barren of native biosphere)') {
    return [];
  }
  const normTemp = clamp((tempC + 20) / 60, 0, 1);
  const normWet = clamp(wetness, 0, 1);
  const scored: { sp: FaunaSpecies; fit: number }[] = [];
  for (const sp of session.fauna.species) {
    if (barrenReason && sp.bodyPlan !== 'construct') continue;
    if (isWater) {
      if (sp.bodyPlan !== 'shoaler' && sp.bodyPlan !== 'glider' && sp.bodyPlan !== 'construct') {
        continue;
      }
    } else if (sp.bodyPlan === 'shoaler') {
      continue;
    }
    const dTemp = Math.abs(sp.preferredTemp - normTemp);
    const dWet = Math.abs(sp.preferredMoisture - normWet);
    const fit = Math.max(0, 1 - dTemp * 0.6 - dWet * 0.4);
    scored.push({ sp, fit });
  }
  scored.sort((a, b) => b.fit - a.fit || a.sp.id - b.sp.id);
  const out: BiomeSpeciesSummary[] = [];
  for (let i = 0; i < scored.length && i < 3; i++) {
    const item = scored[i];
    if (item) out.push(formatFaunaSummary(item.sp, item.fit));
  }
  return out;
}

/**
 * Builds a reusable per-ring worldgen sampling session caching `RingContext`, `TreeOfLife`,
 * `FaunaCatalog`, and bounded province assemblages so HUD updates stay fast (`< 0.1 ms`).
 */
export function createBiomeScannerSession(
  spec: RingSpec | null | undefined,
): BiomeScannerSession | null {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return null;
  }
  let ctx: RingContext | null = null;
  let tree: TreeOfLife | null = null;
  let fauna: FaunaCatalog | null = null;
  try {
    ctx = ringContext(spec);
  } catch {
    ctx = null;
  }
  try {
    tree = generateTreeOfLife(spec);
  } catch {
    tree = null;
  }
  try {
    fauna = generateFaunaCatalog(spec);
  } catch {
    fauna = null;
  }
  const speciesById = new Map<string, Species>();
  if (tree) {
    for (const sp of tree.species) {
      speciesById.set(sp.id, sp);
    }
  }
  return {
    spec,
    ctx,
    tree,
    fauna,
    climateScratch: createClimateSample(),
    speciesById,
    assemblageCache: new Map(),
  };
}

/**
 * Evaluates live deterministic terrain, slope, material, climate, biome, and local native
 * species at `(ts0, s, u)` cleanly without throwing on extreme `ts0 = 1e308`, `NaN`, or `-0`.
 */
export function sampleBiomeScanner(
  session: BiomeScannerSession | null | undefined,
  pos: Partial<RingPos> | null | undefined,
): BiomeScannerSnapshot {
  if (!session?.ctx) {
    return {
      valid: false,
      ringName: session?.spec?.name ?? 'Unknown Ring',
      ts0: 0,
      s: 0,
      u: 0,
      elevationM: 0,
      slopeRatio: 0,
      slopePct: 0,
      materialKey: 'rock',
      materialName: 'Rock',
      terrainClass: 'Unavailable',
      biomeName: 'No Active Ring',
      provinceId: 'unknown',
      provinceName: 'Unknown',
      tempC: 0,
      wetness: 0,
      wetnessPct: 0,
      rainMm: 0,
      barrenReason: 'Ring worldgen unavailable',
      nativeFlora: [],
      nativeFauna: [],
    };
  }

  const ctx = session.ctx;
  const spec = session.spec;
  const wrapped = wrapRingPosSafe(spec, pos);
  const { ts0, s, u } = wrapped;

  const elevationM = zeroFix(heightAt(ctx, ts0, s, u));
  const hPosS = heightAt(ctx, ts0, s + 1, u);
  const hNegS = heightAt(ctx, ts0, s - 1, u);
  const hPosU = heightAt(ctx, ts0, s, u + 1);
  const hNegU = heightAt(ctx, ts0, s, u - 1);
  const dhds = Number.isFinite(hPosS) && Number.isFinite(hNegS) ? (hPosS - hNegS) * 0.5 : 0;
  const dhdu = Number.isFinite(hPosU) && Number.isFinite(hNegU) ? (hPosU - hNegU) * 0.5 : 0;
  const slopeRatio = zeroFix(clamp(dhypot(dhds, dhdu), 0, 20));
  const slopePct = Math.round(slopeRatio * 100);

  const matId = materialAt(ctx, ts0, s, u);
  const matData = ctx.materialsById[matId];
  const materialKey = matData?.key ?? 'rock';
  const materialName = matData?.name ?? 'Rock';

  const blend = provinceBlendAt(ctx, ts0, s, u);
  const styleEntry = ctx.provinceStyles[blend.dominantIndex] ?? ctx.provinceStyles[0];
  const provinceId = styleEntry?.data.id ?? 'unknown';
  const provinceName = styleEntry?.data.name ?? 'Unknown';

  const sNorm = clamp((ts0 + s / TILE_BASE_M) * ctx.invTilesAround0, 0, 0.999_999_999);
  const uNorm = clamp(u * ctx.invHalfWidthM, -1, 1);
  const climate = climateInto(ctx, sNorm, uNorm, session.climateScratch, elevationM);
  const tempC = zeroFix(Math.round(climate.tempC * 10) / 10);
  const wetness = zeroFix(clamp(climate.wetness, 0, 1));
  const wetnessPct = Math.round(wetness * 100);
  const rainMm = Math.round(clamp(climate.rainMm, 0, 100_000));

  const terrainClass = classifyTerrainClass(elevationM, slopeRatio, materialKey, ctx.waterLevelM);
  const biomeName = classifyBiomeName(
    spec,
    elevationM,
    materialKey,
    tempC,
    wetness,
    ctx.waterLevelM,
  );

  const atmoDensity = spec.atmosphere?.density;
  let barrenReason: string | null = null;
  if (typeof atmoDensity === 'number' && Number.isFinite(atmoDensity) && atmoDensity <= 0.02) {
    barrenReason = 'Vacuum atmosphere (no surface biosphere)';
  } else if (materialKey === 'foundation') {
    barrenReason = 'Engineered foundation bay (barren of native biosphere)';
  }

  const isWater = elevationM <= ctx.waterLevelM || materialKey === 'water';
  const nativeFlora = selectLocalFlora(
    session,
    blend.dominantIndex,
    blend.cellS,
    blend.cellU,
    barrenReason,
  );
  const nativeFauna = selectLocalFauna(session, isWater, tempC, wetness, barrenReason);

  return {
    valid: true,
    ringName: spec.name,
    ts0,
    s,
    u,
    elevationM: zeroFix(Math.round(elevationM * 10) / 10),
    slopeRatio,
    slopePct,
    materialKey,
    materialName,
    terrainClass,
    biomeName,
    provinceId,
    provinceName,
    tempC,
    wetness,
    wetnessPct,
    rainMm,
    barrenReason,
    nativeFlora,
    nativeFauna,
  };
}
