// Deterministic ancient Builders' Echo-Stone seeder (`web-seed-ancient-echo-stones`, Refs #5375).
// Anchors 2-4 read-only ambient monoliths near local `modelSitesFor` settlement clusters (with
// deterministic dry clearing fallback) so fresh rings greet players with resonant discoveries
// without consuming the 24-stone user placement cap or emitting network writes.
import {
  deltaPosS,
  floorMod,
  type ModelSite,
  type RingPos,
  TILE_BASE_M,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import {
  CAIRN_DIRECTIONS,
  CAIRN_GLYPHS,
  type CairnDistance,
  type CairnPhrase,
  type CairnSubject,
  ECHO_CADENCES,
  ECHO_TIMBRES,
  type EchoStoneRecord,
} from '@arcward/sim';
import {
  createWater,
  heightAt,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  type RingContext,
  worldgenSeedSalt,
} from '@arcward/worldgen';
import {
  isEchoStoneRingSilent,
  isWebEchoStonePosOnOptionBWindow,
  wrapWebEchoStoneAbsS,
} from './ring-guards.ts';

export const ECHO_STONE_AUTHOR_ANCIENT = 'ancient:builders';
export const DEFAULT_ANCIENT_ECHO_STONE_COUNT = 4;
export const MAX_ANCIENT_ECHO_STONE_COUNT = 4;
export const ANCIENT_ECHO_SCAN_RADIUS_TILES = 2;

const MIN_ANCIENT_STONE_SPACING_M = 36;
const FOOTPRINT_CHECK_M = 4;
const MAX_SLOPE_TAN_SQ = 0.4663076581549986 * 0.4663076581549986;
const MIN_DRY_CLEARANCE_M = 0.25;
const ANCIENT_SIM_CREATED_BASE_S = -220_000;

const ANCIENT_DISTANCES: readonly CairnDistance[] = ['near', '40m', '200m', '1km'];
const STATION_SUBJECTS: readonly CairnSubject[] = ['overlook', 'passage', 'hatch', 'camp'];
const RUIN_SUBJECTS: readonly CairnSubject[] = ['ruin', 'overlook', 'passage', 'shelter'];
const PROP_SUBJECTS: readonly CairnSubject[] = ['ruin', 'camp', 'overlook', 'shelter'];
const CLEARING_SUBJECTS: readonly CairnSubject[] = ['overlook', 'passage', 'ruin', 'camp'];

const SITE_OFFSETS: readonly [number, number][] = [
  [16, 8],
  [-16, -8],
  [8, -16],
  [-8, 16],
  [0, 0],
];

/** True when `stone` is a deterministic read-only ancient Builder monolith. */
export function isAncientEchoStone(
  stone: { readonly author?: string } | null | undefined,
): boolean {
  return stone?.author === ECHO_STONE_AUTHOR_ANCIENT;
}

function mix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85eb_ca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2_ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function hashSeedString(seed: string | number | bigint, gen: string): number {
  const input = `${String(seed)}|${gen}|ancient-echo-stones`;
  let h = 0x811c_9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return mix32(h);
}

function hash2(seed: number, a: number, b: number): number {
  let h = seed >>> 0;
  h = mix32(h ^ Math.imul(a | 0, 0x9e37_79b1));
  h = mix32(h ^ Math.imul(b | 0, 0x85eb_ca77));
  return h;
}

function hash3(seed: number, a: number, b: number, c: number): number {
  let h = hash2(seed, a, b);
  h = mix32(h ^ Math.imul(c | 0, 0xc2b2_ae3d));
  return h;
}

function toUnit(h: number): number {
  return (h >>> 0) / 4_294_967_296;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function normalizePos(absS: number, u: number, h: number, circumferenceM: number): RingPos {
  const wrappedAbsS = floorMod(absS, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
  const s = wrappedAbsS - ts0 * TILE_BASE_M;
  return { ts0, s, u, h };
}

function pickDrySpot(
  ctx: RingContext,
  water: ReturnType<typeof createWater>,
  absS: number,
  u: number,
): RingPos | null {
  const circumferenceM = ctx.spec.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  if (!Number.isFinite(absS) || !Number.isFinite(u)) return null;
  const maxU = Math.max(0, ctx.halfWidthM - 12);
  if (Math.abs(u) > maxU) return null;

  const base = normalizePos(absS, u, 0, circumferenceM);
  if (
    isWebEchoStonePosOnOptionBWindow(ctx.spec, base) ||
    isWebEchoStonePosOnOptionBWindow(ctx.spec, { ts0: base.ts0, s: base.s - FOOTPRINT_CHECK_M }) ||
    isWebEchoStonePosOnOptionBWindow(ctx.spec, { ts0: base.ts0, s: base.s + FOOTPRINT_CHECK_M })
  ) {
    return null;
  }

  const sea = ctx.waterLevelM;
  const w0 = water.waterAt(base.ts0, base.s, u);
  const h0 = heightAt(ctx, base.ts0, base.s, u);
  if (w0.kind !== 'none' || !Number.isFinite(h0) || !(h0 > sea + MIN_DRY_CLEARANCE_M)) {
    return null;
  }
  if (water.waterAt(base.ts0, base.s + FOOTPRINT_CHECK_M, u).kind !== 'none') return null;
  const hsp = heightAt(ctx, base.ts0, base.s + FOOTPRINT_CHECK_M, u);
  if (!Number.isFinite(hsp) || !(hsp > sea)) return null;
  if (water.waterAt(base.ts0, base.s - FOOTPRINT_CHECK_M, u).kind !== 'none') return null;
  const hsm = heightAt(ctx, base.ts0, base.s - FOOTPRINT_CHECK_M, u);
  if (!Number.isFinite(hsm) || !(hsm > sea)) return null;
  if (water.waterAt(base.ts0, base.s, u + FOOTPRINT_CHECK_M).kind !== 'none') return null;
  const hup = heightAt(ctx, base.ts0, base.s, u + FOOTPRINT_CHECK_M);
  if (!Number.isFinite(hup) || !(hup > sea)) return null;
  if (water.waterAt(base.ts0, base.s, u - FOOTPRINT_CHECK_M).kind !== 'none') return null;
  const hum = heightAt(ctx, base.ts0, base.s, u - FOOTPRINT_CHECK_M);
  if (!Number.isFinite(hum) || !(hum > sea)) return null;

  const inv = 1 / (2 * FOOTPRINT_CHECK_M);
  const gs = (hsp - hsm) * inv;
  const gu = (hup - hum) * inv;
  if (!(gs * gs + gu * gu <= MAX_SLOPE_TAN_SQ)) return null;

  return { ts0: base.ts0, s: base.s, u, h: h0 };
}

function distBetween(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Math.hypot(ds, du);
}

function buildAncientPhrase(kind: ModelSite['modelKind'] | 'clearing', hVal: number): CairnPhrase {
  const subjects =
    kind === 'station'
      ? STATION_SUBJECTS
      : kind === 'ruin'
        ? RUIN_SUBJECTS
        : kind === 'prop'
          ? PROP_SUBJECTS
          : CLEARING_SUBJECTS;
  const direction = CAIRN_DIRECTIONS[(hVal >>> 0) % CAIRN_DIRECTIONS.length] ?? 'here';
  const subject = subjects[(hVal >>> 4) % subjects.length] ?? 'ruin';
  const distance = ANCIENT_DISTANCES[(hVal >>> 8) % ANCIENT_DISTANCES.length] ?? 'near';
  const glyph = CAIRN_GLYPHS[(hVal >>> 12) % CAIRN_GLYPHS.length] ?? 'arch';
  return { direction, subject, distance, glyph };
}

function buildAncientRecord(
  id: string,
  pos: RingPos,
  kind: ModelSite['modelKind'] | 'clearing',
  hVal: number,
  hVal2: number,
): EchoStoneRecord {
  const timbre = ECHO_TIMBRES[(hVal >>> 0) % ECHO_TIMBRES.length] ?? 'crystal';
  const cadence = ECHO_CADENCES[(hVal >>> 3) % ECHO_CADENCES.length] ?? 'wonder';
  return {
    id,
    pos,
    timbre,
    cadence,
    phrase: buildAncientPhrase(kind, hVal2),
    author: ECHO_STONE_AUTHOR_ANCIENT,
    createdSimS: ANCIENT_SIM_CREATED_BASE_S - ((hVal2 >>> 0) % 80_000),
    seq: 1 + ((hVal >>> 0) % 100_000),
  };
}

/**
 * Deterministically seeds 2-4 ambient ancient Builders' Echo-Stones near local `modelSitesFor`
 * settlement clusters (with deterministic dry clearing fallback when no clusters exist nearby).
 * Returns `[]` on airless vacuum or `'wrecked'` rings, never places on Option B glass strips
 * or submerged ground, and never mutates `RingEchoStoneLog` or emits network traffic.
 */
export function seedAncientEchoStones(
  ctx: RingContext,
  pos: RingPos,
  maxCount = DEFAULT_ANCIENT_ECHO_STONE_COUNT,
): EchoStoneRecord[] {
  if (!ctx?.spec || !isFinitePos(pos)) return [];
  if (isEchoStoneRingSilent(ctx.spec)) return [];
  const circumferenceM = ctx.spec.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return [];
  if (!Number.isFinite(maxCount) || maxCount <= 0) return [];

  const cap = Math.min(MAX_ANCIENT_ECHO_STONE_COUNT, Math.max(1, Math.floor(maxCount)));
  const edgeM = tileEdgeM(MODEL_SITE_TILE_LEVEL);
  const around = tilesAround(MODEL_SITE_TILE_LEVEL, circumferenceM);
  if (!Number.isFinite(edgeM) || edgeM <= 0 || !Number.isFinite(around) || around <= 0) {
    return [];
  }

  const absS = wrapWebEchoStoneAbsS(pos, circumferenceM);
  const centerTs = floorMod(Math.floor(absS / edgeM), around);
  const centerTu = Math.floor(pos.u / edgeM);
  // Seed from the generator lineage, not the raw label, so release `1` keeps the stones `1-dev`
  // placed (decision 2026-12-13-launch-keeps-todays-worlds, #6022).
  const baseSeed = hashSeedString(ctx.spec.seed, worldgenSeedSalt(ctx.spec.gen));
  const water = createWater(ctx);

  const localTiles: Array<{ ts: number; tu: number; d2: number }> = [];
  for (let ds = -ANCIENT_ECHO_SCAN_RADIUS_TILES; ds <= ANCIENT_ECHO_SCAN_RADIUS_TILES; ds++) {
    for (let du = -ANCIENT_ECHO_SCAN_RADIUS_TILES; du <= ANCIENT_ECHO_SCAN_RADIUS_TILES; du++) {
      const tu = centerTu + du;
      const tileMidU = (tu + 0.5) * edgeM;
      if (Math.abs(tileMidU) > ctx.halfWidthM + edgeM * 0.5) continue;
      const ts = floorMod(centerTs + ds, around);
      localTiles.push({ ts, tu, d2: ds * ds + du * du });
    }
  }
  localTiles.sort((a, b) => a.d2 - b.d2 || a.ts - b.ts || a.tu - b.tu);

  const siteCandidates: Array<{ site: ModelSite; dist: number; rank: number }> = [];
  for (const tile of localTiles) {
    const res = modelSitesFor(ctx, { level: MODEL_SITE_TILE_LEVEL, ts: tile.ts, tu: tile.tu });
    for (const site of res.sites) {
      if (!isFinitePos(site.pos)) continue;
      const rank = site.modelKind === 'station' ? 0 : site.modelKind === 'ruin' ? 1 : 2;
      siteCandidates.push({ site, dist: distBetween(pos, site.pos, circumferenceM), rank });
    }
  }
  siteCandidates.sort((a, b) => a.rank - b.rank || a.dist - b.dist || a.site.seed - b.site.seed);

  const results: Array<{ stone: EchoStoneRecord; dist: number }> = [];
  const seenIds = new Set<string>();

  const isTooClose = (candidatePos: RingPos): boolean =>
    results.some(
      (r) => distBetween(r.stone.pos, candidatePos, circumferenceM) < MIN_ANCIENT_STONE_SPACING_M,
    );

  for (const cand of siteCandidates) {
    if (results.length >= cap) break;
    const siteSeed = cand.site.seed >>> 0;
    const id = `ancient:site:${siteSeed.toString(16).padStart(8, '0')}`;
    if (seenIds.has(id)) continue;

    const h1 = hash2(baseSeed ^ 0x416e_6331, siteSeed, cand.rank);
    const h2 = hash2(baseSeed ^ 0x416e_6332, siteSeed, cand.rank);
    const rot = (h1 >>> 0) % 4;
    const siteAbsS = wrapWebEchoStoneAbsS(cand.site.pos, circumferenceM);

    let chosenPos: RingPos | null = null;
    for (let i = 0; i < SITE_OFFSETS.length; i++) {
      const idx = i < 4 ? (rot + i) % 4 : 4;
      const off = SITE_OFFSETS[idx] ?? [0, 0];
      const spot = pickDrySpot(ctx, water, siteAbsS + off[0], cand.site.pos.u + off[1]);
      if (spot && !isTooClose(spot)) {
        chosenPos = spot;
        break;
      }
    }
    if (!chosenPos) continue;
    seenIds.add(id);
    results.push({
      stone: buildAncientRecord(id, chosenPos, cand.site.modelKind, h1, h2),
      dist: distBetween(pos, chosenPos, circumferenceM),
    });
  }

  // Deterministic dry clearing fallback when local settlement clusters yield fewer than `cap` monoliths.
  if (results.length < cap) {
    const marginM = 28;
    const spanM = Math.max(16, edgeM - 2 * marginM);
    const tryTileClearing = (ts: number, tu: number): void => {
      const id = `ancient:clearing:${ts}:${tu}`;
      if (seenIds.has(id)) return;
      for (let attempt = 0; attempt < 6; attempt++) {
        const hS = hash3(baseSeed ^ 0x4d6f_6e31, ts, tu, attempt);
        const hU = hash3(baseSeed ^ 0x4d6f_6e32, ts, tu, attempt);
        const candAbsS = ts * edgeM + marginM + toUnit(hS) * spanM;
        const candU = tu * edgeM + marginM + toUnit(hU) * spanM;
        const spot = pickDrySpot(ctx, water, candAbsS, candU);
        if (spot && !isTooClose(spot)) {
          seenIds.add(id);
          const h1 = hash3(baseSeed ^ 0x4d6f_6e33, ts, tu, 0);
          const h2 = hash3(baseSeed ^ 0x4d6f_6e34, ts, tu, 1);
          results.push({
            stone: buildAncientRecord(id, spot, 'clearing', h1, h2),
            dist: distBetween(pos, spot, circumferenceM),
          });
          break;
        }
      }
    };

    for (const tile of localTiles) {
      if (results.length >= cap) break;
      tryTileClearing(tile.ts, tile.tu);
    }

    // If the local 5x5 window sits entirely inside an Option B glass skylight bay or wide sea,
    // probe outward around the ring until up to 2 dry non-glass monoliths are found.
    if (results.length === 0) {
      const halfRingTiles = Math.floor(around / 2);
      const stride = Math.max(1, Math.floor(around / 64));
      const targetOutward = Math.min(2, cap);
      for (let dist = ANCIENT_ECHO_SCAN_RADIUS_TILES + 1; dist <= halfRingTiles; dist += stride) {
        if (results.length >= targetOutward) break;
        for (const sign of [-1, 1] as const) {
          if (results.length >= targetOutward) break;
          const ts = floorMod(centerTs + sign * dist, around);
          for (const du of [0, -1, 1]) {
            if (results.length >= targetOutward) break;
            const tu = centerTu + du;
            if (Math.abs((tu + 0.5) * edgeM) > ctx.halfWidthM + edgeM * 0.5) continue;
            tryTileClearing(ts, tu);
          }
        }
      }
    }
  }

  results.sort(
    (a, b) => a.dist - b.dist || (a.stone.id < b.stone.id ? -1 : a.stone.id > b.stone.id ? 1 : 0),
  );
  return results.slice(0, cap).map((r) => r.stone);
}
