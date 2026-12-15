// Pure deterministic sculpted 3D geometry builder for Great Ring Rim-Wall Containment
// Buttresses, Organic Dredged Spill-Mountain Spires, and Stratospheric Cloud-Shelf Caps.
//
// Uses shared `SmoothMeshBuilder` (`../artifacts/lathe.ts`) with crease-angle smooth normals,
// strict outward CW winding (`dot(cross(B - A, C - A), outward) > 0`, matching
// `frontFace: 'cw', cullMode: 'back'`), and independent per-material flushes so vertex-shader
// `matBand` routing and smooth specular contours stay crisp without bleeding across seams.
//
// Coordinate convention (decision 2026-12-08-render-pass-conventions):
// - Local x: along-wall (`s`) coordinate in `[-0.56, +0.56]` (overlaps ±0.06 past ±0.50).
// - Local y: inward distance from outer rim wall plane `y = 0` onto the ring floor `y > 0`.
// - Local z: normalized altitude (`-0.08..1.02`), scaled per sub-assembly in `rim-spires.wgsl`.
// - Zero `Math.random()`.
import { SmoothMeshBuilder } from '../artifacts/lathe.ts';
import { RIM_SPIRE_VERTEX_FLOATS } from './placement.ts';

export interface RimSpireMeshData {
  /** Interleaved `posZone: vec4<f32>` + `normBand: vec4<f32>` (`32 B` stride). */
  readonly vertices: Float32Array<ArrayBuffer>;
  /** Triangle list indices (`uint32`). */
  readonly indices: Uint32Array<ArrayBuffer>;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

type Vec3 = readonly [number, number, number];
type HintFn = (row: number, col: number) => Vec3;

/** Stitches an open `(rows x cols)` grid of welded vertex indices using outward quad hints. */
function stitchSurfaceGrid(
  mb: SmoothMeshBuilder,
  grid: readonly (readonly number[])[],
  hintAt: HintFn,
): void {
  const rows = grid.length;
  for (let r = 0; r < rows - 1; r++) {
    const r0 = grid[r];
    const r1 = grid[r + 1];
    if (!r0 || !r1) continue;
    for (let c = 0; c < r0.length - 1; c++) {
      const i00 = r0[c] ?? 0;
      const i01 = r0[c + 1] ?? 0;
      const i11 = r1[c + 1] ?? 0;
      const i10 = r1[c] ?? 0;
      const [hx, hy, hz] = hintAt(r, c);
      mb.addQuad(i00, i01, i11, i10, hx, hy, hz);
    }
  }
}

/** Stitches a top ring row to a shared apex vertex index. */
function stitchRingToApex(
  mb: SmoothMeshBuilder,
  ring: readonly number[],
  apexIdx: number,
  hintAtCol: (col: number) => Vec3,
): void {
  for (let c = 0; c < ring.length - 1; c++) {
    const [hx, hy, hz] = hintAtCol(c);
    mb.addTri(ring[c] ?? 0, ring[c + 1] ?? 0, apexIdx, hx, hy, hz);
  }
}

/** Smooth swept super-tensile containment curtain wall + beveled sunlit crest cornice. */
function addCurtainAndCornice(mb: SmoothMeshBuilder, verts: number[], indices: number[]): void {
  const cols = 9;
  const wallZs = [-0.08, 0.14, 0.36, 0.58, 0.8, 1.0];
  const wallGrid: number[][] = [];
  for (let r = 0; r < wallZs.length; r++) {
    const z = wallZs[r] ?? 0;
    const t = (z + 0.08) / 1.08;
    const baseSweep = 0.048 * (1 - t) * (1 - t);
    const row: number[] = [];
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const x = -0.56 + 1.12 * u;
      const ribWave = 0.008 * Math.cos(x * Math.PI * 2) * (1 - 0.35 * t);
      row.push(mb.addVertex(x, 0.004 + baseSweep + ribWave, z, 0.12, 0.08));
    }
    wallGrid.push(row);
  }
  stitchSurfaceGrid(mb, wallGrid, () => [0, 1, 0.05]);
  mb.flush(verts, indices, 55);

  // Rounded overhanging crest cornice lip catching grazing high-altitude sunlight (`matBand = 0.22`).
  const corniceProfile: readonly (readonly [number, number])[] = [
    [0.004, 0.996],
    [0.024, 1.012],
    [0.054, 1.02],
    [0.052, 1.002],
    [0.016, 0.988],
  ];
  const corniceHints: readonly Vec3[] = [
    [0, 0.45, 0.89],
    [0, 0.65, 0.76],
    [0, 0.95, 0.25],
    [0, 0.55, -0.82],
  ];
  const corniceGrid: number[][] = [];
  for (let r = 0; r < corniceProfile.length; r++) {
    const [py, pz] = corniceProfile[r] ?? [0, 1];
    const row: number[] = [];
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const x = -0.56 + 1.12 * u;
      row.push(mb.addVertex(x, py, pz, 0.18, 0.22));
    }
    corniceGrid.push(row);
  }
  stitchSurfaceGrid(mb, corniceGrid, (r) => corniceHints[r] ?? [0, 0.5, 0.85]);
  mb.flush(verts, indices, 48);
}

interface ButtressOpts {
  readonly cx: number;
  readonly halfWBase: number;
  readonly halfWTop: number;
  readonly yBack: number;
  readonly yFrontBase: number;
  readonly yFrontTop: number;
  readonly z0: number;
  readonly z1: number;
  readonly uSegs: number;
  readonly zSegs: number;
  readonly zoneParam: number;
}

/** Lofted curved flying-buttress pier with arched flanks and rounded metallic cap. */
function addSculptedButtressRib(
  mb: SmoothMeshBuilder,
  verts: number[],
  indices: number[],
  opts: ButtressOpts,
): void {
  const grid: number[][] = [];
  const samplePos = (t: number, theta: number): Vec3 => {
    const u = 1 - t;
    const sweep = 0.45 * u + 0.55 * u * u;
    const yFront = opts.yFrontTop + (opts.yFrontBase - opts.yFrontTop) * sweep;
    const halfW = opts.halfWTop + (opts.halfWBase - opts.halfWTop) * (0.55 * u + 0.45 * u * u);
    const z = opts.z0 + (opts.z1 - opts.z0) * t;
    const x = opts.cx + halfW * Math.sin(theta);
    const y = opts.yBack + (yFront - opts.yBack) * Math.cos(theta);
    return [x, y, z];
  };

  for (let r = 0; r <= opts.zSegs; r++) {
    const t = r / opts.zSegs;
    const row: number[] = [];
    for (let c = 0; c <= opts.uSegs; c++) {
      const s = c / opts.uSegs;
      const theta = (s - 0.5) * Math.PI;
      const [px, py, pz] = samplePos(t, theta);
      row.push(mb.addVertex(px, py, pz, opts.zoneParam, 0.08));
    }
    grid.push(row);
  }
  stitchSurfaceGrid(mb, grid, (_r, c) => {
    const theta = ((c + 0.5) / opts.uSegs - 0.5) * Math.PI;
    return [Math.sin(theta), Math.cos(theta), 0.18];
  });
  mb.flush(verts, indices, 52);

  // Domed sunlit crown cap (`matBand = 0.22`) seated cleanly onto the top arch rim.
  const capRing: number[] = [];
  for (let c = 0; c <= opts.uSegs; c++) {
    const theta = (c / opts.uSegs - 0.5) * Math.PI;
    const [px, py, pz] = samplePos(1, theta);
    capRing.push(mb.addVertex(px, py, pz, opts.zoneParam, 0.22));
  }
  const apexIdx = mb.addVertex(
    opts.cx,
    opts.yBack + (opts.yFrontTop - opts.yBack) * 0.34,
    opts.z1 + 0.018,
    opts.zoneParam,
    0.22,
  );
  stitchRingToApex(mb, capRing, apexIdx, (c) => {
    const theta = ((c + 0.5) / opts.uSegs - 0.5) * Math.PI;
    return [Math.sin(theta) * 0.28, Math.cos(theta) * 0.35, 0.9];
  });
  mb.flush(verts, indices, 48);
}

/** Contoured curved horizontal tension collar molding spanning the rim wall sector. */
function addContouredCollarBand(
  mb: SmoothMeshBuilder,
  verts: number[],
  indices: number[],
  cz: number,
): void {
  const cols = 9;
  const yProud = 0.052 + (1 - cz) * 0.06;
  const profile: readonly (readonly [number, number])[] = [
    [0.006, cz - 0.016],
    [yProud * 0.86, cz - 0.011],
    [yProud, cz],
    [yProud * 0.86, cz + 0.011],
    [0.006, cz + 0.016],
  ];
  const hints: readonly Vec3[] = [
    [0, 0.55, -0.83],
    [0, 0.92, -0.38],
    [0, 0.92, 0.38],
    [0, 0.55, 0.83],
  ];
  const grid: number[][] = [];
  for (let r = 0; r < profile.length; r++) {
    const [py, pz] = profile[r] ?? [0.01, cz];
    const row: number[] = [];
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      row.push(mb.addVertex(-0.54 + 1.08 * u, py, pz, 0.22, 0.22));
    }
    grid.push(row);
  }
  stitchSurfaceGrid(mb, grid, (r) => hints[r] ?? [0, 1, 0]);
  mb.flush(verts, indices, 60);
}

interface SpireOpts {
  readonly cx: number;
  readonly spanX: number;
  readonly yBack: number;
  readonly yFoot: number;
  readonly zBase: number;
  readonly peakX: number;
  readonly peakY: number;
  readonly peakZ: number;
  readonly uSegs: number;
  readonly phase: number;
  readonly zoneParam: number;
}

/**
 * Multi-station sculpted alpine spill-mountain massif with organic talus gullies (`matBand = 0.35`)
 * rising into curved faceted alpine spire ridges (`matBand = 0.58`).
 */
function addSculptedSpire(
  mb: SmoothMeshBuilder,
  verts: number[],
  indices: number[],
  opts: SpireOpts,
): void {
  const evalRingPoint = (t: number, theta: number): Vec3 => {
    // Sinuous summit spine drift & concave alpine horn taper toward peak.
    const axisBlend = t * t * (1.2 - 0.2 * t);
    const axisX = opts.cx + (opts.peakX - opts.cx) * axisBlend;
    const axisY = opts.yBack + (opts.peakY - opts.yBack) * t * 0.82;
    const taper = Math.max(0.06, (1 - t) * (0.48 + 0.52 * (1 - t)));
    const ridgeNoise =
      1 +
      0.14 * Math.cos(4 * theta + opts.phase) +
      0.08 * Math.sin(3 * theta - opts.phase * 0.7) * (1 - 0.3 * t);
    const rx = opts.spanX * taper * ridgeNoise;
    const ry = (opts.yFoot - opts.yBack) * taper * (0.94 + 0.14 * Math.cos(2 * theta));
    const px = axisX + rx * Math.sin(theta);
    const py = axisY + ry * Math.cos(theta);
    const zCrestRipple = 0.018 * Math.cos(3 * theta + opts.phase) * t * (1 - t);
    const pz = opts.zBase + (opts.peakZ - opts.zBase) * t + zCrestRipple;
    return [px, py, pz];
  };

  // Lower dredged basalt-granite talus apron (`t in [0.00, 0.44]`, `matBand = 0.35`).
  const talusTs = [0.0, 0.14, 0.29, 0.44];
  const talusGrid: number[][] = [];
  for (const t of talusTs) {
    const row: number[] = [];
    for (let c = 0; c <= opts.uSegs; c++) {
      const theta = (c / opts.uSegs - 0.5) * Math.PI;
      const [px, py, pz] = evalRingPoint(t, theta);
      row.push(mb.addVertex(px, py, pz, opts.zoneParam, 0.35));
    }
    talusGrid.push(row);
  }
  stitchSurfaceGrid(mb, talusGrid, (_r, c) => {
    const theta = ((c + 0.5) / opts.uSegs - 0.5) * Math.PI;
    return [Math.sin(theta) * 0.8, Math.cos(theta) * 0.8, 0.48];
  });
  mb.flush(verts, indices, 52);

  // Upper snow-dusted alpine crag ridges converging cleanly to summit apex (`matBand = 0.58`).
  const cragTs = [0.44, 0.62, 0.79, 0.92];
  const cragGrid: number[][] = [];
  for (const t of cragTs) {
    const row: number[] = [];
    for (let c = 0; c <= opts.uSegs; c++) {
      const theta = (c / opts.uSegs - 0.5) * Math.PI;
      const [px, py, pz] = evalRingPoint(t, theta);
      row.push(mb.addVertex(px, py, pz, opts.zoneParam, 0.58));
    }
    cragGrid.push(row);
  }
  stitchSurfaceGrid(mb, cragGrid, (_r, c) => {
    const theta = ((c + 0.5) / opts.uSegs - 0.5) * Math.PI;
    return [Math.sin(theta) * 0.75, Math.cos(theta) * 0.75, 0.55];
  });

  const topRow = cragGrid[cragGrid.length - 1];
  const apexIdx = mb.addVertex(opts.peakX, opts.peakY, opts.peakZ, opts.zoneParam, 0.58);
  if (topRow) {
    stitchRingToApex(mb, topRow, apexIdx, (c) => {
      const theta = ((c + 0.5) / opts.uSegs - 0.5) * Math.PI;
      return [Math.sin(theta) * 0.65, Math.cos(theta) * 0.7, 0.65];
    });
  }
  mb.flush(verts, indices, 46);
}

interface CloudShelfOpts {
  readonly x0: number;
  readonly x1: number;
  readonly yBack: number;
  readonly yFront: number;
  readonly zCenter: number;
  readonly halfThick: number;
  readonly zoneParam: number;
  readonly phase: number;
}

/** Sculpted billowing orographic lenticular stratospheric cloud-shelf cap (`matBand = 0.90`). */
function addSculptedCloudShelf(
  mb: SmoothMeshBuilder,
  verts: number[],
  indices: number[],
  opts: CloudShelfOpts,
): void {
  const spanSegs = 10;
  const ringSegs = 8;
  const rings: number[][] = [];
  const yCenterBase = (opts.yBack + opts.yFront) * 0.5;
  const halfDepthBase = (opts.yFront - opts.yBack) * 0.5;

  const leftApex = mb.addVertex(
    opts.x0,
    opts.yBack + halfDepthBase * 0.7,
    opts.zCenter,
    opts.zoneParam,
    0.9,
  );
  const rightApex = mb.addVertex(
    opts.x1,
    opts.yBack + halfDepthBase * 0.7,
    opts.zCenter,
    opts.zoneParam,
    0.9,
  );

  for (let i = 1; i < spanSegs; i++) {
    const u = i / spanSegs;
    const x = opts.x0 + (opts.x1 - opts.x0) * u;
    const arch = Math.sqrt(Math.sin(u * Math.PI));
    const billow = 1 + 0.12 * Math.sin(u * Math.PI * 3 + opts.phase);
    const halfY = Math.max(0.03, halfDepthBase * (0.28 + 0.72 * arch) * billow);
    const midY = opts.yBack + halfY * 0.92 + (yCenterBase - opts.yBack) * 0.08 * arch;
    const thickTop = opts.halfThick * (0.35 + 0.82 * arch) * billow;
    const thickBot = opts.halfThick * (0.28 + 0.52 * arch);

    const ring: number[] = [];
    for (let j = 0; j < ringSegs; j++) {
      const phi = (j / ringSegs) * Math.PI * 2;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const py = midY + halfY * cosPhi;
      const pz = opts.zCenter + (sinPhi >= 0 ? thickTop : thickBot) * sinPhi;
      ring.push(mb.addVertex(x, py, pz, opts.zoneParam, 0.9));
    }
    rings.push(ring);
  }

  // Feather left nose cap -> interior lofted tube -> right nose cap.
  const firstRing = rings[0];
  if (firstRing) {
    for (let j = 0; j < ringSegs; j++) {
      const jNext = (j + 1) % ringSegs;
      const midPhi = ((j + 0.5) / ringSegs) * Math.PI * 2;
      mb.addTri(
        leftApex,
        firstRing[jNext] ?? 0,
        firstRing[j] ?? 0,
        -0.55,
        Math.cos(midPhi) * 0.65,
        Math.sin(midPhi) * 0.65,
      );
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    const r0 = rings[r];
    const r1 = rings[r + 1];
    if (!r0 || !r1) continue;
    for (let j = 0; j < ringSegs; j++) {
      const jNext = (j + 1) % ringSegs;
      const midPhi = ((j + 0.5) / ringSegs) * Math.PI * 2;
      mb.addQuad(
        r0[j] ?? 0,
        r0[jNext] ?? 0,
        r1[jNext] ?? 0,
        r1[j] ?? 0,
        0,
        Math.cos(midPhi),
        Math.sin(midPhi),
      );
    }
  }

  const lastRing = rings[rings.length - 1];
  if (lastRing) {
    for (let j = 0; j < ringSegs; j++) {
      const jNext = (j + 1) % ringSegs;
      const midPhi = ((j + 0.5) / ringSegs) * Math.PI * 2;
      mb.addTri(
        lastRing[j] ?? 0,
        lastRing[jNext] ?? 0,
        rightApex,
        0.55,
        Math.cos(midPhi) * 0.65,
        Math.sin(midPhi) * 0.65,
      );
    }
  }
  mb.flush(verts, indices, 72);
}

/**
 * Builds the deterministic sculpted composite Great Ring Rim-Wall Buttress + Organic
 * Spill-Mountain Spire + Stratospheric Cloud-Shelf Cap unit mesh (`0` `Math.random()`,
 * crease-angle smooth normals, strictly outward-CW).
 */
export function buildRimSpireMesh(): RimSpireMeshData {
  const mb = new SmoothMeshBuilder();
  const rawVerts: number[] = [];
  const rawIndices: number[] = [];

  // 1. Continuous curved super-tensile containment curtain wall + overhanging crest cornice.
  addCurtainAndCornice(mb, rawVerts, rawIndices);

  // 2. Three lofted arched flying-buttress ribs (central hero pier + twin flank piers).
  addSculptedButtressRib(mb, rawVerts, rawIndices, {
    cx: 0.0,
    halfWBase: 0.155,
    halfWTop: 0.068,
    yBack: 0.008,
    yFrontBase: 0.35,
    yFrontTop: 0.095,
    z0: -0.08,
    z1: 0.99,
    uSegs: 6,
    zSegs: 6,
    zoneParam: 0.15,
  });
  addSculptedButtressRib(mb, rawVerts, rawIndices, {
    cx: -0.36,
    halfWBase: 0.098,
    halfWTop: 0.044,
    yBack: 0.008,
    yFrontBase: 0.23,
    yFrontTop: 0.068,
    z0: -0.08,
    z1: 0.92,
    uSegs: 5,
    zSegs: 5,
    zoneParam: 0.15,
  });
  addSculptedButtressRib(mb, rawVerts, rawIndices, {
    cx: 0.36,
    halfWBase: 0.098,
    halfWTop: 0.044,
    yBack: 0.008,
    yFrontBase: 0.23,
    yFrontTop: 0.068,
    z0: -0.08,
    z1: 0.92,
    uSegs: 5,
    zSegs: 5,
    zoneParam: 0.15,
  });

  // 3. Contoured horizontal tension collar bead moldings (`matBand = 0.22`).
  for (const cz of [0.46, 0.74, 0.93]) {
    addContouredCollarBand(mb, rawVerts, rawIndices, cz);
  }

  // 4. Sculpted dredged Spill-Mountain spires (`zoneParam = 0.48`, talus 0.35 / crag 0.58).
  addSculptedSpire(mb, rawVerts, rawIndices, {
    cx: 0.02,
    spanX: 0.4,
    yBack: 0.05,
    yFoot: 1.0,
    zBase: -0.06,
    peakX: -0.04,
    peakY: 0.28,
    peakZ: 1.0,
    uSegs: 10,
    phase: 0.45,
    zoneParam: 0.48,
  });
  addSculptedSpire(mb, rawVerts, rawIndices, {
    cx: -0.34,
    spanX: 0.29,
    yBack: 0.04,
    yFoot: 0.78,
    zBase: -0.06,
    peakX: -0.31,
    peakY: 0.24,
    peakZ: 0.76,
    uSegs: 8,
    phase: 1.85,
    zoneParam: 0.48,
  });
  addSculptedSpire(mb, rawVerts, rawIndices, {
    cx: 0.35,
    spanX: 0.3,
    yBack: 0.04,
    yFoot: 0.82,
    zBase: -0.06,
    peakX: 0.38,
    peakY: 0.26,
    peakZ: 0.82,
    uSegs: 8,
    phase: -1.1,
    zoneParam: 0.48,
  });

  // 5. Dual sculpted lenticular stratospheric cloud-shelf caps (`zoneParam = 0.86 / 0.94`).
  addSculptedCloudShelf(mb, rawVerts, rawIndices, {
    x0: -0.52,
    x1: 0.52,
    yBack: 0.12,
    yFront: 0.72,
    zCenter: 0.0,
    halfThick: 0.055,
    zoneParam: 0.86,
    phase: 0.2,
  });
  addSculptedCloudShelf(mb, rawVerts, rawIndices, {
    x0: -0.36,
    x1: 0.42,
    yBack: 0.16,
    yFront: 0.58,
    zCenter: 0.085,
    halfThick: 0.04,
    zoneParam: 0.94,
    phase: 1.4,
  });

  const vertices = new Float32Array(new ArrayBuffer(rawVerts.length * 4));
  vertices.set(rawVerts);
  const indices = new Uint32Array(new ArrayBuffer(rawIndices.length * 4));
  indices.set(rawIndices);
  return {
    vertices,
    indices,
    vertexCount: rawVerts.length / RIM_SPIRE_VERTEX_FLOATS,
    triangleCount: rawIndices.length / 3,
  };
}
