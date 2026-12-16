// Decurrent / forking broadleaf, parasol, and weeping growth (`round`, `umbrella`, `mirror-willow`).
import { clamp, dcos, dsin, dsqrt, lerp } from '@arcward/detmath';
import { DEG_TO_RAD, norm3, orthonormalFrame, TWO_PI, v3 } from './geom.ts';
import {
  addFoliageRosette,
  type BuildContext,
  buildCurvedBranch,
  type SkeletonBranch,
  sampleAlongBranch,
  targetClusterBudget,
} from './grow-types.ts';

/**
 * Decurrent / forking broadleaf, parasol, and weeping trees (`round`, `umbrella`, `mirror-willow`).
 */
export function growDecurrentTree(ctx: BuildContext): void {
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
