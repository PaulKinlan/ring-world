// Shared skeleton/foliage builders, shape sanitizer, and context types for deterministic tree growth.
import type { TreeSpecies } from '@arcward/content';
import { clamp, dcos, dpow, dsin, dsqrt, lerp } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import type { LeafSite } from './foliage.ts';
import {
  add3,
  norm3,
  orthonormalFrame,
  scale3,
  type TubeRing,
  TWO_PI,
  type Vec3,
  v3,
} from './geom.ts';
import {
  buildSubterraneanRootSkirt,
  rootFlutePhase,
  sampleRingsAboveGround,
} from './root-skirt.ts';

export interface SkeletonBranch {
  readonly id: number;
  readonly groupId: number;
  readonly level: number;
  readonly rings: readonly TubeRing[];
  readonly tipDir: Vec3;
  readonly tipPos: Vec3;
  readonly tipRadius: number;
  readonly tipSway: number;
  readonly radialSidesLod0: number;
  readonly radialSidesLod1: number;
  readonly closeTip: boolean;
}

export interface BuildContext {
  readonly species: TreeSpecies;
  readonly rng: Pcg32;
  readonly targetHeightM: number;
  readonly branches: SkeletonBranch[];
  readonly leafSites: LeafSite[];
  nextBranchId: number;
}

function swayWeight(y: number, distFromAxis: number, heightScale: number, level: number): number {
  const hFrac = clamp(y / Math.max(0.5, heightScale), 0, 1);
  const rFrac = clamp(distFromAxis / Math.max(0.5, heightScale * 0.65), 0, 1);
  const levelBoost = level * 0.09;
  return clamp(dpow(hFrac, 1.3) * 0.55 + rFrac * 0.25 + levelBoost, 0, 0.92);
}

/**
 * Sample a segmented organic limb from `start` along initial direction `initDir`,
 * applying incremental gravitropism + gentle deterministic wander.
 */
export function buildCurvedBranch(
  ctx: BuildContext,
  opts: {
    groupId: number;
    level: number;
    start: Vec3;
    initDir: Vec3;
    length: number;
    r0: number;
    r1: number;
    segments: number;
    grav: number;
    wander: number;
    flareBase: boolean;
    radialSidesLod0: number;
    radialSidesLod1: number;
    minFloorY: number;
  },
): SkeletonBranch {
  const id = ctx.nextBranchId++;
  const rings: TubeRing[] = [];
  const segLen = opts.length / opts.segments;
  const { rng, targetHeightM } = ctx;

  let pos = opts.start;
  let dir = norm3(opts.initDir);
  let frame = orthonormalFrame(dir);
  const slope = opts.length > 1e-4 ? (opts.r0 - opts.r1) / opts.length : 0;
  const flutePhase = opts.flareBase ? rootFlutePhase(opts.r0, dir, id) : 0;
  if (opts.flareBase) {
    rings.push(buildSubterraneanRootSkirt(pos, frame, opts.r0, slope, flutePhase));
  }

  for (let i = 0; i <= opts.segments; i++) {
    const t = i / opts.segments;
    const isBase = opts.flareBase && i === 0;
    const taperRadius = lerp(opts.r0, opts.r1, dpow(t, 0.88));
    const radius = isBase ? taperRadius * 1.34 : taperRadius;
    const distAxis = dsqrt(pos.x * pos.x + pos.z * pos.z);
    const sway = isBase ? 0 : swayWeight(pos.y, distAxis, targetHeightM, opts.level);

    rings.push({
      pos,
      dir: frame.dir,
      u: frame.u,
      v: frame.v,
      radius: Math.max(0.012, radius),
      slope,
      sway,
      lockGround: isBase,
      ...(isBase ? { fluteLobes: 4, fluteAmp: 0.2, flutePhase } : {}),
    });

    if (i === opts.segments) break;

    // Bend along gravitropism and subtle random wobble around local frame.
    const gravPull = opts.grav * 0.42;
    const wx = rng.range(-opts.wander, opts.wander);
    const wz = rng.range(-opts.wander, opts.wander);
    const nextDir = norm3({
      x: dir.x + frame.u.x * wx + frame.v.x * wz,
      y: dir.y + gravPull + (frame.u.y * wx + frame.v.y * wz) * 0.5,
      z: dir.z + frame.u.z * wx + frame.v.z * wz,
    });

    let nextPos = add3(pos, scale3(nextDir, segLen));
    if (nextPos.y < opts.minFloorY) {
      nextPos = v3(nextPos.x, opts.minFloorY, nextPos.z);
    }
    dir = nextDir;
    frame = orthonormalFrame(dir, frame.u);
    pos = nextPos;
  }

  const last = rings[rings.length - 1] as TubeRing;
  const branch: SkeletonBranch = {
    id,
    groupId: opts.groupId,
    level: opts.level,
    rings,
    tipDir: last.dir,
    tipPos: last.pos,
    tipRadius: last.radius,
    tipSway: last.sway,
    radialSidesLod0: opts.radialSidesLod0,
    radialSidesLod1: opts.radialSidesLod1,
    closeTip: true,
  };
  ctx.branches.push(branch);
  return branch;
}

/** Sample interpolated position and direction along a multi-ring branch for sub-branch / leaf spawning. */
export function sampleAlongBranch(
  branch: SkeletonBranch,
  t: number,
): { pos: Vec3; dir: Vec3; u: Vec3; v: Vec3; radius: number; sway: number } {
  return sampleRingsAboveGround(branch.rings, t);
}

/** Emit a radially distributed cluster of oriented leaf sites around `center`. */
export function addFoliageRosette(
  ctx: BuildContext,
  opts: {
    center: Vec3;
    axis: Vec3;
    groupId: number;
    count: number;
    spreadRadius: number;
    leafScale: number;
    sway: number;
    flattenY: number;
    archDrop: number;
    droopBias: number;
    widthScale?: number;
  },
): void {
  const { rng, species, leafSites } = ctx;
  const frame = orthonormalFrame(opts.axis);
  const baseSpin = rng.nextFloat() * TWO_PI;

  for (let i = 0; i < opts.count; i++) {
    const theta = baseSpin + (i / Math.max(1, opts.count)) * TWO_PI + rng.range(-0.4, 0.4);
    const outFrac = opts.count === 1 ? 0.15 : rng.range(0.35, 1.0);
    const cs = dcos(theta);
    const sn = dsin(theta);
    const radialVec = v3(
      frame.u.x * cs + frame.v.x * sn,
      frame.u.y * cs + frame.v.y * sn,
      frame.u.z * cs + frame.v.z * sn,
    );

    const forwardShift = opts.spreadRadius * rng.range(-0.25, 0.45);
    const pos = v3(
      opts.center.x + radialVec.x * opts.spreadRadius * outFrac + frame.dir.x * forwardShift,
      opts.center.y +
        radialVec.y * opts.spreadRadius * outFrac * opts.flattenY +
        frame.dir.y * forwardShift,
      opts.center.z + radialVec.z * opts.spreadRadius * outFrac + frame.dir.z * forwardShift,
    );

    const rawDir = v3(
      radialVec.x * 0.68 + frame.dir.x * 0.55,
      radialVec.y * 0.45 + frame.dir.y * 0.5 + opts.droopBias + rng.range(-0.18, 0.25),
      radialVec.z * 0.68 + frame.dir.z * 0.55,
    );
    const dir = norm3(rawDir);
    const upHint = norm3(v3(radialVec.x * 0.28, 0.92, radialVec.z * 0.28));
    const radius = species.shape.leafSizeM * opts.leafScale * rng.range(0.84, 1.18);

    leafSites.push({
      pos,
      dir,
      upHint,
      radius,
      sway: clamp(opts.sway + rng.range(0.05, 0.16), 0.12, 1),
      groupId: opts.groupId,
      archDrop: opts.archDrop,
      flattenY: opts.flattenY,
      widthScale: opts.widthScale ?? 1,
    });
  }
}

/** Compute balanced LOD 0 leaf site count caps so triangles stay <= 6,000 for all species. */
export function targetClusterBudget(species: TreeSpecies): number {
  const density = species.shape.leafDensity;
  if (species.shape.leaf === 'card') return Math.round(245 * density);
  if (species.shape.leaf === 'needle') return Math.round(210 * density);
  return Math.round(165 * density);
}

/** Clamp and sanitize user/catalog shape traits into finite safe ranges. */
export function sanitizePlantShape(shape: TreeSpecies['shape']): TreeSpecies['shape'] {
  const bMin = Number.isFinite(shape.branchesPerNode[0])
    ? clamp(Math.round(shape.branchesPerNode[0]), 1, 6)
    : 2;
  const bMax = Number.isFinite(shape.branchesPerNode[1])
    ? clamp(Math.round(shape.branchesPerNode[1]), bMin, 6)
    : Math.max(bMin, 3);
  const aMin = Number.isFinite(shape.branchAngleDeg[0])
    ? clamp(shape.branchAngleDeg[0], 5, 85)
    : 25;
  const aMax = Number.isFinite(shape.branchAngleDeg[1])
    ? clamp(shape.branchAngleDeg[1], aMin, 88)
    : Math.max(aMin, 50);
  return {
    trunkTaper: Number.isFinite(shape.trunkTaper) ? clamp(shape.trunkTaper, 0.05, 1) : 0.6,
    branchAngleDeg: [aMin, aMax],
    branchesPerNode: [bMin, bMax],
    lengthRatio: Number.isFinite(shape.lengthRatio) ? clamp(shape.lengthRatio, 0.15, 0.95) : 0.68,
    levels: Number.isFinite(shape.levels) ? clamp(Math.round(shape.levels), 2, 4) : 2,
    gravitropism: Number.isFinite(shape.gravitropism) ? clamp(shape.gravitropism, -1, 1) : 0,
    crown: shape.crown,
    leaf: shape.leaf,
    leafSizeM:
      Number.isFinite(shape.leafSizeM) && shape.leafSizeM > 0
        ? clamp(shape.leafSizeM, 0.1, 6)
        : 1.0,
    leafDensity:
      Number.isFinite(shape.leafDensity) && shape.leafDensity > 0
        ? clamp(shape.leafDensity, 0.1, 1)
        : 0.75,
  };
}
