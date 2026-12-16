// Excurrent monopodial growth (`cone`, `column`, and needle `weeping` conifers such as `frost-larch`).
import { dcos, dpow, dsin, lerp } from '@arcward/detmath';
import { cross3, DEG_TO_RAD, norm3, rotateAroundAxis, TWO_PI, v3 } from './geom.ts';
import {
  addFoliageRosette,
  type BuildContext,
  buildCurvedBranch,
  type SkeletonBranch,
  sampleAlongBranch,
  targetClusterBudget,
} from './grow-types.ts';

/**
 * Excurrent monopodial growth: `cone`, `column`, and `weeping` alpine conifers (`frost-larch`).
 */
export function growExcurrentTree(ctx: BuildContext): void {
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
