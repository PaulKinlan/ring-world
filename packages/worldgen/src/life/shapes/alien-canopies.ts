// Procedural 5-archetype alien canopy mesh generator using pure @arcward/detmath + @arcward/rng
// (Design 72 §4.1, #5673). Strictly bounded to <= 1,400 LOD0 tris and <= 320 LOD1 tris.
import type { PlantLeaf, TreeSpecies } from '@arcward/content';
import { type Seed, TREE_VARIANTS, type TreeMesh } from '@arcward/core';
import { clamp, dcos, dpow, dsin, dsqrt, lerp } from '@arcward/detmath';
import { Pcg32 } from '@arcward/rng';
import type { AlienCanopyArchetype, FloraGrammar } from '../tree-of-life/flora-grammar.ts';
import {
  emitFoliageSites,
  frondCardIndexFor,
  type LeafSite,
  mergeLeafSitesForLod1,
} from './foliage.ts';
import {
  DEG_TO_RAD,
  MeshBuilder,
  norm3,
  orthonormalFrame,
  type TubeRing,
  TWO_PI,
  type Vec3,
  v3,
} from './geom.ts';
import {
  buildSubterraneanRootSkirt,
  rootFlutePhase,
  sampleRingsAboveGround,
  thinRingsForLod1WithSkirt,
} from './root-skirt.ts';

interface AlienBranch {
  readonly rings: readonly TubeRing[];
  readonly sidesLod0: number;
  readonly sidesLod1: number;
  readonly closeTip: boolean;
  readonly keepInLod1: boolean;
}

interface AlienBuildCtx {
  readonly rng: Pcg32;
  readonly grammar: FloraGrammar;
  readonly h: number;
  readonly frondCardIndex: number;
  readonly branches: AlienBranch[];
  readonly leafSites: LeafSite[];
  nextId: number;
}

interface StemOpts {
  flareBase?: boolean;
  fluteLobes?: number;
  fluteAmp?: number;
  twistRadPerM?: number;
  swayBoost?: number;
  closeTip?: boolean;
}

/** `[archDrop, flattenY, widthScale]` compact foliage styling tuple. */
type LeafStyle = readonly [number, number, number];

const UP = v3(0, 1, 0);
const ORIGIN = v3(0, 0, 0);

function radialPos(origin: Vec3, az: number, rad: number, dy: number): Vec3 {
  return v3(origin.x + dcos(az) * rad, origin.y + dy, origin.z + dsin(az) * rad);
}

function swayFor(y: number, rHoriz: number, heightM: number, boost: number): number {
  const hFrac = clamp(y / Math.max(0.5, heightM), 0, 1);
  const rFrac = clamp(rHoriz / Math.max(0.5, heightM * 0.65), 0, 1);
  return clamp(dpow(hFrac, 1.25) * 0.52 + rFrac * 0.24 + boost, 0, 0.94);
}

function addBranch(
  ctx: AlienBuildCtx,
  points: readonly Vec3[],
  r0: number,
  r1: number,
  sidesLod0: number,
  sidesLod1: number,
  keepInLod1: boolean,
  opts: StemOpts = {},
): readonly TubeRing[] {
  const id = ctx.nextId++;
  const rings: TubeRing[] = [];
  const start = points[0] as Vec3;
  const last = points[points.length - 1] as Vec3;
  const second = points[1] ?? start;
  const firstDir = norm3(v3(second.x - start.x, second.y - start.y, second.z - start.z));
  let frame = orthonormalFrame(firstDir);
  const dx = last.x - start.x;
  const dz = last.z - start.z;
  const horiz = dsqrt(dx * dx + dz * dz);
  const slope = (r0 - r1) / Math.max(0.1, Math.abs(last.y - start.y) + 0.5 * horiz);
  const baseFlute = rootFlutePhase(r0, firstDir, id);
  const twist = opts.twistRadPerM ?? 0;

  if (opts.flareBase) {
    rings.push(buildSubterraneanRootSkirt(start, frame, r0, slope, baseFlute));
  }

  for (let i = 0; i < points.length; i++) {
    const p = points[i] as Vec3;
    const prev = i > 0 ? (points[i - 1] as Vec3) : p;
    const next = i + 1 < points.length ? (points[i + 1] as Vec3) : p;
    frame = orthonormalFrame(norm3(v3(next.x - prev.x, next.y - prev.y, next.z - prev.z)), frame.u);
    const t = i / Math.max(1, points.length - 1);
    const isBase = Boolean(opts.flareBase && i === 0);
    const baseR = lerp(r0, r1, dpow(t, 0.85));
    const radius = Math.max(0.014, isBase ? baseR * 1.32 : baseR);
    const sway = isBase
      ? 0
      : swayFor(p.y, dsqrt(p.x * p.x + p.z * p.z), ctx.h, opts.swayBoost ?? 0);
    const fluteAmp = isBase ? 0.22 : (opts.fluteAmp ?? 0);
    const flutePhase = baseFlute + twist * Math.max(0, p.y);
    rings.push({
      pos: p,
      dir: frame.dir,
      u: frame.u,
      v: frame.v,
      radius,
      slope,
      sway,
      lockGround: isBase,
      ...(fluteAmp > 0 ? { fluteLobes: opts.fluteLobes ?? 5, fluteAmp, flutePhase } : {}),
    });
  }

  ctx.branches.push({ rings, sidesLod0, sidesLod1, closeTip: opts.closeTip ?? true, keepInLod1 });
  return rings;
}

function pushLeaf(
  ctx: AlienBuildCtx,
  pos: Vec3,
  dir: Vec3,
  radius: number,
  sway: number,
  groupId: number,
  style: LeafStyle,
  upHint: Vec3 = UP,
): void {
  ctx.leafSites.push({
    pos,
    dir: norm3(dir),
    upHint: norm3(upHint),
    radius: Math.max(0.18, radius),
    sway: clamp(sway, 0.1, 0.98),
    groupId,
    archDrop: style[0],
    flattenY: style[1],
    widthScale: style[2],
    frondCardIndex: ctx.frondCardIndex,
  });
}

function buildRibbedDome(ctx: AlienBuildCtx): PlantLeaf {
  const { rng, grammar, h } = ctx;
  const aspect = clamp(grammar.canopyAspectRatio, 0.9, 1.8);
  const trunkTopY = h * rng.range(0.38, 0.48);
  const baseR = h * rng.range(0.048, 0.062);
  const lx = rng.range(-0.04, 0.04) * h;
  const lz = rng.range(-0.04, 0.04) * h;
  const trunkPts = [0, 1, 2, 3].map((i) => v3((lx * i) / 3, (trunkTopY * i) / 3, (lz * i) / 3));
  const trunkRings = addBranch(ctx, trunkPts, baseR, baseR * 0.56, 6, 4, true, {
    flareBase: true,
    fluteLobes: 6,
    fluteAmp: 0.18,
    twistRadPerM: grammar.trunkTwistRadPerM,
    closeTip: false,
  });

  const fork = sampleRingsAboveGround(trunkRings, 0.96);
  const ribCount = 5;
  const domeSpan = h * 0.44 * aspect;
  const baseSpin = rng.nextFloat() * TWO_PI;
  const style: LeafStyle = [0.18, 0.48, 1.15];

  for (let r = 0; r < ribCount; r++) {
    const az = baseSpin + (r / ribCount) * TWO_PI + rng.range(-0.18, 0.18);
    const ribSpan = domeSpan * rng.range(0.86, 1.12);
    const ribPts = [0, 1, 2, 3, 4].map((s) => {
      const u = s / 4;
      return radialPos(
        fork.pos,
        az,
        ribSpan * dsin(u * Math.PI * 0.62),
        lerp(0, h * 0.94 - fork.pos.y, dpow(u, 0.72)),
      );
    });
    const ribRings = addBranch(ctx, ribPts, baseR * 0.44, baseR * 0.11, 5, 3, r < 3, {
      swayBoost: 0.1,
    });
    const leafR = h * 0.145 * clamp(aspect * 0.72, 0.7, 1.2);
    const dir = v3(dcos(az) * 0.8, 0.45, dsin(az) * 0.8);
    const up = v3(dcos(az) * 0.2, 0.96, dsin(az) * 0.2);

    for (let k = 0; k < 6; k++) {
      const sample = sampleRingsAboveGround(ribRings, lerp(0.32, 0.98, k / 5));
      const sideAng = az + (k % 2 === 0 ? 0.55 : -0.55);
      const pos = radialPos(
        sample.pos,
        sideAng,
        h * 0.06 * rng.range(0.5, 1.2),
        h * 0.03 * rng.range(0.2, 1.0),
      );
      pushLeaf(ctx, pos, dir, leafR * rng.range(0.82, 1.15), sample.sway + 0.12, r + 1, style, up);
    }
  }

  for (let c = 0; c < 6; c++) {
    const az = baseSpin + (c / 6) * TWO_PI;
    const pos = radialPos(fork.pos, az, domeSpan * 0.24, h * 0.91 - fork.pos.y);
    pushLeaf(
      ctx,
      pos,
      v3(dcos(az) * 0.6, 0.78, dsin(az) * 0.6),
      h * 0.15,
      0.66,
      ribCount + 1,
      [0.12, 0.42, 1.2],
    );
  }
  return 'card';
}

function buildSpiralSpire(ctx: AlienBuildCtx): PlantLeaf {
  const { rng, grammar, h } = ctx;
  const baseR = h * rng.range(0.032, 0.044);
  const twist = Math.max(0.25, grammar.trunkTwistRadPerM);
  const baseSpin = rng.nextFloat() * TWO_PI;

  const trunkPts = [0, 1, 2, 3, 4, 5].map((i) => {
    const t = i / 5;
    const y = h * 0.94 * t;
    return radialPos(ORIGIN, baseSpin + y * twist, h * 0.022 * dsin(t * Math.PI), y);
  });
  const trunkRings = addBranch(ctx, trunkPts, baseR, baseR * 0.1, 6, 4, true, {
    flareBase: true,
    fluteLobes: 5,
    fluteAmp: 0.16,
    twistRadPerM: twist,
  });

  const boughCount = 12;
  const phylRad = grammar.phyllotaxisDeg * DEG_TO_RAD;
  const maxSpan = h * clamp(grammar.canopyAspectRatio, 0.3, 0.75) * 0.56;
  const style: LeafStyle = [0.1, 0.72, 0.95];

  for (let b = 0; b < boughCount; b++) {
    const u = b / (boughCount - 1);
    const attach = sampleRingsAboveGround(trunkRings, lerp(0.2, 0.9, u));
    const az = baseSpin + b * phylRad;
    const len = maxSpan * lerp(1.0, 0.22, dpow(u, 0.9)) * rng.range(0.86, 1.14);
    const lift = lerp(0.18, 0.62, u);
    const pts: Vec3[] = [
      attach.pos,
      radialPos(attach.pos, az, len * 0.55, len * lift * 0.35),
      radialPos(attach.pos, az, len, len * lift),
    ];
    const rings = addBranch(
      ctx,
      pts,
      Math.max(0.02, attach.radius * 0.68),
      0.018,
      4,
      3,
      b % 3 === 0,
      { swayBoost: 0.12 },
    );
    const dir = v3(dcos(az) * 0.85, lift + 0.25, dsin(az) * 0.85);
    for (let k = 0; k < 3; k++) {
      const s = sampleRingsAboveGround(rings, lerp(0.45, 1.0, k / 2));
      pushLeaf(ctx, s.pos, dir, h * 0.088 * lerp(1.0, 0.55, u), s.sway + 0.12, b + 1, style);
    }
  }

  const tip = sampleRingsAboveGround(trunkRings, 1.0);
  for (let k = 0; k < 4; k++) {
    const az = baseSpin + (k / 4) * TWO_PI;
    pushLeaf(
      ctx,
      radialPos(tip.pos, az, h * 0.03, 0),
      v3(dcos(az) * 0.35, 0.94, dsin(az) * 0.35),
      h * 0.072,
      0.84,
      boughCount + 1,
      [0.06, 0.8, 0.85],
    );
  }
  return 'needle';
}

function buildLanternBough(ctx: AlienBuildCtx): PlantLeaf {
  const { rng, grammar, h } = ctx;
  const baseR = h * rng.range(0.042, 0.056);
  const cx = rng.range(-0.09, 0.09) * h;
  const cz = rng.range(-0.09, 0.09) * h;
  const trunkPts: Vec3[] = [
    ORIGIN,
    v3(cx * 0.35, h * 0.22, cz * 0.35),
    v3(cx * 0.9, h * 0.44, cz * 0.75),
    v3(cx * 0.65, h * 0.62, cz * 0.95),
  ];
  const trunkRings = addBranch(ctx, trunkPts, baseR, baseR * 0.46, 6, 4, true, {
    flareBase: true,
    fluteLobes: 4,
    fluteAmp: 0.15,
    twistRadPerM: grammar.trunkTwistRadPerM,
  });

  const boughCount = 4;
  const baseSpin = rng.nextFloat() * TWO_PI;
  const reachBase = h * clamp(grammar.canopyAspectRatio, 0.85, 1.65) * 0.42;
  const style: LeafStyle = [0.58, 0.85, 0.78];

  for (let b = 0; b < boughCount; b++) {
    const attach = sampleRingsAboveGround(trunkRings, lerp(0.68, 0.98, b / (boughCount - 1)));
    const az = baseSpin + (b / boughCount) * TWO_PI + rng.range(-0.28, 0.28);
    const reach = reachBase * rng.range(0.84, 1.18);
    const pts: Vec3[] = [
      attach.pos,
      radialPos(attach.pos, az, reach * 0.32, h * 0.14),
      radialPos(attach.pos, az, reach * 0.68, h * 0.24),
      radialPos(attach.pos, az, reach * 0.94, h * 0.2),
      radialPos(attach.pos, az, reach * 1.04, h * 0.11),
    ];
    const bRings = addBranch(ctx, pts, baseR * 0.42, baseR * 0.1, 5, 3, b < 3, { swayBoost: 0.14 });

    for (let pIdx = 0; pIdx < 2; pIdx++) {
      const s = sampleRingsAboveGround(bRings, pIdx === 0 ? 0.66 : 0.94);
      const drop = h * rng.range(0.11, 0.17);
      const podPts: Vec3[] = [
        s.pos,
        radialPos(s.pos, az, h * 0.015, Math.max(h * 0.16, s.pos.y - drop * 0.55) - s.pos.y),
        radialPos(s.pos, az, h * 0.01, Math.max(h * 0.12, s.pos.y - drop) - s.pos.y),
      ];
      addBranch(ctx, podPts, 0.0032 * h, 0.0055 * h, 4, 3, false, { swayBoost: 0.26 });
    }

    for (let k = 0; k < 7; k++) {
      const s = sampleRingsAboveGround(bRings, lerp(0.38, 1.0, k / 6));
      const ang = az + (k % 2 === 0 ? 0.52 : -0.52);
      pushLeaf(
        ctx,
        radialPos(s.pos, ang, h * 0.03, h * 0.02),
        v3(dcos(ang) * 0.72, -0.25, dsin(ang) * 0.72),
        h * 0.105 * rng.range(0.85, 1.18),
        s.sway + 0.15,
        b + 1,
        style,
      );
    }
  }
  return 'frond';
}

function buildTerracedFungalShelf(ctx: AlienBuildCtx): PlantLeaf {
  const { rng, grammar, h } = ctx;
  const baseR = h * rng.range(0.064, 0.082);
  const lx = rng.range(-0.035, 0.035) * h;
  const lz = rng.range(-0.035, 0.035) * h;
  const pillarPts = [0, 1, 2, 3, 4].map((i) => v3((lx * i) / 4, (h * 0.88 * i) / 4, (lz * i) / 4));
  const pillarRings = addBranch(ctx, pillarPts, baseR, baseR * 0.54, 7, 5, true, {
    flareBase: true,
    fluteLobes: 6,
    fluteAmp: 0.16,
    twistRadPerM: grammar.trunkTwistRadPerM,
  });

  const shelfCount = 6;
  const baseSpin = rng.nextFloat() * TWO_PI;
  const phylRad = grammar.phyllotaxisDeg * DEG_TO_RAD;
  const shelfSpan = h * clamp(grammar.canopyAspectRatio, 0.75, 1.6) * 0.34;
  const style: LeafStyle = [0.04, 0.24, 1.25];

  for (let sIdx = 0; sIdx < shelfCount; sIdx++) {
    const u = sIdx / (shelfCount - 1);
    const attach = sampleRingsAboveGround(pillarRings, lerp(0.24, 0.94, u));
    const az = baseSpin + sIdx * phylRad;
    const span = shelfSpan * lerp(1.12, 0.68, u) * rng.range(0.88, 1.12);
    const ribPts: Vec3[] = [
      attach.pos,
      radialPos(attach.pos, az, span * 0.55, h * 0.02),
      radialPos(attach.pos, az, span, h * 0.03),
    ];
    addBranch(ctx, ribPts, baseR * 0.38, baseR * 0.14, 5, 3, sIdx < 4, { swayBoost: 0.05 });

    for (let k = 0; k < 7; k++) {
      const fanFrac = (k / 6) * 2 - 1;
      const fanAng = az + fanFrac * 0.92;
      const rad = span * lerp(0.55, 1.05, 1 - Math.abs(fanFrac) * 0.35);
      pushLeaf(
        ctx,
        radialPos(attach.pos, fanAng, rad, h * 0.035),
        v3(dcos(fanAng), 0.12, dsin(fanAng)),
        span * 0.42 * rng.range(0.88, 1.12),
        attach.sway + 0.06,
        sIdx + 1,
        style,
      );
    }
  }

  const top = sampleRingsAboveGround(pillarRings, 1.0);
  for (let k = 0; k < 6; k++) {
    const az = baseSpin + (k / 6) * TWO_PI;
    pushLeaf(
      ctx,
      radialPos(top.pos, az, shelfSpan * 0.42, h * 0.04),
      v3(dcos(az) * 0.85, 0.22, dsin(az) * 0.85),
      shelfSpan * 0.46,
      0.52,
      shelfCount + 1,
      style,
    );
  }
  return 'card';
}

function buildCrystalReedCluster(ctx: AlienBuildCtx): PlantLeaf {
  const { rng, grammar, h } = ctx;
  const stalkCount = 5;
  const baseSpin = rng.nextFloat() * TWO_PI;
  const spreadScale = clamp(grammar.canopyAspectRatio, 0.4, 1.0);
  const stalkR = h * rng.range(0.018, 0.025);
  const style: LeafStyle = [0.22, 0.7, 0.92];

  for (let s = 0; s < stalkCount; s++) {
    const az = baseSpin + (s / stalkCount) * TWO_PI + rng.range(-0.22, 0.22);
    const baseOffset = h * 0.032 * rng.range(0.5, 1.2);
    const splay = h * 0.14 * spreadScale * rng.range(0.75, 1.2);
    const stalkH = h * rng.range(0.68, 0.86);
    const stalkPts = [0, 1, 2, 3].map((i) => {
      const t = i / 3;
      return radialPos(ORIGIN, az, baseOffset + splay * dpow(t, 1.15), stalkH * t);
    });
    const stalkRings = addBranch(ctx, stalkPts, stalkR, stalkR * 0.48, 5, 3, s < 3, {
      flareBase: true,
      fluteLobes: 4,
      fluteAmp: 0.1,
    });

    const forkBase = sampleRingsAboveGround(stalkRings, 0.88);
    for (let f = 0; f < 2; f++) {
      const fAng = az + (f === 0 ? 0.62 : -0.62) + rng.range(-0.12, 0.12);
      const fLen = h * rng.range(0.16, 0.24);
      const fRad = fLen * 0.56;
      const forkPts: Vec3[] = [
        forkBase.pos,
        radialPos(forkBase.pos, fAng, fRad * 0.5, fLen * 0.45),
        radialPos(forkBase.pos, fAng, fRad, fLen * 0.88),
      ];
      const fRings = addBranch(ctx, forkPts, stalkR * 0.5, stalkR * 0.22, 4, 3, false, {
        swayBoost: 0.18,
      });
      const tip = sampleRingsAboveGround(fRings, 1.0);
      for (let tIdx = 0; tIdx < 3; tIdx++) {
        const fanAng = fAng + (tIdx - 1) * 0.68;
        pushLeaf(
          ctx,
          tip.pos,
          v3(dcos(fanAng) * 0.72, 0.68, dsin(fanAng) * 0.72),
          h * 0.092 * rng.range(0.85, 1.15),
          tip.sway + 0.14,
          s + 1,
          style,
        );
      }
    }
  }
  return 'frond';
}

function buildArchetype(archetype: AlienCanopyArchetype, ctx: AlienBuildCtx): PlantLeaf {
  switch (archetype) {
    case 'ribbed-dome':
      return buildRibbedDome(ctx);
    case 'spiral-spire':
      return buildSpiralSpire(ctx);
    case 'lantern-bough':
      return buildLanternBough(ctx);
    case 'terraced-fungal-shelf':
      return buildTerracedFungalShelf(ctx);
    case 'crystal-reed-cluster':
      return buildCrystalReedCluster(ctx);
  }
}

/**
 * Synthesizes a deterministic 2-LOD `@arcward/core` `TreeMesh` for one of the 5 alien canopy
 * archetypes (`ribbed-dome`, `spiral-spire`, `lantern-bough`, `terraced-fungal-shelf`,
 * `crystal-reed-cluster`), strictly bounded to `<= 1,400` LOD0 tris and `<= 320` LOD1 tris with a
 * grounded subterranean root skirt.
 */
export function growAlienCanopyMesh(
  species: TreeSpecies,
  grammar: FloraGrammar,
  variant: number,
  seed: Seed,
  speciesIndex = 0,
): TreeMesh {
  if (!species || typeof species !== 'object' || species.kind !== 'tree') {
    throw new RangeError('growAlienCanopyMesh: species must be a TreeSpecies');
  }
  if (!grammar || typeof grammar !== 'object') {
    throw new RangeError('growAlienCanopyMesh: grammar must be a FloraGrammar object');
  }
  if (!Number.isInteger(variant) || variant < 0 || variant >= TREE_VARIANTS) {
    throw new RangeError(
      `growAlienCanopyMesh: variant must be an integer in 0..${TREE_VARIANTS - 1}, got ${variant}`,
    );
  }
  if (typeof seed !== 'bigint') {
    throw new RangeError(`growAlienCanopyMesh: seed must be a bigint, got ${typeof seed}`);
  }
  const [minH, maxH] = species.heightM;
  if (!Number.isFinite(minH) || !Number.isFinite(maxH) || minH <= 0 || maxH < minH) {
    throw new RangeError(
      `growAlienCanopyMesh: heightM must be finite positive [min, max], got [${minH}, ${maxH}]`,
    );
  }

  const rng = new Pcg32(seed);
  const targetHeightM = maxH > minH ? lerp(minH, maxH, 0.1 + 0.8 * rng.nextFloat()) : minH;
  const ctx: AlienBuildCtx = {
    rng,
    grammar,
    h: targetHeightM,
    frondCardIndex: frondCardIndexFor(grammar.frondCardId),
    branches: [],
    leafSites: [],
    nextId: 1,
  };

  const leafKind = buildArchetype(grammar.archetype, ctx);
  const builder = new MeshBuilder(1024, 4608);
  const minLeafY = targetHeightM * 0.08;

  for (let i = 0; i < ctx.branches.length; i++) {
    const b = ctx.branches[i] as AlienBranch;
    builder.emitTube(b.rings, b.sidesLod0, b.closeTip);
  }
  emitFoliageSites(
    builder,
    leafKind,
    ctx.leafSites,
    rng,
    { minY: minLeafY, maxY: Number.POSITIVE_INFINITY, maxR: Number.POSITIVE_INFINITY },
    false,
  );
  const lod0Count = builder.iCount;

  const lod0Bounds = builder.bounds();
  const lod1MaxY = lod0Bounds.maxY * (1 - 1e-6);
  const lod1MaxR = lod0Bounds.maxR * (1 - 1e-6);

  const lod1FirstVertex = builder.vCount;
  for (let i = 0; i < ctx.branches.length; i++) {
    const b = ctx.branches[i] as AlienBranch;
    if (b.keepInLod1) {
      builder.emitTube(thinRingsForLod1WithSkirt(b.rings), b.sidesLod1, b.closeTip);
    }
  }
  builder.clampFrom(lod1FirstVertex, lod1MaxY, lod1MaxR);
  const mergedSites = mergeLeafSitesForLod1(ctx.leafSites, 3, leafKind);
  emitFoliageSites(
    builder,
    leafKind,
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
