// Procedural multi-part architectural geometry for all 5 modular building parts (`?flags=building`, #1366).
// Emits one shared static indexed vertex/index buffer with verified outward clockwise winding
// (`frontFace: 'cw'`).
import {
  BUILDING_PART_COUNT,
  BUILDING_PART_KINDS,
  BUILDING_VERTEX_FLOATS,
  type BuildingMeshBuffers,
  type BuildingMeshRange,
} from './types.ts';
import { buildAllBuildingMeshesWithWasm } from './wasm.ts';

interface MeshBuilder {
  verts: number[];
  indices: number[];
  base: number;
}

function createBuilder(): MeshBuilder {
  return { verts: [], indices: [], base: 0 };
}

function pushVertex(
  b: MeshBuilder,
  x: number,
  y: number,
  z: number,
  accent: number,
  nx: number,
  ny: number,
  nz: number,
  rough: number,
): number {
  const len = Math.hypot(nx, ny, nz) || 1;
  const idx = b.verts.length / BUILDING_VERTEX_FLOATS - b.base;
  b.verts.push(x, y, z, accent, nx / len, ny / len, nz / len, rough);
  return idx;
}

function pushQuad(
  b: MeshBuilder,
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  p3: readonly [number, number, number],
  n: readonly [number, number, number],
  accent: number,
  rough: number,
): void {
  const ax = p1[0] - p0[0];
  const ay = p1[1] - p0[1];
  const az = p1[2] - p0[2];
  const bx = p2[0] - p0[0];
  const by = p2[1] - p0[1];
  const bz = p2[2] - p0[2];
  // The view mirrors (+u right looking along +s), so outward A × B projects CW.
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const isCw = cx * n[0] + cy * n[1] + cz * n[2] > 0;

  const v0 = pushVertex(b, p0[0], p0[1], p0[2], accent, n[0], n[1], n[2], rough);
  const v1 = pushVertex(b, p1[0], p1[1], p1[2], accent, n[0], n[1], n[2], rough);
  const v2 = pushVertex(b, p2[0], p2[1], p2[2], accent, n[0], n[1], n[2], rough);
  const v3 = pushVertex(b, p3[0], p3[1], p3[2], accent, n[0], n[1], n[2], rough);

  if (isCw) {
    b.indices.push(v0, v1, v2, v0, v2, v3);
  } else {
    b.indices.push(v0, v3, v2, v0, v2, v1);
  }
}

function pushPrism(
  b: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  topScaleX: number,
  topScaleY: number,
  accent: number,
  rough: number,
): void {
  const b0: [number, number, number] = [cx - hx, cy - hy, cz - hz];
  const b1: [number, number, number] = [cx + hx, cy - hy, cz - hz];
  const b2: [number, number, number] = [cx + hx, cy + hy, cz - hz];
  const b3: [number, number, number] = [cx - hx, cy + hy, cz - hz];

  const tx = hx * topScaleX;
  const ty = hy * topScaleY;
  const t0: [number, number, number] = [cx - tx, cy - ty, cz + hz];
  const t1: [number, number, number] = [cx + tx, cy - ty, cz + hz];
  const t2: [number, number, number] = [cx + tx, cy + ty, cz + hz];
  const t3: [number, number, number] = [cx - tx, cy + ty, cz + hz];

  const sideNorm = (
    pA: readonly [number, number, number],
    pB: readonly [number, number, number],
    pT: readonly [number, number, number],
  ): [number, number, number] => {
    const ux = pB[0] - pA[0];
    const uy = pB[1] - pA[1];
    const uz = pB[2] - pA[2];
    const vx = pT[0] - pA[0];
    const vy = pT[1] - pA[1];
    const vz = pT[2] - pA[2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  };

  // Bottom (-Z) & Top (+Z)
  pushQuad(b, b0, b1, b2, b3, [0, 0, -1], accent, rough);
  pushQuad(b, t0, t3, t2, t1, [0, 0, 1], accent, rough);

  // Bottom perimeter edge × rising edge points out of each tapered side.
  pushQuad(b, b0, b1, t1, t0, sideNorm(b0, b1, t0), accent, rough);
  pushQuad(b, b1, b2, t2, t1, sideNorm(b1, b2, t1), accent, rough);
  pushQuad(b, b2, b3, t3, t2, sideNorm(b2, b3, t2), accent, rough);
  pushQuad(b, b3, b0, t0, t3, sideNorm(b3, b0, t3), accent, rough);
}

function buildTimberBeam(b: MeshBuilder): void {
  // Heavy mortised timber beam (2.1 m span along x) + dark iron clamp collars at both ends.
  pushPrism(b, 0, 0, 0.14, 1.05, 0.14, 0.14, 0.94, 0.88, 0.08, 0.78);
  pushPrism(b, -0.82, 0, 0.14, 0.1, 0.16, 0.16, 1.0, 1.0, 0.82, 0.42);
  pushPrism(b, 0.82, 0, 0.14, 0.1, 0.16, 0.16, 1.0, 1.0, 0.82, 0.42);
}

function buildStoneWall(b: MeshBuilder): void {
  // Stepped masonry plinth + thick battered wall block + decorative coping cornice.
  pushPrism(b, 0, 0, 0.14, 1.02, 0.28, 0.14, 0.96, 0.9, 0.15, 0.88);
  pushPrism(b, 0, 0, 1.24, 0.98, 0.21, 0.96, 0.98, 0.94, 0.05, 0.84);
  pushPrism(b, 0, 0, 1.56, 1.0, 0.23, 0.07, 1.0, 1.0, 0.72, 0.65);
  pushPrism(b, 0, 0, 2.3, 1.04, 0.26, 0.1, 0.94, 0.88, 0.45, 0.72);
}

function buildRoofSlate(b: MeshBuilder): void {
  // Pitched overlapping stepped roof deck (2.2 m x 2.2 m) + central ridge rib.
  pushPrism(b, 0, 0, 0.08, 1.1, 1.1, 0.08, 0.96, 0.96, 0.1, 0.74);
  pushPrism(b, 0, -0.32, 0.22, 1.08, 0.48, 0.07, 0.95, 0.86, 0.35, 0.68);
  pushPrism(b, 0, 0.32, 0.22, 1.08, 0.48, 0.07, 0.95, 0.86, 0.35, 0.68);
  pushPrism(b, 0, 0, 0.35, 1.12, 0.16, 0.07, 0.92, 0.72, 0.78, 0.52);
}

function buildAlloyStrut(b: MeshBuilder): void {
  // Brushed structural builder-alloy brace with dual end gusset flanges and tapered web.
  pushPrism(b, -0.88, 0, 0.06, 0.22, 0.24, 0.06, 0.85, 0.85, 0.75, 0.34);
  pushPrism(b, 0.88, 0, 0.06, 0.22, 0.24, 0.06, 0.85, 0.85, 0.75, 0.34);
  pushPrism(b, 0, 0, 0.55, 0.96, 0.09, 0.45, 0.84, 0.78, 0.9, 0.28);
}

function buildShelterBeacon(b: MeshBuilder): void {
  // Ground hearth/shelter beacon pylon: stone pedestal + 4 cage struts + warm glowing core + cap.
  pushPrism(b, 0, 0, 0.14, 0.36, 0.36, 0.14, 0.86, 0.86, 0.2, 0.82);
  // Warm beacon core (`accent = 1.0` triggers enclosed warm hearth glow in shader).
  pushPrism(b, 0, 0, 0.78, 0.15, 0.15, 0.34, 0.82, 0.82, 1.0, 0.22);
  // 4 cage ribs framing the core cleanly without blocking sightlines.
  pushPrism(b, -0.22, -0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42);
  pushPrism(b, 0.22, -0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42);
  pushPrism(b, 0.22, 0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42);
  pushPrism(b, -0.22, 0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42);
  pushPrism(b, 0, 0, 1.32, 0.3, 0.3, 0.1, 0.72, 0.72, 0.5, 0.52);
}

export function buildAllBuildingMeshes(): BuildingMeshBuffers {
  const wasmBuilt = buildAllBuildingMeshesWithWasm();
  if (wasmBuilt) return wasmBuilt;

  const b = createBuilder();
  const ranges: BuildingMeshRange[] = [];

  const builders = [
    buildTimberBeam,
    buildStoneWall,
    buildRoofSlate,
    buildAlloyStrut,
    buildShelterBeacon,
  ];

  for (let i = 0; i < BUILDING_PART_COUNT; i++) {
    const kind = BUILDING_PART_KINDS[i] ?? 'stone-wall';
    const baseVertex = b.verts.length / BUILDING_VERTEX_FLOATS;
    const firstIndex = b.indices.length;
    b.base = baseVertex;
    const fn = builders[i];
    if (fn) fn(b);
    const indexCount = b.indices.length - firstIndex;
    ranges.push({ kind, kindId: i, firstIndex, indexCount, baseVertex });
  }

  return {
    vertices: new Float32Array(b.verts),
    indices: new Uint16Array(b.indices),
    ranges,
  };
}
