// Procedural organic multi-part indexed triangle meshes for all 5 ring-native fauna body plans
// (#1304, Concept Sweep Lens 2 #5). Builds smooth hexagonal/elliptical lofted bodies, cambered
// multi-stage swept wings, articulated 2-segment legs, dorsal bioluminescent crests, and faceted
// builder hulls in camera-tangent space (+x forward, +y right, +z up) with verified outward CW
// winding matching `frontFace: 'cw'` in `@arcward/render`.
import {
  FAUNA_BODY_PLANS,
  FAUNA_VERTEX_FLOATS,
  type FaunaMeshAtlas,
  type FaunaMeshRange,
} from './types.ts';

type Vec3 = readonly [number, number, number];

interface LoftStationX {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly ry: number;
  readonly rz: number;
  readonly tone: number;
  readonly topTone?: number;
}

interface LoftStationZ {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rx: number;
  readonly ry: number;
  readonly tone: number;
}

const TWO_PI = Math.PI * 2;

class MeshBuilder {
  readonly verts: number[] = [];
  readonly indices: number[] = [];

  get vertexCount(): number {
    return this.verts.length / FAUNA_VERTEX_FLOATS;
  }

  get indexCount(): number {
    return this.indices.length;
  }

  private pushVert(p: Vec3, n: Vec3, tone: number, part: number): number {
    const idx = this.vertexCount;
    this.verts.push(p[0], p[1], p[2], tone, n[0], n[1], n[2], part);
    return idx;
  }

  /** Adds a single triangle with unit face normal verified to point outward along `outwardHint`. */
  addTri(p0: Vec3, p1: Vec3, p2: Vec3, outwardHint: Vec3, part: number, tone: number): void {
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen <= 1e-8) return;
    const dotHint = nx * outwardHint[0] + ny * outwardHint[1] + nz * outwardHint[2];
    const flip = dotHint < 0;
    const inv = (flip ? -1 : 1) / nLen;
    nx *= inv;
    ny *= inv;
    nz *= inv;
    const n: Vec3 = [nx, ny, nz];

    const i0 = this.pushVert(p0, n, tone, part);
    const i1 = this.pushVert(p1, n, tone, part);
    const i2 = this.pushVert(p2, n, tone, part);
    if (!flip) {
      this.indices.push(i0, i1, i2);
    } else {
      this.indices.push(i0, i2, i1);
    }
  }

  /** Adds a convex quad with normal verified to point outward along `outwardHint`. */
  addQuad(
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    outwardHint: Vec3,
    part: number,
    tone: number,
  ): void {
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen <= 1e-8) return;
    const dotHint = nx * outwardHint[0] + ny * outwardHint[1] + nz * outwardHint[2];
    const flip = dotHint < 0;
    const inv = (flip ? -1 : 1) / nLen;
    nx *= inv;
    ny *= inv;
    nz *= inv;
    const n: Vec3 = [nx, ny, nz];

    const i0 = this.pushVert(p0, n, tone, part);
    const i1 = this.pushVert(p1, n, tone, part);
    const i2 = this.pushVert(p2, n, tone, part);
    const i3 = this.pushVert(p3, n, tone, part);
    if (!flip) {
      this.indices.push(i0, i1, i2, i0, i2, i3);
    } else {
      this.indices.push(i0, i2, i1, i0, i3, i2);
    }
  }

  /**
   * Adds an organic closed multi-station elliptical loft oriented along `+x` (spine axis).
   * `sides = 6` yields sleek hexagonal cross-sections with dorsal accent crest shading.
   */
  addLoftX(stations: readonly LoftStationX[], sides: number, part: number): void {
    if (stations.length < 2 || sides < 3) return;
    const rings: Vec3[][] = [];
    for (let s = 0; s < stations.length; s++) {
      const st = stations[s];
      if (!st) continue;
      const ring: Vec3[] = [];
      for (let k = 0; k < sides; k++) {
        // Angle 0 at dorsal top (+z), stepping around +y -> -z -> -y.
        const a = (k / sides) * TWO_PI;
        ring.push([st.x, st.y + st.ry * Math.sin(a), st.z + st.rz * Math.cos(a)]);
      }
      rings.push(ring);
    }

    const first = stations[0];
    const last = stations[stations.length - 1];
    if (!first || !last) return;
    const dirX = last.x >= first.x ? 1 : -1;

    // Side panels between consecutive stations.
    for (let s = 0; s < rings.length - 1; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      const st0 = stations[s];
      const st1 = stations[s + 1];
      if (!r0 || !r1 || !st0 || !st1) continue;
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        const p00 = r0[k];
        const p01 = r0[kn];
        const p10 = r1[k];
        const p11 = r1[kn];
        if (!p00 || !p01 || !p10 || !p11) continue;
        const midA = ((k + 0.5) / sides) * TWO_PI;
        const cosA = Math.cos(midA);
        const sinA = Math.sin(midA);
        const hint: Vec3 = [0, sinA, cosA];
        const dorsalWeight = Math.max(0, cosA);
        const baseT = 0.5 * (st0.tone + st1.tone);
        const topT = 0.5 * ((st0.topTone ?? st0.tone) + (st1.topTone ?? st1.tone));
        const faceTone = baseT + (topT - baseT) * dorsalWeight;
        this.addQuad(p00, p10, p11, p01, hint, part, faceTone);
      }
    }

    // Closed front/back end-caps.
    const rStart = rings[0];
    const rEnd = rings[rings.length - 1];
    if (rStart) {
      const cStart: Vec3 = [first.x, first.y, first.z];
      const hintStart: Vec3 = [-dirX, 0, 0];
      for (let k = 0; k < sides; k++) {
        const p0 = rStart[k];
        const p1 = rStart[(k + 1) % sides];
        if (p0 && p1) this.addTri(cStart, p1, p0, hintStart, part, first.tone);
      }
    }
    if (rEnd) {
      const cEnd: Vec3 = [last.x, last.y, last.z];
      const hintEnd: Vec3 = [dirX, 0, 0];
      for (let k = 0; k < sides; k++) {
        const p0 = rEnd[k];
        const p1 = rEnd[(k + 1) % sides];
        if (p0 && p1) this.addTri(cEnd, p0, p1, hintEnd, part, last.topTone ?? last.tone);
      }
    }
  }

  /**
   * Adds an organic closed multi-station loft along vertical/limb axis `z`.
   */
  addLoftZ(stations: readonly LoftStationZ[], sides: number, part: number): void {
    if (stations.length < 2 || sides < 3) return;
    const rings: Vec3[][] = [];
    for (let s = 0; s < stations.length; s++) {
      const st = stations[s];
      if (!st) continue;
      const ring: Vec3[] = [];
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * TWO_PI;
        ring.push([st.x + st.rx * Math.cos(a), st.y + st.ry * Math.sin(a), st.z]);
      }
      rings.push(ring);
    }

    const first = stations[0];
    const last = stations[stations.length - 1];
    if (!first || !last) return;
    const dirZ = last.z >= first.z ? 1 : -1;

    for (let s = 0; s < rings.length - 1; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      const st0 = stations[s];
      const st1 = stations[s + 1];
      if (!r0 || !r1 || !st0 || !st1) continue;
      const faceTone = 0.5 * (st0.tone + st1.tone);
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        const p00 = r0[k];
        const p01 = r0[kn];
        const p10 = r1[k];
        const p11 = r1[kn];
        if (!p00 || !p01 || !p10 || !p11) continue;
        const midA = ((k + 0.5) / sides) * TWO_PI;
        const hint: Vec3 = [Math.cos(midA), Math.sin(midA), 0];
        this.addQuad(p00, p01, p11, p10, hint, part, faceTone);
      }
    }

    const rStart = rings[0];
    const rEnd = rings[rings.length - 1];
    if (rStart) {
      const cStart: Vec3 = [first.x, first.y, first.z];
      const hintStart: Vec3 = [0, 0, -dirZ];
      for (let k = 0; k < sides; k++) {
        const p0 = rStart[k];
        const p1 = rStart[(k + 1) % sides];
        if (p0 && p1) this.addTri(cStart, p1, p0, hintStart, part, first.tone);
      }
    }
    if (rEnd) {
      const cEnd: Vec3 = [last.x, last.y, last.z];
      const hintEnd: Vec3 = [0, 0, dirZ];
      for (let k = 0; k < sides; k++) {
        const p0 = rEnd[k];
        const p1 = rEnd[(k + 1) % sides];
        if (p0 && p1) this.addTri(cEnd, p0, p1, hintEnd, part, last.tone);
      }
    }
  }

  /** Adds a cambered spanwise airfoil/wing panel extending outward along `+y` or `-y`. */
  addWingY(
    xIn0: number,
    xIn1: number,
    yIn: number,
    zIn: number,
    thickIn: number,
    xOut0: number,
    xOut1: number,
    yOut: number,
    zOut: number,
    thickOut: number,
    part: number,
    tone: number,
    tipTone: number,
  ): void {
    const sy = yOut >= yIn ? 1 : -1;
    const leInLo: Vec3 = [xIn1, yIn, zIn - thickIn * 0.75];
    const teInLo: Vec3 = [xIn0, yIn, zIn - thickIn * 0.4];
    const leInHi: Vec3 = [xIn1, yIn, zIn + thickIn * 1.15];
    const teInHi: Vec3 = [xIn0, yIn, zIn + thickIn * 0.55];

    const leOutLo: Vec3 = [xOut1, yOut, zOut - thickOut * 0.75];
    const teOutLo: Vec3 = [xOut0, yOut, zOut - thickOut * 0.4];
    const leOutHi: Vec3 = [xOut1, yOut, zOut + thickOut * 1.15];
    const teOutHi: Vec3 = [xOut0, yOut, zOut + thickOut * 0.55];

    this.addQuad(leInHi, teInHi, teOutHi, leOutHi, [0, 0, 1], part, tipTone);
    this.addQuad(leInLo, leOutLo, teOutLo, teInLo, [0, 0, -1], part, tone);
    this.addQuad(leInLo, leInHi, leOutHi, leOutLo, [1, 0, 0], part, tipTone);
    this.addQuad(teInLo, teOutLo, teOutHi, teInHi, [-1, 0, 0], part, tone);
    this.addQuad(leInLo, teInLo, teInHi, leInHi, [0, -sy, 0], part, tone);
    this.addQuad(leOutLo, leOutHi, teOutHi, teOutLo, [0, sy, 0], part, tipTone);
  }
}

function buildGrazer(b: MeshBuilder): void {
  // Organic 6-sided multi-station torso -> arched neck -> tapered grazing head with dorsal crest.
  b.addLoftX(
    [
      { x: -0.36, y: 0, z: 0.56, ry: 0.08, rz: 0.09, tone: 0.05, topTone: 0.68 },
      { x: -0.18, y: 0, z: 0.6, ry: 0.16, rz: 0.16, tone: 0.04, topTone: 0.82 },
      { x: 0.06, y: 0, z: 0.62, ry: 0.15, rz: 0.17, tone: 0.06, topTone: 0.88 },
      { x: 0.22, y: 0, z: 0.67, ry: 0.14, rz: 0.16, tone: 0.1, topTone: 0.92 },
      { x: 0.34, y: 0, z: 0.84, ry: 0.085, rz: 0.095, tone: 0.18, topTone: 0.86 },
      { x: 0.44, y: 0, z: 0.9, ry: 0.072, rz: 0.078, tone: 0.24, topTone: 0.92 },
      { x: 0.56, y: 0, z: 0.83, ry: 0.036, rz: 0.044, tone: 0.3, topTone: 0.85 },
    ],
    6,
    0,
  );
  // Twin curved bioluminescent crest horns.
  for (const side of [-1, 1]) {
    b.addLoftZ(
      [
        { x: 0.38, y: side * 0.05, z: 0.93, rx: 0.022, ry: 0.018, tone: 0.72 },
        { x: 0.34, y: side * 0.085, z: 1.02, rx: 0.015, ry: 0.013, tone: 0.92 },
        { x: 0.29, y: side * 0.105, z: 1.1, rx: 0.008, ry: 0.008, tone: 1.0 },
      ],
      4,
      0,
    );
  }
  // 4 articulated 2-segment legs (upper thigh/shoulder + slight knee bend -> hoof at z = 0).
  const legs: readonly [number, number, number][] = [
    [0.18, -0.12, 1],
    [0.18, 0.12, 2],
    [-0.24, -0.11, 3],
    [-0.24, 0.11, 4],
  ];
  for (const [lx, ly, part] of legs) {
    const kneeX = lx > 0 ? lx + 0.03 : lx - 0.04;
    b.addLoftZ(
      [
        { x: lx, y: ly * 1.08, z: 0.0, rx: 0.024, ry: 0.022, tone: 0.18 },
        { x: kneeX, y: ly * 1.02, z: 0.26, rx: 0.032, ry: 0.028, tone: 0.12 },
        { x: lx, y: ly * 0.88, z: 0.54, rx: 0.052, ry: 0.044, tone: 0.08 },
      ],
      4,
      part,
    );
  }
  // Sweeping segmented counter-balance tail with bioluminescent tip plume.
  b.addLoftX(
    [
      { x: -0.34, y: 0, z: 0.6, ry: 0.048, rz: 0.048, tone: 0.45, topTone: 0.75 },
      { x: -0.48, y: 0, z: 0.54, ry: 0.03, rz: 0.032, tone: 0.68, topTone: 0.9 },
      { x: -0.62, y: 0, z: 0.48, ry: 0.016, rz: 0.02, tone: 0.88, topTone: 1.0 },
    ],
    4,
    5,
  );
}

function buildGlider(b: MeshBuilder): void {
  // Sleek 6-sided fusiform soaring body + aerodynamic crest.
  b.addLoftX(
    [
      { x: -0.36, y: 0, z: 0.0, ry: 0.036, rz: 0.032, tone: 0.15, topTone: 0.72 },
      { x: -0.12, y: 0, z: 0.01, ry: 0.088, rz: 0.072, tone: 0.06, topTone: 0.78 },
      { x: 0.14, y: 0, z: 0.02, ry: 0.092, rz: 0.076, tone: 0.12, topTone: 0.86 },
      { x: 0.34, y: 0, z: 0.035, ry: 0.046, rz: 0.042, tone: 0.25, topTone: 0.92 },
      { x: 0.52, y: 0, z: 0.04, ry: 0.014, rz: 0.016, tone: 0.55, topTone: 1.0 },
    ],
    6,
    0,
  );
  // Three-stage swept cambered wings (inner -> mid -> slender bioluminescent wingtip).
  for (const side of [-1, 1]) {
    const part = side < 0 ? 1 : 2;
    b.addWingY(
      -0.18,
      0.2,
      side * 0.07,
      0.02,
      0.028,
      -0.22,
      0.12,
      side * 0.4,
      0.045,
      0.022,
      part,
      0.08,
      0.45,
    );
    b.addWingY(
      -0.22,
      0.12,
      side * 0.4,
      0.045,
      0.022,
      -0.3,
      -0.02,
      side * 0.76,
      0.085,
      0.014,
      part,
      0.32,
      0.82,
    );
    b.addWingY(
      -0.3,
      -0.02,
      side * 0.76,
      0.085,
      0.014,
      -0.4,
      -0.2,
      side * 1.04,
      0.13,
      0.008,
      part,
      0.74,
      1.0,
    );
  }
  // Swept forked swallow-tail plane (part = 5).
  b.addWingY(-0.46, -0.28, -0.02, 0.0, 0.014, -0.6, -0.44, -0.28, 0.045, 0.007, 5, 0.65, 1.0);
  b.addWingY(-0.46, -0.28, 0.02, 0.0, 0.014, -0.6, -0.44, 0.28, 0.045, 0.007, 5, 0.65, 1.0);
}

function buildShoaler(b: MeshBuilder): void {
  // Smooth 6-sided hydrodynamic torso from snout to narrow caudal peduncle.
  b.addLoftX(
    [
      { x: -0.3, y: 0, z: 0.0, ry: 0.056, rz: 0.078, tone: 0.2, topTone: 0.82 },
      { x: -0.1, y: 0, z: 0.01, ry: 0.1, rz: 0.135, tone: 0.06, topTone: 0.86 },
      { x: 0.12, y: 0, z: 0.01, ry: 0.115, rz: 0.142, tone: 0.05, topTone: 0.9 },
      { x: 0.32, y: 0, z: 0.0, ry: 0.072, rz: 0.088, tone: 0.12, topTone: 0.84 },
      { x: 0.5, y: 0, z: 0.0, ry: 0.02, rz: 0.026, tone: 0.3, topTone: 0.92 },
    ],
    6,
    0,
  );
  // Articulated caudal peduncle (part = 5) for carangiform S-wave whip.
  b.addLoftX(
    [
      { x: -0.52, y: 0, z: 0.0, ry: 0.02, rz: 0.036, tone: 0.55, topTone: 0.94 },
      { x: -0.3, y: 0, z: 0.0, ry: 0.056, rz: 0.078, tone: 0.22, topTone: 0.82 },
    ],
    5,
    5,
  );
  // Swept bioluminescent dorsal sail fin.
  b.addLoftZ(
    [
      { x: -0.06, y: 0, z: 0.11, rx: 0.13, ry: 0.014, tone: 0.74 },
      { x: -0.16, y: 0, z: 0.22, rx: 0.08, ry: 0.01, tone: 0.92 },
      { x: -0.25, y: 0, z: 0.31, rx: 0.035, ry: 0.007, tone: 1.0 },
    ],
    4,
    0,
  );
  // Swept pectoral hydrofoils (part 1/2).
  b.addWingY(-0.04, 0.14, -0.09, -0.02, 0.016, -0.26, -0.06, -0.34, -0.08, 0.007, 1, 0.55, 0.96);
  b.addWingY(-0.04, 0.14, 0.09, -0.02, 0.016, -0.26, -0.06, 0.34, -0.08, 0.007, 2, 0.55, 0.96);
  // Swept crescent caudal fluke (part = 5).
  b.addLoftZ(
    [
      { x: -0.62, y: 0, z: -0.19, rx: 0.045, ry: 0.009, tone: 1.0 },
      { x: -0.54, y: 0, z: 0.0, rx: 0.075, ry: 0.014, tone: 0.82 },
      { x: -0.62, y: 0, z: 0.19, rx: 0.045, ry: 0.009, tone: 1.0 },
    ],
    4,
    5,
  );
}

function buildBurrower(b: MeshBuilder): void {
  // Domed 6-sided armored chitinous carapace + tapered head shield with glowing seam ridges.
  b.addLoftX(
    [
      { x: -0.3, y: 0, z: 0.25, ry: 0.18, rz: 0.13, tone: 0.08, topTone: 0.78 },
      { x: -0.08, y: 0, z: 0.28, ry: 0.23, rz: 0.165, tone: 0.05, topTone: 0.88 },
      { x: 0.18, y: 0, z: 0.26, ry: 0.21, rz: 0.15, tone: 0.12, topTone: 0.92 },
      { x: 0.36, y: 0, z: 0.22, ry: 0.14, rz: 0.1, tone: 0.24, topTone: 0.88 },
      { x: 0.48, y: 0, z: 0.18, ry: 0.07, rz: 0.055, tone: 0.45, topTone: 0.96 },
    ],
    6,
    0,
  );
  // Twin curved heavy digging fore-spades (part 1/2).
  b.addWingY(0.26, 0.54, -0.11, 0.14, 0.024, 0.36, 0.58, -0.28, 0.09, 0.012, 1, 0.65, 1.0);
  b.addWingY(0.26, 0.54, 0.11, 0.14, 0.024, 0.36, 0.58, 0.28, 0.09, 0.012, 2, 0.65, 1.0);
  // Segmented rear abdomen (part = 5).
  b.addLoftX(
    [
      { x: -0.56, y: 0, z: 0.19, ry: 0.06, rz: 0.05, tone: 0.62, topTone: 0.96 },
      { x: -0.42, y: 0, z: 0.22, ry: 0.12, rz: 0.095, tone: 0.32, topTone: 0.86 },
      { x: -0.28, y: 0, z: 0.25, ry: 0.18, rz: 0.13, tone: 0.15, topTone: 0.78 },
    ],
    5,
    5,
  );
  // 6 articulated 2-joint skittering legs touching z = 0.
  const skitterLegs: readonly [number, number, number][] = [
    [0.14, -1, 1],
    [-0.04, -1, 3],
    [-0.22, -1, 1],
    [0.14, 1, 2],
    [-0.04, 1, 4],
    [-0.22, 1, 2],
  ];
  for (const [lx, side, part] of skitterLegs) {
    b.addLoftZ(
      [
        { x: lx, y: side * 0.29, z: 0.0, rx: 0.022, ry: 0.02, tone: 0.35 },
        { x: lx, y: side * 0.26, z: 0.14, rx: 0.028, ry: 0.024, tone: 0.28 },
        { x: lx, y: side * 0.17, z: 0.23, rx: 0.034, ry: 0.03, tone: 0.22 },
      ],
      4,
      part,
    );
  }
}

function buildConstruct(b: MeshBuilder): void {
  // Faceted hexagonal builder ceramic hover chassis (chamfered aerodynamic hull).
  b.addLoftX(
    [
      { x: -0.32, y: 0, z: 0.42, ry: 0.14, rz: 0.11, tone: 0.08, topTone: 0.3 },
      { x: -0.14, y: 0, z: 0.43, ry: 0.23, rz: 0.16, tone: 0.04, topTone: 0.28 },
      { x: 0.16, y: 0, z: 0.43, ry: 0.21, rz: 0.15, tone: 0.06, topTone: 0.32 },
      { x: 0.31, y: 0, z: 0.43, ry: 0.14, rz: 0.1, tone: 0.2, topTone: 0.65 },
    ],
    6,
    0,
  );
  // Glowing builder optical visor bar at nose (`tone = 1.0`).
  b.addLoftX(
    [
      { x: 0.29, y: 0, z: 0.43, ry: 0.13, rz: 0.042, tone: 1.0, topTone: 1.0 },
      { x: 0.36, y: 0, z: 0.43, ry: 0.095, rz: 0.032, tone: 1.0, topTone: 1.0 },
    ],
    6,
    0,
  );
  // Counter-rotating hexagonal upper sensor crown (`part = 1`).
  b.addLoftZ(
    [
      { x: -0.02, y: 0, z: 0.6, rx: 0.12, ry: 0.12, tone: 0.55 },
      { x: -0.02, y: 0, z: 0.74, rx: 0.18, ry: 0.18, tone: 0.85 },
      { x: -0.02, y: 0, z: 0.84, rx: 0.14, ry: 0.14, tone: 1.0 },
    ],
    6,
    1,
  );
  // Twin articulated forward maintenance manipulator pylons (`parts 2, 3`).
  for (const [side, part] of [
    [-1, 2],
    [1, 3],
  ] as const) {
    b.addLoftX(
      [
        { x: 0.04, y: side * 0.24, z: 0.35, ry: 0.042, rz: 0.042, tone: 0.22, topTone: 0.6 },
        { x: 0.26, y: side * 0.23, z: 0.3, ry: 0.032, rz: 0.032, tone: 0.45, topTone: 0.85 },
        { x: 0.46, y: side * 0.19, z: 0.26, ry: 0.02, rz: 0.02, tone: 0.88, topTone: 1.0 },
      ],
      4,
      part,
    );
  }
  // Rear directional sensor antenna fin (`part = 5`).
  b.addLoftZ(
    [
      { x: -0.32, y: 0, z: 0.48, rx: 0.036, ry: 0.024, tone: 0.7 },
      { x: -0.4, y: 0, z: 0.68, rx: 0.024, ry: 0.018, tone: 0.9 },
      { x: -0.46, y: 0, z: 0.86, rx: 0.012, ry: 0.012, tone: 1.0 },
    ],
    4,
    5,
  );
}

const BUILDERS: readonly ((b: MeshBuilder) => void)[] = [
  buildGrazer,
  buildGlider,
  buildShoaler,
  buildBurrower,
  buildConstruct,
];

let cachedAtlas: FaunaMeshAtlas | null = null;

/**
 * Builds (and caches) the shared indexed vertex/index atlas covering all 5 organic fauna body plans.
 * Static VRAM total is ~82 KiB (998 triangles across all 5 archetypes combined).
 */
export function buildAllFaunaMeshes(): FaunaMeshAtlas {
  if (cachedAtlas) return cachedAtlas;
  const builder = new MeshBuilder();
  const ranges: FaunaMeshRange[] = [];

  for (let planId = 0; planId < FAUNA_BODY_PLANS.length; planId++) {
    const startVert = builder.vertexCount;
    const firstIndex = builder.indexCount;
    const fn = BUILDERS[planId];
    if (!fn) throw new Error(`missing fauna mesh builder for planId=${planId}`);
    fn(builder);
    const endVert = builder.vertexCount;
    const endIndex = builder.indexCount;
    ranges.push({
      planId,
      firstIndex,
      indexCount: endIndex - firstIndex,
      baseVertex: 0,
      vertexCount: endVert - startVert,
    });
  }

  cachedAtlas = {
    vertices: new Float32Array(builder.verts),
    indices: new Uint32Array(builder.indices),
    ranges,
  };
  return cachedAtlas;
}
