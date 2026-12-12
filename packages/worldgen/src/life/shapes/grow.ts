import type { PlantSpecies, TreeSpecies } from '@arcward/content';
import { TREE_VARIANTS, type TreeMesh } from '@arcward/core';
import { clamp, dcos, dpow, dsin, dsqrt, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import { emitFoliageSites, type LeafSite, mergeLeafSitesForLod1 } from './foliage.ts';
import {
  add3,
  cross3,
  DEG_TO_RAD,
  MeshBuilder,
  norm3,
  orthonormalFrame,
  rotateAroundAxis,
  scale3,
  type TubeRing,
  TWO_PI,
  type Vec3,
  v3,
} from './geom.ts';

interface SkeletonBranch {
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

interface BuildContext {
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
function buildCurvedBranch(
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
  const flutePhase = opts.flareBase
    ? (((opts.r0 * 97.13 + dir.x * 53.7 + dir.z * 31.1 + id * 2.3999632) % TWO_PI) + TWO_PI) %
      TWO_PI
    : 0;

  if (opts.flareBase) {
    // Subterranean root-collar skirt so trunks seated on steep slopes, convex ridge crests, or
    // coarse terrain clipmap LODs stay embedded into the hillside without exposing floating bases.
    const skirtDepth = Math.max(1.35, opts.r0 * 2.85);
    const skirtFrame = orthonormalFrame(v3(0, 1, 0), frame.u);
    rings.push({
      pos: v3(
        pos.x - dir.x * skirtDepth * 0.35,
        pos.y - skirtDepth,
        pos.z - dir.z * skirtDepth * 0.35,
      ),
      dir: frame.dir,
      u: skirtFrame.u,
      v: skirtFrame.v,
      radius: Math.max(0.012, opts.r0 * 1.48),
      slope,
      sway: 0,
      lockGround: false,
      fluteLobes: 4,
      fluteAmp: 0.26,
      flutePhase,
    });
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
function sampleAlongBranch(
  branch: SkeletonBranch,
  t: number,
): { pos: Vec3; dir: Vec3; u: Vec3; v: Vec3; radius: number; sway: number } {
  const rings = branch.rings;
  const baseIdx = rings[0] && rings[0].pos.y < -1e-4 ? 1 : 0;
  const span = Math.max(1, rings.length - 1 - baseIdx);
  const scaled = clamp(t, 0, 1) * span;
  const i0 = baseIdx + Math.min(span - 1, Math.floor(scaled));
  const frac = scaled - (i0 - baseIdx);
  const a = rings[i0] as TubeRing;
  const b = rings[i0 + 1] as TubeRing;
  const pos = v3(
    lerp(a.pos.x, b.pos.x, frac),
    lerp(a.pos.y, b.pos.y, frac),
    lerp(a.pos.z, b.pos.z, frac),
  );
  const dir = norm3(
    v3(lerp(a.dir.x, b.dir.x, frac), lerp(a.dir.y, b.dir.y, frac), lerp(a.dir.z, b.dir.z, frac)),
  );
  const frame = orthonormalFrame(dir, a.u);
  return {
    pos,
    dir: frame.dir,
    u: frame.u,
    v: frame.v,
    radius: lerp(a.radius, b.radius, frac),
    sway: lerp(a.sway, b.sway, frac),
  };
}

function addFoliageRosette(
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
function targetClusterBudget(species: TreeSpecies): number {
  const density = species.shape.leafDensity;
  if (species.shape.leaf === 'card') return Math.round(245 * density);
  if (species.shape.leaf === 'needle') return Math.round(210 * density);
  return Math.round(165 * density);
}

/**
 * Excurrent monopodial growth: `cone`, `column`, and `weeping` alpine conifers (`frost-larch`).
 */
function growExcurrentTree(ctx: BuildContext): void {
  const { species, rng, targetHeightM } = ctx;
  const { crown, branchAngleDeg, branchesPerNode, lengthRatio, levels, gravitropism, trunkTaper } =
    species.shape;

  const isCone = crown === 'cone';
  const isColumn = crown === 'column';
  const isWeeping = crown === 'weeping';

  const leaderHeight = targetHeightM * (isCone ? 0.91 : isColumn ? 0.89 : 0.86);
  const baseRadius =
    targetHeightM * (isColumn ? 0.025 : isCone ? 0.032 : 0.03) * rng.range(0.9, 1.12);
  const tipRadius = Math.max(0.02, baseRadius * 0.12 * trunkTaper);

  const leaderLeanX = rng.range(-0.04, 0.04);
  const leaderLeanZ = rng.range(-0.04, 0.04);
  const leader = buildCurvedBranch(ctx, {
    groupId: 0,
    level: 0,
    start: v3(0, 0, 0),
    initDir: norm3(v3(leaderLeanX, 1, leaderLeanZ)),
    length: leaderHeight,
    r0: baseRadius,
    r1: tipRadius,
    segments: 7,
    grav: 0.04,
    wander: 0.035,
    flareBase: true,
    radialSidesLod0: 8,
    radialSidesLod1: 4,
    minFloorY: 0,
  });

  const numWhorls = isColumn || isCone ? 7 : 6;
  const hStart = isCone ? 0.22 : isColumn ? 0.18 : 0.3;
  const hEnd = 0.91;
  const minBranchFloor = targetHeightM * (isWeeping ? 0.16 : 0.08);

  const primaryBranches: { branch: SkeletonBranch; tHeight: number; envScale: number }[] = [];
  const subBranches: { branch: SkeletonBranch; envScale: number }[] = [];

  for (let w = 0; w < numWhorls; w++) {
    const u = w / Math.max(1, numWhorls - 1);
    const hFrac = lerp(hStart, hEnd, u);
    const attach = sampleAlongBranch(leader, hFrac);

    const env = isCone
      ? 1.0 - 0.8 * dpow(u, 0.92)
      : isColumn
        ? 0.28 + 0.18 * dsin(u * Math.PI)
        : 0.86 - 0.6 * dpow(u, 0.85);

    const bMin = Math.round(branchesPerNode[0]);
    const bMax = Math.round(branchesPerNode[1]);
    const count =
      u > 0.78
        ? Math.max(2, bMin - 1)
        : Math.max(2, Math.min(4, Math.floor(rng.range(bMin, bMax + 0.99))));
    const baseSpin = w * 1.15 + rng.nextFloat() * 0.8;

    for (let i = 0; i < count; i++) {
      const az = baseSpin + (i / count) * TWO_PI + rng.range(-0.24, 0.24);
      // Cone & weeping conifers flare wider out near bottom, tighten near top.
      const specAng = rng.range(branchAngleDeg[0], branchAngleDeg[1]);
      const angleFromVerticalDeg = isCone
        ? lerp(specAng + 28, specAng + 6, u)
        : isWeeping
          ? lerp(specAng + 26, specAng + 8, u)
          : specAng;
      const tiltRad = angleFromVerticalDeg * DEG_TO_RAD;
      const hProj = dsin(tiltRad);
      const yProj = dcos(tiltRad);
      const outDir = norm3(v3(dcos(az) * hProj, yProj, dsin(az) * hProj));

      const bLen =
        targetHeightM * (isColumn ? 0.2 : isCone ? 0.36 : 0.34) * env * rng.range(0.88, 1.14);
      const r0 = Math.max(0.018, attach.radius * 0.56);
      const r1 = Math.max(0.012, r0 * trunkTaper);
      const groupId = w * 10 + i + 1;

      const primary = buildCurvedBranch(ctx, {
        groupId,
        level: 1,
        start: attach.pos,
        initDir: outDir,
        length: Math.max(0.25, bLen),
        r0,
        r1,
        segments: 3,
        grav: gravitropism,
        wander: 0.08,
        flareBase: false,
        radialSidesLod0: 5,
        radialSidesLod1: 3,
        minFloorY: minBranchFloor,
      });
      primaryBranches.push({ branch: primary, tHeight: u, envScale: env });

      if (levels >= 3 && u < 0.88) {
        const numTwigs = isColumn ? 2 : u < 0.55 ? 2 : 1;
        for (let k = 0; k < numTwigs; k++) {
          const twigAttach = sampleAlongBranch(primary, 0.42 + k * 0.25);
          const sideSign = k % 2 === 0 ? 1 : -1;
          const yaw = sideSign * rng.range(24, 42) * DEG_TO_RAD;
          const upAxis = norm3(cross3(twigAttach.dir, twigAttach.u));
          let twigDir = rotateAroundAxis(twigAttach.dir, upAxis, yaw);
          if (isColumn) {
            twigDir = norm3(v3(twigDir.x * 0.85, Math.abs(twigDir.y) + 0.35, twigDir.z * 0.85));
          }
          const subR0 = Math.max(0.013, twigAttach.radius * 0.72);
          const sub = buildCurvedBranch(ctx, {
            groupId,
            level: 2,
            start: twigAttach.pos,
            initDir: twigDir,
            length: Math.max(0.18, bLen * lengthRatio * rng.range(0.65, 0.88)),
            r0: subR0,
            r1: Math.max(0.01, subR0 * trunkTaper),
            segments: 2,
            grav: gravitropism * 1.15,
            wander: 0.07,
            flareBase: false,
            radialSidesLod0: 3,
            radialSidesLod1: 3,
            minFloorY: minBranchFloor,
          });
          subBranches.push({ branch: sub, envScale: env });
        }
      }
    }
  }

  // Distribute foliage along sub-twigs, outer whorl arms, and leader crown tip.
  const clusterBudget = targetClusterBudget(species);
  const totalHolders = subBranches.length + primaryBranches.length + 1;
  const perHolderFloat = clusterBudget / Math.max(1, totalHolders);
  const flattenY = isCone ? 0.52 : isColumn ? 1.15 : 0.72;
  const droopBias = isWeeping ? -0.32 : isCone ? -0.1 : 0.24;
  const archDrop = isWeeping ? 0.35 : 0.15;

  for (let i = 0; i < subBranches.length; i++) {
    const sb = subBranches[i] as { branch: SkeletonBranch; envScale: number };
    const mid = sampleAlongBranch(sb.branch, 0.6);
    const nMid = Math.max(1, Math.round(perHolderFloat * 0.5));
    const nTip = Math.max(1, Math.round(perHolderFloat * 0.85));
    addFoliageRosette(ctx, {
      center: mid.pos,
      axis: mid.dir,
      groupId: sb.branch.groupId,
      count: nMid,
      spreadRadius: species.shape.leafSizeM * 0.65,
      leafScale: lerp(0.75, 1.05, sb.envScale),
      sway: mid.sway,
      flattenY,
      archDrop,
      droopBias,
    });
    addFoliageRosette(ctx, {
      center: sb.branch.tipPos,
      axis: sb.branch.tipDir,
      groupId: sb.branch.groupId,
      count: nTip,
      spreadRadius: species.shape.leafSizeM * 0.78,
      leafScale: lerp(0.8, 1.12, sb.envScale),
      sway: sb.branch.tipSway,
      flattenY,
      archDrop,
      droopBias,
    });
  }

  for (let i = 0; i < primaryBranches.length; i++) {
    const pb = primaryBranches[i] as { branch: SkeletonBranch; tHeight: number; envScale: number };
    const nTip = Math.max(1, Math.round(perHolderFloat * (isColumn ? 1.2 : 1.0)));
    addFoliageRosette(ctx, {
      center: pb.branch.tipPos,
      axis: pb.branch.tipDir,
      groupId: pb.branch.groupId,
      count: nTip,
      spreadRadius: species.shape.leafSizeM * (isColumn ? 0.65 : 0.9),
      leafScale: lerp(0.7, 1.12, pb.envScale),
      sway: pb.branch.tipSway,
      flattenY,
      archDrop,
      droopBias,
    });
  }

  // Spire tip foliage crown at top of leader.
  addFoliageRosette(ctx, {
    center: leader.tipPos,
    axis: leader.tipDir,
    groupId: 999,
    count: isColumn ? 7 : 6,
    spreadRadius: species.shape.leafSizeM * 0.55,
    leafScale: 0.92,
    sway: leader.tipSway,
    flattenY: 1.1,
    archDrop: 0.12,
    droopBias: 0.35,
  });
}

/**
 * Decurrent / forking broadleaf, parasol, and weeping trees (`round`, `umbrella`, `mirror-willow`).
 */
function growDecurrentTree(ctx: BuildContext): void {
  const { species, rng, targetHeightM } = ctx;
  const { crown, branchAngleDeg, branchesPerNode, lengthRatio, levels, gravitropism, trunkTaper } =
    species.shape;

  const isUmbrella = crown === 'umbrella';
  const isWeeping = crown === 'weeping';
  const safeLevels = Number.isFinite(levels) ? Math.max(2, Math.round(levels)) : 2;
  const isPalmUmbrella = isUmbrella && safeLevels === 2;

  const trunkRatio = isPalmUmbrella
    ? rng.range(0.72, 0.8)
    : isUmbrella
      ? rng.range(0.55, 0.63)
      : isWeeping
        ? rng.range(0.42, 0.48)
        : rng.range(0.34, 0.42);
  const trunkLen = targetHeightM * trunkRatio;
  const baseRadius =
    targetHeightM * (isPalmUmbrella ? 0.028 : isUmbrella ? 0.036 : 0.044) * rng.range(0.9, 1.15);
  const trunkTipRadius = Math.max(0.03, baseRadius * trunkTaper);

  const leanX = rng.range(-0.07, 0.07);
  const leanZ = rng.range(-0.07, 0.07);
  const trunk = buildCurvedBranch(ctx, {
    groupId: 0,
    level: 0,
    start: v3(0, 0, 0),
    initDir: norm3(v3(leanX, 1, leanZ)),
    length: trunkLen,
    r0: baseRadius,
    r1: trunkTipRadius,
    segments: isPalmUmbrella ? 7 : 6,
    grav: 0.05,
    wander: isPalmUmbrella ? 0.045 : 0.055,
    flareBase: true,
    radialSidesLod0: 8,
    radialSidesLod1: 4,
    minFloorY: 0,
  });

  const minBranchFloor = targetHeightM * 0.12;
  const foliageBranches: { branch: SkeletonBranch; isTerminal: boolean }[] = [];

  function spawnChildren(
    parent: SkeletonBranch,
    parentLen: number,
    level: number,
    groupId: number,
    totalNodesEstimate: number,
  ): void {
    const bMin = Math.round(branchesPerNode[0]);
    const bMax = Math.round(branchesPerNode[1]);
    // Keep L1 crown arms balanced (>= 3 for non-monopodial crowns) and L4 twig counts bounded.
    let count =
      level === 1 && isPalmUmbrella
        ? Math.max(4, Math.round(rng.range(bMin, bMax + 0.4)))
        : level === 1
          ? Math.max(3, Math.floor(rng.range(bMin, bMax + 0.99)))
          : Math.floor(rng.range(bMin, bMax + 0.99));
    if (level >= 3 && totalNodesEstimate > 28) count = Math.min(count, 2);

    const frame = orthonormalFrame(parent.tipDir);
    const spin = rng.nextFloat() * TWO_PI;

    for (let i = 0; i < count; i++) {
      const az = spin + (i / count) * TWO_PI + rng.range(-0.28, 0.28);
      const radialOut = norm3(
        v3(
          frame.u.x * dcos(az) + frame.v.x * dsin(az),
          frame.u.y * dcos(az) + frame.v.y * dsin(az),
          frame.u.z * dcos(az) + frame.v.z * dsin(az),
        ),
      );

      const angleDeg = rng.range(branchAngleDeg[0], branchAngleDeg[1]);
      const angleRad = angleDeg * DEG_TO_RAD;
      const cA = dcos(angleRad);
      const sA = dsin(angleRad);
      let childDir = norm3(
        v3(
          parent.tipDir.x * cA + radialOut.x * sA,
          parent.tipDir.y * cA + radialOut.y * sA,
          parent.tipDir.z * cA + radialOut.z * sA,
        ),
      );

      // Shape silhouettes by crown envelope:
      if (isUmbrella) {
        childDir = norm3(
          v3(childDir.x * 1.15, clamp(childDir.y * 0.45 + 0.14, 0.04, 0.48), childDir.z * 1.15),
        );
      } else if (isWeeping) {
        if (level === 1) {
          childDir = norm3(
            v3(childDir.x * 0.78, clamp(childDir.y + 0.35, 0.62, 0.9), childDir.z * 0.78),
          );
        } else {
          childDir = norm3(v3(childDir.x * 0.75, childDir.y * 0.55 - 0.14, childDir.z * 0.75));
        }
      } else {
        // Round crown lifts slightly toward sky so crown domes upward gracefully.
        childDir = norm3(v3(childDir.x, childDir.y + 0.18, childDir.z));
      }

      const levelScale =
        level === 1
          ? isPalmUmbrella
            ? 0.25 / trunkRatio
            : isUmbrella
              ? 0.44
              : isWeeping
                ? 0.48
                : 0.52
          : isWeeping
            ? lengthRatio * 0.76
            : lengthRatio;
      const childLen = Math.max(0.32, parentLen * levelScale * rng.range(0.84, 1.12));

      const childR0 = Math.max(0.02, parent.tipRadius * (1 / dsqrt(count)) * 1.12);
      const childR1 = Math.max(0.014, childR0 * trunkTaper);
      const nextGroupId = level === 1 ? i + 1 : groupId;
      const isTerminal = level >= safeLevels - 1;

      const child = buildCurvedBranch(ctx, {
        groupId: nextGroupId,
        level,
        start: parent.tipPos,
        initDir: childDir,
        length: childLen,
        r0: childR0,
        r1: childR1,
        segments: level === 1 ? 4 : level === 2 ? 3 : 2,
        grav: isWeeping ? (level === 1 ? gravitropism * 0.38 : gravitropism * 1.05) : gravitropism,
        wander: isWeeping ? 0.11 : 0.085,
        flareBase: false,
        radialSidesLod0: level === 1 ? 6 : level === 2 ? 4 : 3,
        radialSidesLod1: 3,
        minFloorY: minBranchFloor,
      });

      if (level >= Math.max(1, safeLevels - 2)) {
        foliageBranches.push({ branch: child, isTerminal });
      }
      if (!isTerminal) {
        spawnChildren(child, childLen, level + 1, nextGroupId, totalNodesEstimate * count);
      }
    }
  }

  // Optional 1 low side-bough on 4-level round crowns so lower canopy isn't empty.
  if (safeLevels >= 4 && crown === 'round') {
    const lowAttach = sampleAlongBranch(trunk, 0.72);
    const az = rng.nextFloat() * TWO_PI;
    const lowDir = norm3(v3(dcos(az) * 0.85, 0.48, dsin(az) * 0.85));
    const lowR0 = Math.max(0.02, lowAttach.radius * 0.58);
    const lowBough = buildCurvedBranch(ctx, {
      groupId: 90,
      level: 1,
      start: lowAttach.pos,
      initDir: lowDir,
      length: trunkLen * 0.55,
      r0: lowR0,
      r1: Math.max(0.014, lowR0 * trunkTaper),
      segments: 3,
      grav: gravitropism,
      wander: 0.09,
      flareBase: false,
      radialSidesLod0: 5,
      radialSidesLod1: 3,
      minFloorY: minBranchFloor,
    });
    spawnChildren(lowBough, trunkLen * 0.5, 2, 90, 6);
  }

  spawnChildren(trunk, trunkLen, 1, 1, 1);

  // Place foliage along the outer branch levels (plus palm crown heart for levels === 2).
  const clusterBudget = targetClusterBudget(species);
  const terminalCount = foliageBranches.reduce((acc, f) => acc + (f.isTerminal ? 1 : 0), 0);
  const totalSlots = isPalmUmbrella
    ? foliageBranches.length * 4 + 2
    : foliageBranches.length + terminalCount * 1.25;
  const basePerSlot = clusterBudget / Math.max(1, totalSlots);

  const flattenY = isUmbrella ? 0.52 : isWeeping ? 0.88 : 0.78;
  const archDrop = isWeeping ? 0.52 : isPalmUmbrella ? 0.38 : 0.2;
  const droopBias = isWeeping ? -0.78 : isPalmUmbrella ? -0.18 : 0.22;
  const frondWidthScale = isWeeping ? 0.44 : 0.95;
  const weepingLeafScale = isWeeping ? 0.74 : 1.0;

  for (let i = 0; i < foliageBranches.length; i++) {
    const entry = foliageBranches[i] as { branch: SkeletonBranch; isTerminal: boolean };
    const { branch, isTerminal } = entry;

    if (isPalmUmbrella) {
      // Feathered palm fronds fan along the arching umbrella arm AND bloom into a terminal spray.
      const steps = 3;
      for (let s = 1; s <= steps; s++) {
        const pt = sampleAlongBranch(branch, 0.3 + (s / steps) * 0.68);
        const count = Math.max(3, Math.round(basePerSlot * (s === steps ? 1.45 : 0.95)));
        addFoliageRosette(ctx, {
          center: pt.pos,
          axis: pt.dir,
          groupId: branch.groupId,
          count,
          spreadRadius: species.shape.leafSizeM * 0.25,
          leafScale: lerp(0.62, 0.88, s / steps),
          sway: pt.sway,
          flattenY: 0.52,
          archDrop: 0.38,
          droopBias: -0.18,
          widthScale: 0.95,
        });
      }
      continue;
    }

    if (!isTerminal) {
      const mid = sampleAlongBranch(branch, 0.65);
      addFoliageRosette(ctx, {
        center: mid.pos,
        axis: mid.dir,
        groupId: branch.groupId,
        count: Math.max(1, Math.round(basePerSlot * 0.75)),
        spreadRadius: species.shape.leafSizeM * (isUmbrella ? 1.05 : isWeeping ? 0.58 : 0.85),
        leafScale: 0.86 * weepingLeafScale,
        sway: mid.sway,
        flattenY,
        archDrop,
        droopBias,
        widthScale: frondWidthScale,
      });
    } else {
      const mid = sampleAlongBranch(branch, 0.55);
      addFoliageRosette(ctx, {
        center: mid.pos,
        axis: mid.dir,
        groupId: branch.groupId,
        count: Math.max(1, Math.round(basePerSlot * 0.9)),
        spreadRadius: species.shape.leafSizeM * (isWeeping ? 0.62 : 0.92),
        leafScale: 0.9 * weepingLeafScale,
        sway: mid.sway,
        flattenY,
        archDrop,
        droopBias,
        widthScale: frondWidthScale,
      });
      addFoliageRosette(ctx, {
        center: branch.tipPos,
        axis: branch.tipDir,
        groupId: branch.groupId,
        count: Math.max(2, Math.round(basePerSlot * 1.45)),
        spreadRadius: species.shape.leafSizeM * (isUmbrella ? 1.2 : isWeeping ? 0.68 : 1.05),
        leafScale: 1.05 * weepingLeafScale,
        sway: branch.tipSway,
        flattenY,
        archDrop,
        droopBias,
        widthScale: frondWidthScale,
      });
    }
  }

  if (isPalmUmbrella) {
    // Lush apical crown plume emerging from trunk apex above the arms.
    addFoliageRosette(ctx, {
      center: trunk.tipPos,
      axis: v3(0, 1, 0),
      groupId: 999,
      count: 16,
      spreadRadius: species.shape.leafSizeM * 0.35,
      leafScale: 0.92,
      sway: trunk.tipSway,
      flattenY: 0.65,
      archDrop: 0.34,
      droopBias: 0.1,
    });
  }
}

/** Reduce rings cleanly for LOD 1 coarse bark geometry while preserving subterranean skirt and trunk curve. */
function thinRingsForLod1(rings: readonly TubeRing[]): TubeRing[] {
  if (rings[0] && rings[0].pos.y < -1e-4) {
    if (rings.length <= 4) return [...rings];
    const midIdx = 1 + Math.floor((rings.length - 2) / 2);
    return [
      rings[0] as TubeRing,
      rings[1] as TubeRing,
      rings[midIdx] as TubeRing,
      rings[rings.length - 1] as TubeRing,
    ];
  }
  if (rings.length <= 3) return [...rings];
  const midIdx = Math.floor((rings.length - 1) / 2);
  return [rings[0] as TubeRing, rings[midIdx] as TubeRing, rings[rings.length - 1] as TubeRing];
}

function sanitizePlantShape(shape: TreeSpecies['shape']): TreeSpecies['shape'] {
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

/**
 * Generate a deterministic multi-LOD tree mesh from species traits, species index, ring seed, and variant.
 */
export function growTree(
  species: PlantSpecies,
  speciesIndex: number,
  ringSeed: bigint,
  variant: number,
): TreeMesh {
  if (!species || typeof species !== 'object') {
    throw new RangeError('growTree: species must be an object');
  }
  if (species.kind !== 'tree') {
    throw new Error(`growTree expected kind === 'tree', received ${species.kind} (${species.id})`);
  }
  if (typeof ringSeed !== 'bigint') {
    throw new RangeError(`growTree ringSeed must be a bigint, got ${typeof ringSeed}`);
  }
  if (!Number.isInteger(variant) || variant < 0 || variant >= TREE_VARIANTS) {
    throw new RangeError(`growTree variant must be 0..${TREE_VARIANTS - 1}, got ${variant}`);
  }
  if (!Number.isInteger(speciesIndex) || speciesIndex < 0) {
    throw new RangeError(`growTree speciesIndex must be >= 0, got ${speciesIndex}`);
  }
  if (!Array.isArray(species.heightM) || species.heightM.length < 2) {
    throw new RangeError('growTree heightM must be a [min, max] tuple');
  }

  const [minH, maxH] = species.heightM;
  if (!Number.isFinite(minH) || !Number.isFinite(maxH) || minH <= 0 || maxH <= 0 || maxH < minH) {
    throw new RangeError(
      `growTree heightM must be finite positive [min, max], got [${minH}, ${maxH}]`,
    );
  }

  const safeSpecies: TreeSpecies = {
    ...species,
    shape: sanitizePlantShape(species.shape),
  };
  const seed = deriveSeed(ringSeed, 'tree', speciesIndex, variant);
  const rng = new Pcg32(seed);
  const targetHeightM = maxH > minH ? lerp(minH, maxH, 0.08 + 0.84 * rng.nextFloat()) : minH;

  const ctx: BuildContext = {
    species: safeSpecies,
    rng,
    targetHeightM,
    branches: [],
    leafSites: [],
    nextBranchId: 1,
  };

  const { crown, leaf } = safeSpecies.shape;
  const isExcurrent =
    crown === 'cone' || crown === 'column' || (crown === 'weeping' && leaf === 'needle');
  if (isExcurrent) {
    growExcurrentTree(ctx);
  } else {
    growDecurrentTree(ctx);
  }

  const builder = new MeshBuilder(4096, 16384);
  const minLeafY =
    crown === 'weeping' && leaf === 'frond' ? targetHeightM * 0.16 : targetHeightM * 0.05;

  // --- LOD 0: full branch hierarchy + detailed leaf clusters ---
  for (let i = 0; i < ctx.branches.length; i++) {
    const b = ctx.branches[i] as SkeletonBranch;
    builder.emitTube(b.rings, b.radialSidesLod0, b.closeTip);
  }
  emitFoliageSites(
    builder,
    leaf,
    ctx.leafSites,
    rng,
    { minY: minLeafY, maxY: Number.POSITIVE_INFINITY, maxR: Number.POSITIVE_INFINITY },
    false,
  );
  const lod0Count = builder.iCount;

  // LOD 0 is the tree: it alone sets heightM and radiusM. The larger merged LOD 1 clusters
  // are held just inside its bounding cylinder, so the outline does not grow at a distance.
  const lod0Bounds = builder.bounds();
  const lod1MaxY = lod0Bounds.maxY * (1 - 1e-6);
  const lod1MaxR = lod0Bounds.maxR * (1 - 1e-6);

  // --- LOD 1: drop last branch level & merge leaves into ~1/4 as many larger clusters ---
  const lod1FirstVertex = builder.vCount;
  const maxKeptLevel = Math.max(0, safeSpecies.shape.levels - 2);
  for (let i = 0; i < ctx.branches.length; i++) {
    const b = ctx.branches[i] as SkeletonBranch;
    if (b.level <= maxKeptLevel) {
      builder.emitTube(thinRingsForLod1(b.rings), b.radialSidesLod1, b.closeTip);
    }
  }
  builder.clampFrom(lod1FirstVertex, lod1MaxY, lod1MaxR);
  const batchSize = ctx.leafSites.length > 180 ? 5 : 4;
  const mergedSites = mergeLeafSitesForLod1(ctx.leafSites, batchSize, leaf);
  emitFoliageSites(
    builder,
    leaf,
    mergedSites,
    rng,
    { minY: minLeafY, maxY: lod1MaxY, maxR: lod1MaxR },
    true,
  );
  const lod1Count = builder.iCount - lod0Count;

  const { positions, normals, attrs, indices, heightM, radiusM } = builder.finalize(targetHeightM);

  return {
    species: speciesIndex,
    variant,
    positions,
    normals,
    attrs,
    indices,
    lods: [
      { first: 0, count: lod0Count },
      { first: lod0Count, count: lod1Count },
    ],
    heightM,
    radiusM,
  };
}
