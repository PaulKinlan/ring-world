import type { PlantLeaf } from '@arcward/content';
import { dcos, dsin, dsqrt } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import { FROND_CARD_IDS, type FrondCardId } from '../tree-of-life/flora-grammar.ts';
import {
  add3,
  cross3,
  dot3,
  type MeshBuilder,
  norm3,
  orthonormalFrame,
  scale3,
  sub3,
  TWO_PI,
  type Vec3,
  v3,
} from './geom.ts';
import { tryEmitFoliageSitesWasm } from './wasm/runtime.ts';

export interface LeafSite {
  readonly pos: Vec3;
  readonly dir: Vec3;
  readonly upHint: Vec3;
  readonly radius: number;
  readonly sway: number;
  readonly groupId: number;
  readonly archDrop: number;
  readonly flattenY: number;
  readonly widthScale: number;
  /** Optional `0..3` colour-free frond alpha-relief card layer hint (Design 72 §4.1). */
  readonly frondCardIndex?: number;
}

/** Maps a `FrondCardId` to its deterministic `0..3` `texture_2d_array` layer index. */
export function frondCardIndexFor(cardId: FrondCardId): number {
  return Math.max(0, FROND_CARD_IDS.indexOf(cardId));
}

const PYRAMID3_TRIS = [0, 1, 4, 1, 2, 4, 2, 0, 4, 1, 0, 3, 2, 1, 3, 0, 2, 3];

const OCTA_TRIS = [0, 1, 5, 1, 2, 5, 2, 3, 5, 3, 0, 5, 1, 0, 4, 2, 1, 4, 3, 2, 4, 0, 3, 4];

const SECT2_TRIS = [
  // Base apex = 0, ring A = 1..4, ring B = 5..8, tip apex = 9
  2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 0, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 4, 8, 3, 8, 7, 4, 1, 5,
  4, 5, 8, 5, 6, 9, 6, 7, 9, 7, 8, 9, 8, 5, 9,
];

/** Where leaf vertices may sit: above `minY`, and inside the cylinder `y <= maxY`, `r <= maxR`. */
export interface LeafBounds {
  readonly minY: number;
  readonly maxY: number;
  readonly maxR: number;
}

function clampLeafPos(p: Vec3, b: LeafBounds | null | undefined): Vec3 {
  if (!b) return p;
  let { x, y, z } = p;
  const maxY = Number.isFinite(b.maxY) ? b.maxY : Number.POSITIVE_INFINITY;
  const minY = Math.min(Number.isFinite(b.minY) ? b.minY : maxY, maxY);
  if (y < minY) y = minY;
  else if (y > maxY) y = maxY;
  const maxR = Number.isFinite(b.maxR) ? Math.max(0, b.maxR) : Number.POSITIVE_INFINITY;
  if (maxR === 0) {
    x = 0;
    z = 0;
  } else if (Number.isFinite(maxR)) {
    const rSq = x * x + z * z;
    if (rSq > maxR * maxR) {
      const k = maxR / dsqrt(rSq);
      x *= k;
      z *= k;
    }
  }
  return x === p.x && y === p.y && z === p.z ? p : { x, y, z };
}

/**
 * Closed asymmetric 4-sided leafy cushion (6 verts, 8 tris):
 * rounded bough silhouette, no coplanar Z-fighting, visible from all angles under backface culling.
 */
function emitCardCluster(
  builder: MeshBuilder,
  site: LeafSite,
  rng: Pcg32,
  bounds: LeafBounds,
  simplified: boolean,
): void {
  const frame = orthonormalFrame(site.upHint, site.dir);
  const rotOffset = rng.nextFloat() * TWO_PI;
  const rxScale = 1.02 + (simplified ? 0.1 : rng.range(-0.1, 0.18));
  const yFlatten = site.flattenY;
  const thickness = site.radius * (simplified ? 0.42 : 0.48) * (0.5 + 0.5 * yFlatten);

  const verts: Vec3[] = new Array(6);
  for (let k = 0; k < 4; k++) {
    const jitter = simplified ? 0 : rng.range(-0.18, 0.18);
    const theta = rotOffset + (k / 4) * TWO_PI + jitter;
    const radial = site.radius * rxScale * (simplified ? 1.0 : rng.range(0.84, 1.16));
    const cs = dcos(theta);
    const sn = dsin(theta);
    const dx = (frame.u.x * cs + frame.v.x * sn) * radial;
    const dy = (frame.u.y * cs + frame.v.y * sn) * radial * yFlatten;
    const dz = (frame.u.z * cs + frame.v.z * sn) * radial;
    verts[k] = clampLeafPos(
      {
        x: site.pos.x + dx,
        y: site.pos.y + dy,
        z: site.pos.z + dz,
      },
      bounds,
    );
  }

  verts[4] = clampLeafPos(sub3(site.pos, scale3(frame.dir, thickness * 0.78)), bounds);
  verts[5] = clampLeafPos(add3(site.pos, scale3(frame.dir, thickness)), bounds);

  const s = site.sway;
  const tipSway = Math.min(1, s + 0.08);
  builder.emitLeafHull(verts, OCTA_TRIS, [tipSway, tipSway, tipSway, tipSway, s, tipSway]);
}

function emitSingleWedge(
  builder: MeshBuilder,
  origin: Vec3,
  dir: Vec3,
  sideHint: Vec3,
  length: number,
  halfWidth: number,
  thickness: number,
  sway: number,
  bounds: LeafBounds,
): void {
  const axis = norm3(dir);
  let side = {
    x: sideHint.x - axis.x * dot3(sideHint, axis),
    y: sideHint.y - axis.y * dot3(sideHint, axis),
    z: sideHint.z - axis.z * dot3(sideHint, axis),
  };
  if (side.x * side.x + side.y * side.y + side.z * side.z <= 1e-6) {
    side = orthonormalFrame(axis).u;
  } else {
    side = norm3(side);
  }
  const topNormal = norm3(cross3(axis, side));

  const midCenter = add3(origin, scale3(axis, length * 0.42));
  const verts: Vec3[] = [
    clampLeafPos(add3(midCenter, scale3(side, halfWidth)), bounds),
    clampLeafPos(add3(midCenter, scale3(topNormal, thickness)), bounds),
    clampLeafPos(sub3(midCenter, scale3(side, halfWidth)), bounds),
    clampLeafPos(sub3(origin, scale3(topNormal, thickness * 0.7)), bounds),
    clampLeafPos(add3(origin, scale3(axis, length)), bounds),
  ];
  const tipSway = Math.min(1, sway + 0.12);
  builder.emitLeafHull(verts, PYRAMID3_TRIS, [tipSway, tipSway, tipSway, sway, tipSway]);
}

/**
 * Conifer needle spray:
 * LOD 0 emits two crossed horizontal-tilted fanned needle wedges (`10` verts, `12` tris);
 * LOD 1 emits one broader bough wedge (`5` verts, `6` tris).
 */
function emitNeedleCluster(
  builder: MeshBuilder,
  site: LeafSite,
  rng: Pcg32,
  bounds: LeafBounds,
  simplified: boolean,
): void {
  const fwd = norm3(site.dir);
  const frame = orthonormalFrame(fwd, site.upHint);
  const len = site.radius * (simplified ? 1.95 : rng.range(1.65, 2.05));
  const halfW = site.radius * (simplified ? 0.62 : rng.range(0.32, 0.44)) * site.widthScale;
  const thick = site.radius * (simplified ? 0.28 : 0.2);

  if (simplified) {
    emitSingleWedge(builder, site.pos, fwd, frame.u, len, halfW, thick, site.sway, bounds);
    return;
  }

  const fanAngle = rng.range(0.36, 0.54);
  const cs = dcos(fanAngle);
  const sn = dsin(fanAngle);
  const dirA = norm3({
    x: fwd.x * cs + frame.u.x * sn + frame.v.x * 0.12,
    y: fwd.y * cs + frame.u.y * sn + frame.v.y * 0.12,
    z: fwd.z * cs + frame.u.z * sn + frame.v.z * 0.12,
  });
  const dirB = norm3({
    x: fwd.x * cs - frame.u.x * sn - frame.v.x * 0.12,
    y: fwd.y * cs - frame.u.y * sn - frame.v.y * 0.12,
    z: fwd.z * cs - frame.u.z * sn - frame.v.z * 0.12,
  });

  emitSingleWedge(builder, site.pos, dirA, frame.u, len, halfW, thick, site.sway, bounds);
  emitSingleWedge(
    builder,
    site.pos,
    dirB,
    frame.u,
    len * 0.92,
    halfW * 0.9,
    thick,
    site.sway,
    bounds,
  );
}

/**
 * Arched 3D V-ribbed frond blade (`10` verts / `16` tris at LOD 0, `6` verts / `8` tris at LOD 1).
 */
function emitFrondBlade(
  builder: MeshBuilder,
  site: LeafSite,
  rng: Pcg32,
  bounds: LeafBounds,
  simplified: boolean,
): void {
  const fwd = norm3(site.dir);
  const horiz = norm3(v3(fwd.x, fwd.y * 0.35, fwd.z));
  const sideRef = cross3(v3(0, 1, 0), horiz);
  const side =
    sideRef.x * sideRef.x + sideRef.y * sideRef.y + sideRef.z * sideRef.z > 1e-6
      ? norm3(sideRef)
      : orthonormalFrame(fwd).u;

  const length = site.radius * (simplified ? 1.72 : rng.range(1.65, 2.02));
  const halfW = site.radius * (simplified ? 0.74 : rng.range(0.3, 0.4)) * site.widthScale;
  const thick = site.radius * 0.075 * Math.max(0.55, site.widthScale);
  const drop = site.archDrop * length;

  const base = clampLeafPos(site.pos, bounds);
  const s0 = site.sway;
  const s1 = Math.min(1, s0 + 0.08);
  const s2 = Math.min(1, s0 + 0.15);

  if (simplified) {
    const tanMid = norm3({
      x: fwd.x,
      y: fwd.y - site.archDrop * 0.4,
      z: fwd.z,
    });
    const upMid = norm3(cross3(tanMid, side));
    const mid = {
      x: site.pos.x + fwd.x * length * 0.45,
      y: site.pos.y + fwd.y * length * 0.45 - drop * 0.16,
      z: site.pos.z + fwd.z * length * 0.45,
    };
    const tip = clampLeafPos(
      {
        x: site.pos.x + fwd.x * length,
        y: site.pos.y + fwd.y * length - drop,
        z: site.pos.z + fwd.z * length,
      },
      bounds,
    );
    const verts: Vec3[] = [
      clampLeafPos(add3(mid, scale3(side, halfW)), bounds),
      clampLeafPos(add3(mid, scale3(upMid, thick)), bounds),
      clampLeafPos(sub3(mid, scale3(side, halfW)), bounds),
      clampLeafPos(sub3(mid, scale3(upMid, thick)), bounds),
      base,
      tip,
    ];
    builder.emitLeafHull(verts, OCTA_TRIS, [s1, s1, s1, s1, s0, s2]);
    return;
  }

  const c1 = {
    x: site.pos.x + fwd.x * length * 0.36,
    y: site.pos.y + fwd.y * length * 0.36 - drop * 0.12,
    z: site.pos.z + fwd.z * length * 0.36,
  };
  const c2 = {
    x: site.pos.x + fwd.x * length * 0.72,
    y: site.pos.y + fwd.y * length * 0.72 - drop * 0.48,
    z: site.pos.z + fwd.z * length * 0.72,
  };
  const tip = clampLeafPos(
    {
      x: site.pos.x + fwd.x * length * 0.96,
      y: site.pos.y + fwd.y * length * 0.96 - drop,
      z: site.pos.z + fwd.z * length * 0.96,
    },
    bounds,
  );

  const up1 = norm3(cross3(norm3(v3(c1.x - base.x, c1.y - base.y, c1.z - base.z)), side));
  const up2 = norm3(cross3(norm3(v3(c2.x - c1.x, c2.y - c1.y, c2.z - c1.z)), side));
  const vFold1 = thick * 1.4;
  const vFold2 = thick * 1.1;

  const verts: Vec3[] = [
    base,
    // Ring A
    clampLeafPos(add3(add3(c1, scale3(side, halfW * 0.95)), scale3(up1, vFold1 * 0.35)), bounds),
    clampLeafPos(add3(c1, scale3(up1, thick)), bounds),
    clampLeafPos(add3(sub3(c1, scale3(side, halfW * 0.95)), scale3(up1, vFold1 * 0.35)), bounds),
    clampLeafPos(sub3(c1, scale3(up1, vFold1)), bounds),
    // Ring B
    clampLeafPos(add3(add3(c2, scale3(side, halfW * 0.72)), scale3(up2, vFold2 * 0.3)), bounds),
    clampLeafPos(add3(c2, scale3(up2, thick * 0.85)), bounds),
    clampLeafPos(add3(sub3(c2, scale3(side, halfW * 0.72)), scale3(up2, vFold2 * 0.3)), bounds),
    clampLeafPos(sub3(c2, scale3(up2, vFold2)), bounds),
    // Tip
    tip,
  ];
  builder.emitLeafHull(verts, SECT2_TRIS, [s0, s1, s1, s1, s1, s2, s2, s2, s2, s2]);
}

const UNBOUNDED_LEAF_BOUNDS: LeafBounds = {
  minY: Number.NEGATIVE_INFINITY,
  maxY: Number.POSITIVE_INFINITY,
  maxR: Number.POSITIVE_INFINITY,
};

export function emitFoliageSites(
  builder: MeshBuilder,
  leafKind: PlantLeaf,
  sites: readonly LeafSite[],
  rng: Pcg32,
  bounds: LeafBounds,
  simplified: boolean,
): void {
  if (
    !sites ||
    sites.length === 0 ||
    (leafKind !== 'card' && leafKind !== 'needle' && leafKind !== 'frond')
  ) {
    return;
  }
  const safeBounds = bounds ?? UNBOUNDED_LEAF_BOUNDS;
  let hasSparse = false;
  for (let i = 0; i < sites.length; i++) {
    if (!sites[i]) {
      hasSparse = true;
      break;
    }
  }
  if (
    !hasSparse &&
    tryEmitFoliageSitesWasm(builder, leafKind, sites, rng, safeBounds, simplified)
  ) {
    return;
  }
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    if (!site) continue;
    if (leafKind === 'card') emitCardCluster(builder, site, rng, safeBounds, simplified);
    else if (leafKind === 'needle') emitNeedleCluster(builder, site, rng, safeBounds, simplified);
    else emitFrondBlade(builder, site, rng, safeBounds, simplified);
  }
}

/**
 * Merge consecutive foliage sites on the same branch neighborhood into ~1/4 as many
 * larger LOD 1 clusters while keeping canopy silhouette and density balanced.
 */
export function mergeLeafSitesForLod1(
  sites: readonly LeafSite[],
  batchSize = 4,
  leafKind: PlantLeaf = 'card',
): LeafSite[] {
  if (sites.length === 0) return [];
  const step = Number.isFinite(batchSize) && batchSize >= 1 ? Math.floor(batchSize) : 1;
  const merged: LeafSite[] = [];
  let gStart = 0;

  while (gStart < sites.length) {
    const groupId = (sites[gStart] as LeafSite).groupId;
    let gEnd = gStart + 1;
    while (gEnd < sites.length && (sites[gEnd] as LeafSite).groupId === groupId) {
      gEnd++;
    }

    const ranges: [number, number][] = [];
    for (let s = gStart; s < gEnd; s += step) {
      ranges.push([s, Math.min(gEnd, s + step)]);
    }
    // Fold an isolated 1-site remainder into the previous batch of the same branch.
    if (ranges.length >= 2) {
      const last = ranges[ranges.length - 1] as [number, number];
      if (last[1] - last[0] === 1) {
        const prev = ranges[ranges.length - 2] as [number, number];
        prev[1] = last[1];
        ranges.pop();
      }
    }

    for (let r = 0; r < ranges.length; r++) {
      const [start, end] = ranges[r] as [number, number];
      const count = end - start;

      let px = 0;
      let py = 0;
      let pz = 0;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      let ux = 0;
      let uy = 0;
      let uz = 0;
      let radSum = 0;
      let swaySum = 0;
      let dropSum = 0;
      let flatSum = 0;
      let widthSum = 0;

      for (let k = start; k < end; k++) {
        const s = sites[k] as LeafSite;
        px += s.pos.x;
        py += s.pos.y;
        pz += s.pos.z;
        dx += s.dir.x;
        dy += s.dir.y;
        dz += s.dir.z;
        ux += s.upHint.x;
        uy += s.upHint.y;
        uz += s.upHint.z;
        radSum += s.radius;
        swaySum += s.sway;
        dropSum += s.archDrop;
        flatSum += s.flattenY;
        widthSum += s.widthScale;
      }

      const inv = 1 / count;
      const scaleBoost = leafKind === 'frond' ? 1.38 : count >= 4 ? 1.88 : count === 3 ? 1.7 : 1.5;
      const frondCardIndex = (sites[start] as LeafSite).frondCardIndex;
      merged.push({
        pos: v3(px * inv, py * inv, pz * inv),
        dir: norm3(v3(dx, dy, dz)),
        upHint: norm3(v3(ux, uy, uz)),
        radius: radSum * inv * scaleBoost,
        sway: swaySum * inv,
        groupId,
        archDrop: dropSum * inv,
        flattenY: flatSum * inv,
        widthScale: widthSum * inv,
        ...(frondCardIndex !== undefined ? { frondCardIndex } : {}),
      });
    }

    gStart = gEnd;
  }

  return merged;
}
