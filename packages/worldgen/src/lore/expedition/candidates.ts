// Candidate places for an expedition (#5985): real generated sites around a region's centre,
// filtered to dry, gentle, reachable land. Bounded: a fixed search radius, a fixed number of
// level-6 model tiles, and capped counts of built sites and of each terrain kind.
import {
  floorMod,
  fromAbsS,
  type RingPos,
  TILE_BASE_M,
  tileEdgeM,
  tilesAround,
  type Water,
} from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { featuresNear } from '../../features/walking.ts';
import { heroLandmarksNear } from '../../landmarks/index.ts';
import { modelSitesFor } from '../../models/sites.ts';
import { heightAt } from '../../terrain/layers.ts';
import { createWater } from '../../water/water-at.ts';
import { isLoreRingPosInOneillOptionBWindow } from '../option-b.ts';
import { EXPEDITION_REGION_M, EXPEDITION_SEARCH_RADIUS_M } from './types.ts';

/** Region tiles are level-6 tiles (64 m << 6 = 4,096 m). */
const REGION_LEVEL = 6;
/** Most built sites kept, nearest the region centre first. */
const MAX_BUILT = 16;
/** Most terrain features kept of each kind, so every story's Consequence has a choice. */
const MAX_PER_TERRAIN_KIND = 4;
/** Steepest standing slope (rise over run) a walker is asked to reach. */
const MAX_STAND_SLOPE = 0.9;
/** Water deeper than this (metres) in a sea or lake breaks a walking leg. */
const MAX_WADE_DEPTH_M = 1.2;
/** Spacing (metres) of the samples along a leg between two sites. */
const LEG_STEP_M = 150;
const MAX_LEG_SAMPLES = 32;

export interface ExpeditionRegion {
  readonly key: string;
  readonly centre: RingPos;
  readonly centreAbsS: number;
}

export interface ExpeditionCandidate {
  readonly siteId: string;
  readonly kind: string;
  /** Built (ruin, station, landmark) or a terrain feature. */
  readonly built: boolean;
  /** Can carry a carved record: every Builder structure (ruins, stations, landmarks). */
  readonly carved: boolean;
  readonly label: string;
  readonly pos: RingPos;
  readonly absS: number;
  readonly centreDistM: number;
}

const LABELS: Readonly<Record<string, string>> = {
  ruin: 'Builder ruin',
  station: 'Builder waystation',
  monolith: 'carved monolith',
  portal: 'portal arch',
  spire: 'trailhead spire',
  peak: 'peak',
  ridge: 'ridge',
  canyon: 'canyon',
  basin: 'hollow basin',
  vista: 'lookout',
  shore: 'shoreline',
  waterfall: 'waterfall',
};

const waterByCtx = new WeakMap<RingContext, Water>();

function waterFor(ctx: RingContext): Water {
  let w = waterByCtx.get(ctx);
  if (!w) {
    w = createWater(ctx);
    waterByCtx.set(ctx, w);
  }
  return w;
}

export function wrapAbsS(pos: RingPos, C: number): number {
  const raw = pos.ts0 * TILE_BASE_M + pos.s;
  return Number.isFinite(raw) ? floorMod(raw, C) : Number.NaN;
}

/** Shortest signed distance along the ring from `a` to `b` (metres). */
export function deltaAbsS(a: number, b: number, C: number): number {
  let d = floorMod(b - a, C);
  if (d > C * 0.5) d -= C;
  return d;
}

export function groundDistM(
  aAbsS: number,
  aU: number,
  bAbsS: number,
  bU: number,
  C: number,
): number {
  const ds = deltaAbsS(aAbsS, bAbsS, C);
  const du = bU - aU;
  return dsqrt(ds * ds + du * du);
}

/** The region (one level-6 tile) holding `pos`, or `null` for an unusable ring or position. */
export function expeditionRegionAt(ctx: RingContext, pos: RingPos): ExpeditionRegion | null {
  const C = ctx?.spec?.circumferenceM;
  const halfW = ctx?.halfWidthM;
  if (!(Number.isFinite(C) && C > 0 && Number.isFinite(halfW) && halfW > 0)) return null;
  if (!pos || !Number.isFinite(pos.u)) return null;
  const absS = wrapAbsS(pos, C);
  if (!Number.isFinite(absS)) return null;
  const nAround = Math.max(1, tilesAround(REGION_LEVEL, C));
  const ts = floorMod(Math.floor(absS / EXPEDITION_REGION_M), nAround);
  const tu = Math.floor(clamp(pos.u, -halfW, halfW) / EXPEDITION_REGION_M);
  const centreAbsS = floorMod((ts + 0.5) * EXPEDITION_REGION_M, C);
  const centreU = clamp((tu + 0.5) * EXPEDITION_REGION_M, -halfW * 0.85, halfW * 0.85);
  const centre = fromAbsS(centreAbsS, C, centreU, 0);
  const h = heightAt(ctx, centre.ts0, centre.s, centre.u);
  return {
    key: `${ts}:${tu}`,
    centre: { ...centre, h: Number.isFinite(h) ? h : 0 },
    centreAbsS,
  };
}

function isDryAt(ctx: RingContext, pos: RingPos): boolean {
  const kind = waterFor(ctx).waterAt(pos.ts0, pos.s, pos.u).kind;
  return kind === 'none' || kind === 'groundwater';
}

function isGentleAt(ctx: RingContext, absS: number, u: number, h0: number): boolean {
  const C = ctx.spec.circumferenceM;
  const d = 6;
  const probes: readonly (readonly [number, number])[] = [
    [d, 0],
    [-d, 0],
    [0, d],
    [0, -d],
  ];
  for (const [ds, du] of probes) {
    const p = fromAbsS(floorMod(absS + ds, C), C, u + du, 0);
    const h = heightAt(ctx, p.ts0, p.s, p.u);
    if (!Number.isFinite(h) || Math.abs(h - h0) / d > MAX_STAND_SLOPE) return false;
  }
  return true;
}

/**
 * True when a walker can cross the straight line from `a` to `b` without swimming: no sample
 * along it stands in sea or lake water deeper than wading depth. Rivers and streams are fords.
 */
export function isLegWalkable(
  ctx: RingContext,
  a: ExpeditionCandidate,
  b: ExpeditionCandidate,
): boolean {
  const C = ctx.spec.circumferenceM;
  const ds = deltaAbsS(a.absS, b.absS, C);
  const du = b.pos.u - a.pos.u;
  const len = dsqrt(ds * ds + du * du);
  const n = Math.min(MAX_LEG_SAMPLES, Math.max(1, Math.floor(len / LEG_STEP_M)));
  const water = waterFor(ctx);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const p = fromAbsS(floorMod(a.absS + ds * t, C), C, a.pos.u + du * t, 0);
    const w = water.waterAt(p.ts0, p.s, p.u);
    if ((w.kind === 'sea' || w.kind === 'lake') && w.depthM > MAX_WADE_DEPTH_M) return false;
  }
  return true;
}

interface RawSite {
  readonly siteId: string;
  readonly kind: string;
  readonly built: boolean;
  readonly raw: RingPos;
  readonly absS: number;
  readonly centreDistM: number;
}

/**
 * Real, reachable sites within `EXPEDITION_SEARCH_RADIUS_M` of the region centre: hero
 * landmarks, model ruins and stations, and terrain features. Raw sites are gathered cheaply and
 * sorted nearest the centre first (then by id); only then is each grounded and checked for dry,
 * gentle footing outside any O'Neill glass window, stopping once `MAX_BUILT` built sites and
 * `MAX_PER_TERRAIN_KIND` sites of each terrain kind are kept. All built sites are Builder
 * structures that can carry a carved record.
 */
export function gatherExpeditionCandidates(
  ctx: RingContext,
  region: ExpeditionRegion,
): ExpeditionCandidate[] {
  const spec = ctx.spec;
  const C = spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const R = EXPEDITION_SEARCH_RADIUS_M;
  const raws: RawSite[] = [];

  const push = (siteId: string, kind: string, raw: RingPos | undefined, built: boolean): void => {
    if (!raw || !Number.isFinite(raw.u) || Math.abs(raw.u) > halfW * 0.92) return;
    const absS = wrapAbsS(raw, C);
    if (!Number.isFinite(absS)) return;
    const centreDistM = groundDistM(region.centreAbsS, region.centre.u, absS, raw.u, C);
    if (centreDistM <= R) raws.push({ siteId, kind, built, raw, absS, centreDistM });
  };

  for (const site of heroLandmarksNear(ctx, region.centre, R, 48)) {
    push(`hero:${site.id}`, site.kind, site.pos, true);
  }

  const edge = tileEdgeM(REGION_LEVEL);
  const nAround = Math.max(1, tilesAround(REGION_LEVEL, C));
  const tsLo = Math.floor((region.centreAbsS - R) / edge);
  const tsHi = Math.floor((region.centreAbsS + R) / edge);
  const tuLo = Math.floor(Math.max(-halfW, region.centre.u - R) / edge);
  const tuHi = Math.floor(Math.min(halfW, region.centre.u + R) / edge);
  const tilesDone = new Set<string>();
  for (let t = tsLo; t <= tsHi; t++) {
    const ts = floorMod(t, nAround);
    for (let tu = tuLo; tu <= tuHi; tu++) {
      const key = `${ts}:${tu}`;
      if (tilesDone.has(key)) continue;
      tilesDone.add(key);
      for (const site of modelSitesFor(ctx, { level: REGION_LEVEL, ts, tu }).sites) {
        if (site.modelKind !== 'ruin' && site.modelKind !== 'station') continue;
        push(`model:${site.modelKind}:${site.seed >>> 0}`, site.modelKind, site.pos, true);
      }
    }
  }

  for (const f of featuresNear(ctx, region.centre, R)) {
    if (!f?.pos) continue;
    const absS = wrapAbsS(f.pos, C);
    push(`feature:${f.kind}:${Math.round(absS)}:${Math.round(f.pos.u)}`, f.kind, f.pos, false);
  }

  raws.sort(
    (a, b) =>
      a.centreDistM - b.centreDistM || (a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0),
  );

  const seen = new Set<string>();
  const perKind = new Map<string, number>();
  let builtKept = 0;
  const out: ExpeditionCandidate[] = [];
  for (const r of raws) {
    const kindCount = perKind.get(r.kind) ?? 0;
    if (r.built ? builtKept >= MAX_BUILT : kindCount >= MAX_PER_TERRAIN_KIND) continue;
    const dedup = `${Math.round(r.absS / 30)}:${Math.round(r.raw.u / 30)}`;
    if (seen.has(dedup) || seen.has(r.siteId)) continue;
    const p = fromAbsS(r.absS, C, r.raw.u, 0);
    const h = heightAt(ctx, p.ts0, p.s, p.u);
    if (!Number.isFinite(h)) continue;
    const pos: RingPos = { ts0: p.ts0, s: p.s, u: p.u, h };
    if (isLoreRingPosInOneillOptionBWindow(spec, pos)) continue;
    if (!isDryAt(ctx, pos) || !isGentleAt(ctx, r.absS, r.raw.u, h)) continue;
    seen.add(dedup);
    seen.add(r.siteId);
    if (r.built) builtKept++;
    else perKind.set(r.kind, kindCount + 1);
    out.push({
      siteId: r.siteId,
      kind: r.kind,
      built: r.built,
      carved: r.built,
      label: LABELS[r.kind] ?? 'Builder site',
      pos,
      absS: r.absS,
      centreDistM: r.centreDistM,
    });
  }
  return out;
}
