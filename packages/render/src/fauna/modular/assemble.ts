// Deterministic 3-LOD modular fauna mesh assembler driven by `MorphologyGenome` (`#5675`).
// Compiles exact `FAUNA_VERTEX_FLOATS = 12` (48 B) interleaved buffers across LOD0/LOD1/LOD2
// in <= 1.2 ms per species with outward CW winding, grounded feet, and Wave 39 UV layout.
import {
  FAUNA_LOD_COUNT,
  FAUNA_PLAN_ID,
  FAUNA_VERTEX_BYTES,
  FAUNA_VERTEX_FLOATS,
  type FaunaBodyPlan,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type MorphologyGenome,
} from '../types.ts';
import { buildBodySpine, type LodBudget } from './parts-body.ts';
import { buildHeadAndSensors } from './parts-head.ts';
import { buildLimbsAndFoils } from './parts-limbs.ts';
import { clamp, SplineMeshBuilder } from './spline-kit.ts';

/** Per-LOD triangle count envelopes specified in Design 72 §3.2 / `#5675`. */
export const MODULAR_FAUNA_LOD_TRI_LIMITS = [
  { min: 900, max: 2600 },
  { min: 300, max: 550 },
  { min: 110, max: 190 },
] as const;

export interface ModularFaunaBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Compiled 3-LOD species mesh matching `FaunaPlanOverrideMesh` layout (`48 B` vertex stride). */
export interface ModularFaunaMesh {
  readonly genomeHash: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly planId: number;
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
  readonly triCounts: readonly [number, number, number];
  readonly bounds: ModularFaunaBounds;
  readonly vertexBytes: number;
}

/** Closed-form estimate of non-torso triangles for adaptive torso tessellation budgeting. */
function estimateAppendageTris(
  genome: MorphologyGenome,
  spec: Omit<LodBudget, 'torsoSides' | 'torsoSubdiv' | 'torsoDomeRings' | 'torsoStationCount'>,
): number {
  const {
    bodyPlan,
    spineProfile,
    limbTopology,
    wingOrFin,
    headProfile,
    dorsalOrnament,
    surfaceMaterial,
  } = genome;
  let tris = 0;

  const ground = bodyPlan === 'grazer' || bodyPlan === 'burrower';
  const native = ground || bodyPlan === 'glider';
  const compact = native && spec.lod === 2;
  // Keep a two-ring neck even in the distant silhouette.
  const neckLen = clamp(
    headProfile.neckRatio * 0.52 + clamp(spineProfile.stationLengths[0], 0.08, 0.3) * 0.18,
    0.05,
    0.28,
  );
  if (compact) tris += 12;
  else if (native || (neckLen >= 0.08 && spec.lod < 2)) {
    const neckStations = spec.lod === 0 ? 5 : 3;
    tris += 2 * Math.max(6, Math.floor((spec.lod === 0 ? 14 : 8) * 0.7)) * neckStations;
  }

  // Tail loft + tail tip.
  const rich = spec.lod === 0 && spec.tailSubdiv >= 3;
  const tailCtrl = spec.lod === 2 ? 2 : 4;
  const club =
    bodyPlan === 'burrower' && spineProfile.tailTipKind === 'club' && !spec.includeTailTip;
  const tailDome = spec.lod === 0 || (club && limbTopology.limbPairs < 4) ? 1 : 0;
  tris += 2 * spec.tailSides * ((tailCtrl - 1) * spec.tailSubdiv + 1 + tailDome);
  if ((bodyPlan === 'glider' && spineProfile.tailTipKind === 'plume') || club) {
    tris += 2 * spec.tailSides * spec.tailSubdiv;
  } else if (spec.includeTailTip) {
    const cSegs = spec.lod === 0 ? 4 : 2;
    const flukeSt = spec.lod === 0 ? 3 : 2;
    if (spineProfile.tailTipKind === 'fluke') tris += 2 * (4 * cSegs * flukeSt);
    else if (spineProfile.tailTipKind === 'plume')
      tris += (spec.lod === 0 ? 3 : 1) * (spec.lod === 0 ? 36 : 16);
    else if (spineProfile.tailTipKind === 'club') tris += 2 * (spec.lod === 0 ? 10 * 5 : 5 * 2);
    else if (spineProfile.tailTipKind === 'bifurcated') {
      const bSides = spec.lod === 0 ? (rich ? 7 : 6) : Math.max(4, spec.tailSides - 1);
      const bRings = 2 * (rich ? 2 : 1) + 1 + (spec.lod === 0 ? 1 : 0);
      tris += 2 * (2 * bSides * bRings);
    }
  }

  // Dorsal ornaments.
  if (dorsalOrnament.kind !== 'none' && spec.maxOrnaments > 0) {
    const cnt = Math.min(Math.max(1, dorsalOrnament.segmentCount), spec.maxOrnaments);
    if (dorsalOrnament.kind === 'sail-fin') tris += 4 * (spec.lod === 0 ? 5 * 3 : 2 * 2);
    else if (dorsalOrnament.kind === 'sensor-mast')
      tris += 2 * (spec.lod === 0 ? 8 * 3 : 4 * 2) + 2 * (spec.lod === 0 ? 8 * 3 : 4 * 2);
    else if (dorsalOrnament.kind === 'shell-carapace')
      tris += cnt * (2 * (spec.lod === 0 ? 10 * 3 : 5 * 2));
    else tris += cnt * (spec.lod === 0 ? (cnt <= 5 ? 36 : 24) : 16);
  }

  // Flank bioluminescent sacs.
  if (surfaceMaterial.biolumIntensity > 0.12 && spec.maxBiolumNodes > 0) {
    const pairs = Math.max(1, Math.min(3, Math.floor(spec.maxBiolumNodes / 2)));
    const bU = spec.lod === 0 ? (rich ? 7 : 6) : 4;
    const bV = rich ? 4 : 3;
    tris += pairs * 2 * (2 * bU * (bV - 1));
  }

  // Limbs.
  const pairs = Math.min(limbTopology.limbPairs, spec.maxLimbPairs);
  if (pairs > 0) {
    if (limbTopology.legStance === 'fin') {
      const fSt = spec.lod === 0 ? 3 : 2;
      tris += pairs * 2 * (4 * Math.max(2, spec.wingChordSegs - 1) * fSt);
    } else if (ground) {
      const rings = spec.lod === 2 ? (pairs <= 2 ? 3 : 2) : 4;
      tris += pairs * 4 * spec.limbSides * ((rings - 1) * spec.limbSubdiv + 1);
      if (spec.lod === 0) tris += bodyPlan === 'grazer' ? pairs * 2 * 40 : 2 * 80;
    } else {
      const legCtrl = spec.lod === 2 ? 2 : spec.lod === 1 ? 3 : 4;
      const legDome = spec.lod === 0 ? 1 : 0;
      const perLeg = 2 * spec.limbSides * ((legCtrl - 1) * spec.limbSubdiv + 1 + legDome);
      const hoverEmissive = limbTopology.legStance === 'hover-strut' && spec.lod === 0 ? 48 : 0;
      tris += pairs * 2 * (perLeg + hoverEmissive);
    }
  }

  // Wings / fins / ring-thruster.
  if (wingOrFin.kind === 'ring-thruster') {
    tris += 2 * spec.ringMajorSegs * spec.ringMinorSegs + (spec.lod === 0 ? 4 * 48 : 0);
  } else if (wingOrFin.kind !== 'none') {
    const wingPairs = wingOrFin.kind === 'double-vane' && spec.includeSecondaryWings ? 2 : 1;
    const stCount = (spec.wingStations - 1) * spec.wingSpanSubdiv + 1;
    const isSail = wingOrFin.kind === 'membrane-sail' || wingOrFin.kind === 'double-vane';
    const sparTris =
      isSail && spec.lod === 0 ? 2 * (wingOrFin.kind === 'double-vane' ? 5 : 6) * (stCount + 2) : 0;
    tris += wingPairs * 2 * (4 * spec.wingChordSegs * stCount + sparTris);
  }

  // Head + facial feature + eyes + crest.
  if (bodyPlan === 'grazer' && !compact) tris += spec.lod === 0 ? 72 : 36;
  tris += 2 * spec.headSegU * (spec.headSegV - 1);
  if (headProfile.skullShape === 'beaked') {
    const bSides = compact ? 3 : Math.max(5, Math.floor(spec.headSegU * 0.6));
    const bRings = compact ? 2 : 2 * (spec.lod === 0 ? 2 : 1) + 1 + (spec.lod === 0 ? 1 : 0);
    tris += 2 * bSides * bRings;
  } else if (headProfile.skullShape === 'snouted') {
    const sSides = compact ? 3 : Math.max(6, Math.floor(spec.headSegU * 0.7));
    const sRings = (spec.lod === 0 ? 2 : 1) + 1 + (spec.lod === 0 ? 1 : 0);
    tris += 2 * sSides * sRings;
  } else if (headProfile.skullShape === 'crested' && spec.lod < 2) {
    tris += spec.lod === 0 ? 36 : 16;
  } else if (headProfile.skullShape === 'sensor-pod') {
    tris +=
      2 * (compact ? 4 : Math.max(5, spec.eyeSegU)) * (Math.max(3, spec.eyeSegV) - 1) +
      (spec.lod < 2 ? (spec.lod === 0 ? 48 : 20) : 0);
  }
  if (spec.includeEyes && headProfile.skullShape !== 'sensor-pod') {
    const eyePairs = Math.max(1, Math.min(3, Math.floor(headProfile.eyeCount / 2)));
    tris += eyePairs * 2 * (2 * spec.eyeSegU * (spec.eyeSegV - 1));
  }
  if (spec.includeCrest && headProfile.crestKind !== 'none') {
    if (compact)
      tris += 24; // two tapered three-sided stalks
    else if (headProfile.crestKind === 'frill')
      tris += (spec.lod === 0 ? 5 : 3) * (spec.lod === 0 ? (rich ? 36 : 24) : 16);
    else if (headProfile.crestKind === 'fin-ridge') tris += spec.lod === 0 ? 64 : 16;
    else if (headProfile.crestKind === 'horn-pair' || headProfile.crestKind === 'antler') {
      const hSides = spec.lod === 0 ? (rich ? 8 : 6) : 4;
      const hRings = 2 * (spec.lod === 0 ? 2 : 1) + 1 + (spec.lod === 0 ? 1 : 0);
      tris +=
        2 * (2 * hSides * hRings) + (headProfile.crestKind === 'antler' && spec.lod === 0 ? 48 : 0);
    } else if (headProfile.crestKind === 'antenna-array') {
      const aSides = spec.lod === 0 ? 6 : 4;
      const aRings = 2 * (spec.lod === 0 ? 2 : 1) + 1 + (spec.lod === 0 ? 1 : 0);
      const bulb =
        surfaceMaterial.biolumIntensity > 0.15 && spec.lod < 2 ? 2 * (spec.lod === 0 ? 48 : 16) : 0;
      tris += 2 * (2 * aSides * aRings) + bulb;
    }
  }
  if (
    surfaceMaterial.biolumIntensity > 0.45 &&
    spec.lod === 0 &&
    headProfile.skullShape !== 'sensor-pod'
  ) {
    tris += 48;
  }
  return tris;
}

/**
 * Computes a deterministic adaptive LOD tessellation plan guaranteeing all genomes stay
 * cleanly inside `[900..2600]` (LOD0), `[300..550]` (LOD1), and `[110..190]` (LOD2).
 */
export function computeLodBudget(genome: MorphologyGenome, lod: FaunaLodLevel): LodBudget {
  const { limbTopology, wingOrFin, dorsalOrnament } = genome;
  const ground = genome.bodyPlan === 'grazer' || genome.bodyPlan === 'burrower';
  const native = ground || genome.bodyPlan === 'glider';
  const heavyAppendages =
    limbTopology.limbPairs >= 3 ||
    wingOrFin.kind === 'double-vane' ||
    (limbTopology.limbPairs >= 2 && wingOrFin.kind !== 'none');

  if (lod === 0) {
    const shared = {
      lod,
      maxLimbPairs: 4,
      wingStations: 4 as const,
      includeSecondaryWings: true,
      ringMajorSegs: 24,
      ringMinorSegs: 8,
      includeEyes: true,
      includeCrest: true,
      maxOrnaments: dorsalOrnament.kind === 'shell-carapace' ? 5 : 8,
      maxBiolumNodes: 6,
      includeTailTip: true,
    };
    let base = {
      ...shared,
      tailSides: 12,
      tailSubdiv: 3,
      limbSides: 10,
      limbSubdiv: 2,
      wingChordSegs: wingOrFin.kind === 'double-vane' ? 4 : 6,
      wingSpanSubdiv: 2,
      headSegU: 14,
      headSegV: 8,
      eyeSegU: 8,
      eyeSegV: 5,
    };
    let appTris = estimateAppendageTris(genome, base);
    if (appTris > 1960) {
      const manyLimbs =
        limbTopology.limbPairs >= 3 ||
        (limbTopology.limbPairs >= 2 && wingOrFin.kind === 'double-vane');
      base = {
        ...shared,
        tailSides: 10,
        tailSubdiv: 2,
        limbSides: limbTopology.limbPairs >= 4 ? 7 : 8,
        limbSubdiv: manyLimbs ? 1 : 2,
        wingChordSegs: wingOrFin.kind === 'double-vane' ? 4 : 5,
        wingSpanSubdiv: wingOrFin.kind === 'double-vane' ? 1 : 2,
        headSegU: 11,
        headSegV: 6,
        eyeSegU: 6,
        eyeSegV: 3,
      };
      appTris = estimateAppendageTris(genome, base);
    }
    if (appTris > 2140) {
      base = {
        ...shared,
        tailSides: 8,
        tailSubdiv: 2,
        limbSides: 7,
        limbSubdiv: 1,
        wingChordSegs: 3,
        wingSpanSubdiv: 1,
        headSegU: 10,
        headSegV: 5,
        eyeSegU: 5,
        eyeSegV: 3,
      };
      appTris = estimateAppendageTris(genome, base);
    }
    // Target ~2,060 tris total for smooth organic LOD0 silhouettes (safely inside [900..2600]).
    const wantTorso = clamp(2060 - appTris, 180, 1420);
    const torsoSubdiv = wantTorso > 560 ? 3 : 2;
    const torsoDomeRings = wantTorso > 400 ? 2 : 1;
    const stations = 4 * torsoSubdiv + 1 + 2 * torsoDomeRings;
    const torsoSides = clamp(Math.round(wantTorso / (2 * stations)), 8, 30);
    return {
      ...base,
      torsoSides,
      torsoSubdiv,
      torsoDomeRings,
      torsoStationCount: 5,
    };
  }

  if (lod === 1) {
    let base = {
      lod,
      tailSides: 5,
      tailSubdiv: 1,
      limbSides: limbTopology.limbPairs >= 4 ? 3 : 4,
      limbSubdiv: 1,
      maxLimbPairs: limbTopology.limbPairs >= 4 && wingOrFin.kind !== 'none' ? 3 : 4,
      wingChordSegs: 2,
      wingSpanSubdiv: 1,
      wingStations: (wingOrFin.kind === 'double-vane' && !native ? 2 : 3) as 2 | 3,
      includeSecondaryWings: limbTopology.limbPairs <= 2,
      ringMajorSegs: 10,
      ringMinorSegs: 4,
      headSegU: 6,
      headSegV: 4,
      eyeSegU: 4,
      eyeSegV: 3,
      includeEyes: limbTopology.limbPairs <= 2 && wingOrFin.kind !== 'double-vane',
      includeCrest: true,
      maxOrnaments: dorsalOrnament.kind === 'shell-carapace' ? 2 : 3,
      maxBiolumNodes: heavyAppendages || wingOrFin.kind !== 'none' ? 0 : 2,
      includeTailTip: !heavyAppendages && wingOrFin.kind !== 'ring-thruster',
    };
    let appTris = estimateAppendageTris(genome, base);
    if (appTris > 450) {
      base = {
        ...base,
        includeEyes: false,
        includeTailTip: false,
        maxOrnaments: Math.min(1, base.maxOrnaments),
        maxLimbPairs: ground && wingOrFin.kind === 'none' ? 4 : Math.min(3, base.maxLimbPairs),
        maxBiolumNodes: 0,
      };
      appTris = estimateAppendageTris(genome, base);
    }
    // Target ~395 tris total (safely centered in [300..550]).
    const wantTorso = clamp(395 - appTris, 60, 320);
    const torsoSubdiv = wantTorso > 180 ? 2 : 1;
    const torsoDomeRings = wantTorso > 240 ? 1 : 0;
    const stations = 4 * torsoSubdiv + 1 + 2 * torsoDomeRings;
    const torsoSides = clamp(Math.round(wantTorso / (2 * stations)), 5, 16);
    return {
      ...base,
      torsoSides,
      torsoSubdiv,
      torsoDomeRings,
      torsoStationCount: 5,
    };
  }

  // LOD2: trade radial samples for a connected neck, all walking pairs and
  // the long paired head silhouettes. Reserve 32 faces for the torso.
  const crest = genome.headProfile.crestKind;
  const paired = crest === 'antler' || crest === 'horn-pair' || crest === 'antenna-array';
  const base = {
    lod,
    tailSides: 3,
    tailSubdiv: 1,
    limbSides: 3,
    limbSubdiv: 1,
    maxLimbPairs:
      wingOrFin.kind !== 'none'
        ? Math.min(genome.bodyPlan === 'glider' ? 2 : 1, limbTopology.limbPairs)
        : ground
          ? limbTopology.limbPairs
          : Math.min(2, limbTopology.limbPairs),
    wingChordSegs: 2,
    wingSpanSubdiv: 1,
    wingStations: (genome.bodyPlan === 'glider' ? 3 : 2) as 2 | 3,
    includeSecondaryWings: false,
    ringMajorSegs: 6,
    ringMinorSegs: 4,
    headSegU: native ? 4 : 5,
    headSegV: 3,
    eyeSegU: 4,
    eyeSegV: 3,
    includeEyes: false,
    includeCrest: native
      ? genome.bodyPlan === 'grazer' &&
        wingOrFin.kind === 'none' &&
        paired &&
        limbTopology.limbPairs <= 3
      : limbTopology.limbPairs <= 1 && wingOrFin.kind === 'none',
    maxOrnaments: limbTopology.limbPairs <= 1 && wingOrFin.kind === 'none' ? 1 : 0,
    maxBiolumNodes: 0,
    includeTailTip: false,
  };
  const appTris = estimateAppendageTris(genome, base);
  const wantTorso = clamp((native ? 178 : 148) - appTris, 32, 128);
  const torsoStationCount: 4 | 5 = wantTorso < 50 ? 4 : 5;
  const torsoSubdiv = wantTorso > 96 ? 2 : 1;
  const stations = (torsoStationCount - 1) * torsoSubdiv + 1;
  const torsoSides = clamp(Math.round(wantTorso / (2 * stations)), 4, 12);
  return {
    ...base,
    torsoSides,
    torsoSubdiv,
    torsoDomeRings: 0,
    torsoStationCount,
  };
}

function measureVertBounds(
  verts: Float32Array,
  startVert: number,
  endVert: number,
): ModularFaunaBounds {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let v = startVert; v < endVert; v++) {
    const b = v * FAUNA_VERTEX_FLOATS;
    const x = verts[b] as number;
    const y = verts[b + 1] as number;
    const z = verts[b + 2] as number;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function scaleAndCenterLod(
  verts: Float32Array,
  startVert: number,
  endVert: number,
  scale: number,
  xCenter: number,
): void {
  for (let v = startVert; v < endVert; v++) {
    const b = v * FAUNA_VERTEX_FLOATS;
    verts[b] = ((verts[b] as number) - xCenter) * scale;
    verts[b + 1] = (verts[b + 1] as number) * scale;
    verts[b + 2] = (verts[b + 2] as number) * scale;
  }
}

/** Reusable scratch builder keeping steady-state 3-LOD compile free of intermediate GC churn. */
const sharedBuilder = new SplineMeshBuilder();

/**
 * Deterministically compiles all 3 LODs of a modular creature driven by `MorphologyGenome`
 * into a single 48 B-stride vertex buffer + uint32 index buffer.
 */
export function assembleModularFaunaMesh(genome: MorphologyGenome): ModularFaunaMesh {
  const b = sharedBuilder;
  b.reset();
  const planId = FAUNA_PLAN_ID[genome.bodyPlan];
  const isGround = genome.bodyPlan === 'grazer' || genome.bodyPlan === 'burrower';
  const groundAo = genome.bodyPlan === 'grazer' ? 0.34 : genome.bodyPlan === 'burrower' ? 0.42 : 0;

  const ranges: FaunaMeshRange[] = [];
  const triCounts: number[] = [];
  let normScale = 1;
  let normCenterX = 0;
  let lod0Bounds: ModularFaunaBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };

  for (let lodIdx = 0; lodIdx < FAUNA_LOD_COUNT; lodIdx++) {
    const lod = lodIdx as FaunaLodLevel;
    const firstIndex = b.indexCount;
    const startVert = b.vertexCount;
    b.beginLod();

    const budget = computeLodBudget(genome, lod);
    const mounts = buildBodySpine(b, genome, budget);
    buildLimbsAndFoils(b, genome, mounts, budget);
    buildHeadAndSensors(b, genome, mounts, budget);

    const endVert = b.vertexCount;
    if (lod === 0 && endVert > startVert) {
      const rawBounds = measureVertBounds(b.verts, startVert, endVert);
      const rawLen = Math.max(0.25, rawBounds.maxX - rawBounds.minX);
      normScale = 1.0 / rawLen;
      normCenterX = (rawBounds.minX + rawBounds.maxX) * 0.5;
    }
    scaleAndCenterLod(b.verts, startVert, endVert, normScale, normCenterX);
    b.finishLod(groundAo, isGround);

    if (lod === 0) {
      lod0Bounds = measureVertBounds(b.verts, startVert, endVert);
    }

    const indexCount = b.indexCount - firstIndex;
    ranges.push({
      planId,
      lod,
      firstIndex,
      indexCount,
      baseVertex: 0,
      vertexCount: endVert - startVert,
    });
    triCounts.push(indexCount / 3);
  }

  return {
    genomeHash: genome.genomeHash,
    bodyPlan: genome.bodyPlan,
    planId,
    vertices: b.verts.slice(0, b.vertFloatCount),
    indices: b.indices.slice(0, b.indexCount),
    lodRanges: [
      ranges[0] as FaunaMeshRange,
      ranges[1] as FaunaMeshRange,
      ranges[2] as FaunaMeshRange,
    ],
    triCounts: [triCounts[0] ?? 0, triCounts[1] ?? 0, triCounts[2] ?? 0],
    bounds: lod0Bounds,
    vertexBytes: FAUNA_VERTEX_BYTES,
  };
}
