// Sculpted sub-mesh part builders for the Wave 44-B Arcward Explorer Suit (`tools/models/src/recipes/`).
// Builds all articulated body segments via Wave 44-A Surface-Nets SDF, Catmull-Clark, and Loop subdivision.
import type { SourceMesh } from '@arcward/core';
import {
  computeSculptCreaseNormals,
  meshSdfSurfaceNets,
  sdfCapsule,
  sdfCylinder,
  sdfEllipsoid,
  sdfRotateEuler,
  sdfRoundBox,
  sdfSmoothSubtract,
  sdfSmoothUnion,
  sdfTorus,
  sdfTranslate,
  subdivideCatmullClark,
  subdivideLoop,
} from '../sculpt/index.ts';
import type { QuadCage, SdfNode, TriCage, UvProjectionMode } from '../sculpt/types.ts';

export const EXPLORER_SUIT_BONE = {
  pelvis: 0,
  torso: 1,
  helmet: 2,
  backpack: 3,
  leftUpperArm: 4,
  leftForearm: 5,
  rightUpperArm: 6,
  rightForearm: 7,
  leftThigh: 8,
  leftShin: 9,
  rightThigh: 10,
  rightShin: 11,
} as const;

export type ExplorerSuitBoneId = (typeof EXPLORER_SUIT_BONE)[keyof typeof EXPLORER_SUIT_BONE];

export interface SuitPartSpec {
  readonly name: string;
  readonly boneId: ExplorerSuitBoneId;
  readonly mesh: SourceMesh;
  readonly lodTargets: readonly [number, number, number];
}

const MAT = { primary: 0, secondary: 1, accent: 2, metal: 3, trim: 4, glass: 7 } as const;

function ensureOutwardCcw(
  mesh: SourceMesh,
  creaseDeg = 42,
  uvMode: UvProjectionMode = 'box',
): SourceMesh {
  const vc = Math.floor(mesh.positions.length / 3);
  if (vc === 0 || mesh.indices.length < 3) return mesh;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < vc; i++) {
    cx += mesh.positions[i * 3] ?? 0;
    cy += mesh.positions[i * 3 + 1] ?? 0;
    cz += mesh.positions[i * 3 + 2] ?? 0;
  }
  cx /= vc;
  cy /= vc;
  cz /= vc;
  let vol6 = 0;
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const a = (mesh.indices[t] ?? 0) * 3;
    const b = (mesh.indices[t + 1] ?? 0) * 3;
    const c = (mesh.indices[t + 2] ?? 0) * 3;
    const ax = (mesh.positions[a] ?? 0) - cx;
    const ay = (mesh.positions[a + 1] ?? 0) - cy;
    const az = (mesh.positions[a + 2] ?? 0) - cz;
    const bx = (mesh.positions[b] ?? 0) - cx;
    const by = (mesh.positions[b + 1] ?? 0) - cy;
    const bz = (mesh.positions[b + 2] ?? 0) - cz;
    const dx = (mesh.positions[c] ?? 0) - cx;
    const dy = (mesh.positions[c + 1] ?? 0) - cy;
    const dz = (mesh.positions[c + 2] ?? 0) - cz;
    vol6 += ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx);
  }
  if (vol6 >= 0) return mesh;
  const flipped = new Uint32Array(mesh.indices);
  for (let t = 0; t + 2 < flipped.length; t += 3) {
    const tmp = flipped[t + 1] ?? 0;
    flipped[t + 1] = flipped[t + 2] ?? 0;
    flipped[t + 2] = tmp;
  }
  return computeSculptCreaseNormals(mesh.positions, flipped, {
    creaseDeg,
    uvs: mesh.uvs,
    materialIds: mesh.materialIds,
    uvMode,
  });
}

function buildCurvedVisorMesh(): SourceMesh {
  const cols = 7;
  const rows = 4;
  const verts: number[] = [];
  for (let r = 0; r < rows; r++) {
    const ty = r / (rows - 1);
    const y = 1.606 + ty * 0.088;
    const rowCurve = Math.sin(ty * Math.PI);
    for (let c = 0; c < cols; c++) {
      const tx = (c / (cols - 1)) * 2 - 1;
      const angle = tx * 0.72;
      const x = Math.sin(angle) * 0.094;
      const z = 0.066 + Math.cos(angle) * (0.068 + 0.008 * rowCurve);
      verts.push(x, y, z);
    }
  }
  const frontCount = rows * cols;
  for (let i = 0; i < frontCount; i++) {
    verts.push((verts[i * 3] ?? 0) * 0.94, verts[i * 3 + 1] ?? 0, (verts[i * 3 + 2] ?? 0) - 0.018);
  }
  const faces: number[][] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      faces.push([a, b, e, d]);
      faces.push([frontCount + a, frontCount + d, frontCount + e, frontCount + b]);
    }
  }
  for (let c = 0; c < cols - 1; c++) {
    faces.push([c, frontCount + c, frontCount + c + 1, c + 1]);
    const top = (rows - 1) * cols + c;
    faces.push([top, top + 1, frontCount + top + 1, frontCount + top]);
  }
  for (let r = 0; r < rows - 1; r++) {
    const l0 = r * cols;
    const l1 = (r + 1) * cols;
    faces.push([l0, l1, frontCount + l1, frontCount + l0]);
    const r0 = l0 + cols - 1;
    const r1 = l1 + cols - 1;
    faces.push([r0, frontCount + r0, frontCount + r1, r1]);
  }
  const cage: QuadCage = { positions: new Float32Array(verts), faces };
  return ensureOutwardCcw(
    subdivideCatmullClark(cage, { levels: 2, creaseDeg: 58, uvMode: 'box', materialId: MAT.glass }),
    58,
  );
}

function buildPauldronMesh(side: -1 | 1): SourceMesh {
  const rawPos = [
    side * 0.16,
    1.495,
    -0.082,
    side * 0.255,
    1.465,
    -0.088,
    side * 0.295,
    1.372,
    -0.075,
    side * 0.16,
    1.495,
    0.082,
    side * 0.255,
    1.465,
    0.088,
    side * 0.295,
    1.372,
    0.075,
    side * 0.155,
    1.455,
    -0.068,
    side * 0.235,
    1.425,
    -0.072,
    side * 0.268,
    1.348,
    -0.062,
    side * 0.155,
    1.455,
    0.068,
    side * 0.235,
    1.425,
    0.072,
    side * 0.268,
    1.348,
    0.062,
  ];
  const baseFaces = [
    [0, 3, 4, 1],
    [1, 4, 5, 2],
    [6, 7, 10, 9],
    [7, 8, 11, 10],
    [0, 1, 7, 6],
    [1, 2, 8, 7],
    [3, 9, 10, 4],
    [4, 10, 11, 5],
    [0, 6, 9, 3],
    [2, 5, 11, 8],
  ];
  const faces =
    side > 0 ? baseFaces : baseFaces.map((f) => [f[0] ?? 0, f[3] ?? 0, f[2] ?? 0, f[1] ?? 0]);
  return ensureOutwardCcw(
    subdivideCatmullClark(
      { positions: new Float32Array(rawPos), faces },
      { levels: 2, creaseDeg: 56, uvMode: 'box', materialId: MAT.metal },
    ),
    56,
  );
}

function buildBackpackMesh(): SourceMesh {
  const x = 0.118;
  const y0 = 1.075;
  const y1 = 1.455;
  const zFront = -0.105;
  const zBack = -0.258;
  const pos = new Float32Array([
    -x,
    y0,
    zFront,
    x,
    y0,
    zFront,
    x,
    y1,
    zFront,
    -x,
    y1,
    zFront,
    -x * 0.88,
    y0 + 0.02,
    zBack,
    x * 0.88,
    y0 + 0.02,
    zBack,
    x * 0.82,
    y1 - 0.02,
    zBack + 0.015,
    -x * 0.82,
    y1 - 0.02,
    zBack + 0.015,
  ]);
  const faces = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [3, 7, 6, 2],
    [0, 4, 7, 3],
    [1, 2, 6, 5],
  ];
  const creases = [
    { a: 4, b: 5, weight: 0.45 },
    { a: 5, b: 6, weight: 0.45 },
    { a: 6, b: 7, weight: 0.45 },
    { a: 7, b: 4, weight: 0.45 },
  ];
  return ensureOutwardCcw(
    subdivideCatmullClark(
      { positions: pos, faces, creases },
      { levels: 3, creaseDeg: 58, uvMode: 'box', materialId: MAT.metal },
    ),
    58,
  );
}

function buildBeaconCrystalMesh(): SourceMesh {
  const cx = 0.095;
  const cy = 1.525;
  const cz = -0.185;
  const r = 0.028;
  const pos = new Float32Array([
    cx,
    cy - 0.036,
    cz,
    cx,
    cy,
    cz + r,
    cx + r,
    cy,
    cz,
    cx,
    cy,
    cz - r,
    cx - r,
    cy,
    cz,
    cx,
    cy + 0.088,
    cz,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 5, 1, 2, 5, 2, 3, 5, 3, 4, 5, 4, 1,
  ]);
  const cage: TriCage = { positions: pos, indices };
  return ensureOutwardCcw(
    subdivideLoop(cage, {
      levels: 1,
      creaseDeg: 24,
      uvMode: 'cylindrical',
      materialId: MAT.accent,
    }),
    24,
  );
}

function buildSdfPart(
  node: SdfNode,
  boundsMin: readonly [number, number, number],
  boundsMax: readonly [number, number, number],
  resolution: readonly [number, number, number],
  materialId: number,
  creaseDeg = 44,
  taubinIterations = 5,
): SourceMesh {
  return ensureOutwardCcw(
    meshSdfSurfaceNets(node, {
      bounds: { min: boundsMin, max: boundsMax },
      resolution,
      taubinIterations,
      creaseDeg,
      uvMode: 'cylindrical',
      materialId,
    }),
    creaseDeg,
    'cylindrical',
  );
}

/** Builds all articulated sculpted sub-meshes of the Explorer Suit with semantic bone IDs. */
export function buildExplorerParts(): readonly SuitPartSpec[] {
  const helmetSdf = sdfSmoothSubtract(
    sdfSmoothUnion(
      sdfEllipsoid([0.124, 0.142, 0.142], [0, 1.662, -0.004]),
      sdfSmoothUnion(
        sdfTranslate(
          sdfRotateEuler(sdfRoundBox([0.084, 0.056, 0.088], 0.024), [0.22, 0, 0]),
          [0, 1.568, 0.036],
        ),
        sdfRoundBox([0.044, 0.022, 0.082], 0.014, [0, 1.78, 0.012]),
        0.028,
      ),
      0.042,
    ),
    sdfEllipsoid([0.092, 0.058, 0.068], [0, 1.652, 0.132]),
    0.016,
  );
  const helmet = buildSdfPart(
    helmetSdf,
    [-0.17, 1.47, -0.19],
    [0.17, 1.85, 0.19],
    [30, 30, 30],
    MAT.primary,
    60,
    7,
  );
  const collar = buildSdfPart(
    sdfTorus(0.106, 0.024, [0, 1.505, 0.004]),
    [-0.16, 1.45, -0.16],
    [0.16, 1.56, 0.16],
    [26, 18, 26],
    MAT.trim,
    64,
    6,
  );
  const chestSdf = sdfSmoothUnion(
    sdfEllipsoid([0.188, 0.215, 0.124], [0, 1.285, 0.006]),
    sdfSmoothUnion(
      sdfRoundBox([0.128, 0.118, 0.094], 0.024, [0, 1.325, 0.042]),
      sdfCylinder(0.142, 0.068, 0.018, [0, 1.105, 0]),
      0.045,
    ),
    0.042,
  );
  const chest = buildSdfPart(
    chestSdf,
    [-0.24, 1.0, -0.17],
    [0.24, 1.54, 0.18],
    [28, 30, 24],
    MAT.primary,
    60,
    7,
  );
  const pelvisSdf = sdfSmoothUnion(
    sdfEllipsoid([0.162, 0.108, 0.114], [0, 0.945, 0]),
    sdfCylinder(0.165, 0.034, 0.014, [0, 1.02, 0]),
    0.028,
  );
  const pelvis = buildSdfPart(
    pelvisSdf,
    [-0.21, 0.8, -0.16],
    [0.21, 1.09, 0.16],
    [24, 18, 20],
    MAT.secondary,
    62,
    6,
  );
  const thrustersSdf = sdfSmoothUnion(
    sdfTranslate(
      sdfRotateEuler(sdfCylinder(0.034, 0.058, 0.012), [0.24, 0, 0.08]),
      [-0.072, 1.11, -0.22],
    ),
    sdfTranslate(
      sdfRotateEuler(sdfCylinder(0.034, 0.058, 0.012), [0.24, 0, -0.08]),
      [0.072, 1.11, -0.22],
    ),
    0.012,
  );
  const thrusters = buildSdfPart(
    thrustersSdf,
    [-0.15, 1.01, -0.32],
    [0.15, 1.21, -0.12],
    [22, 18, 18],
    MAT.trim,
    56,
    5,
  );

  const armUpper = (side: -1 | 1) =>
    buildSdfPart(
      sdfSmoothUnion(
        sdfCapsule([side * 0.222, 1.395, 0], [side * 0.272, 1.155, 0.014], 0.056, 0.048),
        sdfEllipsoid([0.054, 0.078, 0.056], [side * 0.252, 1.275, 0.008]),
        0.02,
      ),
      [side > 0 ? 0.14 : -0.36, 1.08, -0.09],
      [side > 0 ? 0.36 : -0.14, 1.48, 0.11],
      [20, 24, 20],
      MAT.secondary,
      64,
      6,
    );
  const armFore = (side: -1 | 1) =>
    buildSdfPart(
      sdfSmoothUnion(
        sdfCapsule([side * 0.272, 1.152, 0.014], [side * 0.285, 0.905, 0.062], 0.046, 0.038),
        sdfEllipsoid([0.038, 0.056, 0.046], [side * 0.285, 0.855, 0.074]),
        0.016,
      ),
      [side > 0 ? 0.19 : -0.37, 0.77, -0.06],
      [side > 0 ? 0.37 : -0.19, 1.22, 0.15],
      [20, 24, 20],
      MAT.trim,
      64,
      6,
    );
  const legThigh = (side: -1 | 1) =>
    buildSdfPart(
      sdfSmoothUnion(
        sdfCapsule([side * 0.108, 0.92, 0], [side * 0.115, 0.52, 0.014], 0.082, 0.064),
        sdfRoundBox([0.054, 0.108, 0.058], 0.022, [side * 0.122, 0.735, 0.024]),
        0.024,
      ),
      [side > 0 ? 0.0 : -0.24, 0.43, -0.12],
      [side > 0 ? 0.24 : 0.0, 1.02, 0.13],
      [22, 26, 22],
      MAT.secondary,
      64,
      6,
    );
  const legBoot = (side: -1 | 1) =>
    buildSdfPart(
      sdfSmoothUnion(
        sdfCapsule([side * 0.115, 0.515, 0.014], [side * 0.118, 0.105, -0.014], 0.062, 0.048),
        sdfRoundBox([0.064, 0.052, 0.115], 0.024, [side * 0.118, 0.052, 0.036]),
        0.02,
      ),
      [side > 0 ? 0.02 : -0.22, -0.03, -0.12],
      [side > 0 ? 0.22 : -0.02, 0.59, 0.19],
      [22, 28, 24],
      MAT.metal,
      58,
      6,
    );

  return [
    { name: 'pelvis', boneId: EXPLORER_SUIT_BONE.pelvis, mesh: pelvis, lodTargets: [300, 78, 18] },
    { name: 'chest', boneId: EXPLORER_SUIT_BONE.torso, mesh: chest, lodTargets: [560, 140, 32] },
    { name: 'collar', boneId: EXPLORER_SUIT_BONE.helmet, mesh: collar, lodTargets: [180, 44, 12] },
    { name: 'helmet', boneId: EXPLORER_SUIT_BONE.helmet, mesh: helmet, lodTargets: [680, 168, 36] },
    {
      name: 'visor',
      boneId: EXPLORER_SUIT_BONE.helmet,
      mesh: buildCurvedVisorMesh(),
      lodTargets: [220, 54, 14],
    },
    {
      name: 'backpack',
      boneId: EXPLORER_SUIT_BONE.backpack,
      mesh: buildBackpackMesh(),
      lodTargets: [280, 72, 18],
    },
    {
      name: 'thrusters',
      boneId: EXPLORER_SUIT_BONE.backpack,
      mesh: thrusters,
      lodTargets: [160, 42, 12],
    },
    {
      name: 'crystal',
      boneId: EXPLORER_SUIT_BONE.backpack,
      mesh: buildBeaconCrystalMesh(),
      lodTargets: [48, 24, 8],
    },
    {
      name: 'pauldron-l',
      boneId: EXPLORER_SUIT_BONE.leftUpperArm,
      mesh: buildPauldronMesh(1),
      lodTargets: [160, 40, 10],
    },
    {
      name: 'pauldron-r',
      boneId: EXPLORER_SUIT_BONE.rightUpperArm,
      mesh: buildPauldronMesh(-1),
      lodTargets: [160, 40, 10],
    },
    {
      name: 'arm-upper-l',
      boneId: EXPLORER_SUIT_BONE.leftUpperArm,
      mesh: armUpper(1),
      lodTargets: [200, 48, 12],
    },
    {
      name: 'arm-upper-r',
      boneId: EXPLORER_SUIT_BONE.rightUpperArm,
      mesh: armUpper(-1),
      lodTargets: [200, 48, 12],
    },
    {
      name: 'arm-fore-l',
      boneId: EXPLORER_SUIT_BONE.leftForearm,
      mesh: armFore(1),
      lodTargets: [200, 48, 12],
    },
    {
      name: 'arm-fore-r',
      boneId: EXPLORER_SUIT_BONE.rightForearm,
      mesh: armFore(-1),
      lodTargets: [200, 48, 12],
    },
    {
      name: 'leg-thigh-l',
      boneId: EXPLORER_SUIT_BONE.leftThigh,
      mesh: legThigh(1),
      lodTargets: [250, 56, 14],
    },
    {
      name: 'leg-thigh-r',
      boneId: EXPLORER_SUIT_BONE.rightThigh,
      mesh: legThigh(-1),
      lodTargets: [250, 56, 14],
    },
    {
      name: 'leg-boot-l',
      boneId: EXPLORER_SUIT_BONE.leftShin,
      mesh: legBoot(1),
      lodTargets: [270, 60, 14],
    },
    {
      name: 'leg-boot-r',
      boneId: EXPLORER_SUIT_BONE.rightShin,
      mesh: legBoot(-1),
      lodTargets: [270, 60, 14],
    },
  ];
}
