// Procedural multi-part indexed triangle meshes for all 5 ring-native fauna body plans (#1304).
// Emits vertices in camera-tangent space (+x forward, +y right, +z up) with verified outward
// CW winding matching `frontFace: 'cw'` in `@arcward/render` passes (`surface-nets.ts` convention).
import {
  FAUNA_BODY_PLANS,
  FAUNA_VERTEX_FLOATS,
  type FaunaMeshAtlas,
  type FaunaMeshRange,
} from './types.ts';

type Vec3 = readonly [number, number, number];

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
   * Adds an oriented tapered 6-face prism connecting center `c0` with half-extents `(hy0, hz0)`
   * to center `c1` with half-extents `(hy1, hz1)`. Assumes spine goes along `c0 -> c1` or `z`.
   */
  addTaperedSegmentX(
    x0: number,
    y0: number,
    z0: number,
    hy0: number,
    hz0: number,
    x1: number,
    y1: number,
    z1: number,
    hy1: number,
    hz1: number,
    part: number,
    tone: number,
    topTone: number = tone,
  ): void {
    const dx = x1 - x0;
    const sx = dx >= 0 ? 1 : -1;
    const a0: Vec3 = [x0, y0 - hy0, z0 - hz0];
    const b0: Vec3 = [x0, y0 + hy0, z0 - hz0];
    const c0: Vec3 = [x0, y0 + hy0, z0 + hz0];
    const d0: Vec3 = [x0, y0 - hy0, z0 + hz0];

    const a1: Vec3 = [x1, y1 - hy1, z1 - hz1];
    const b1: Vec3 = [x1, y1 + hy1, z1 - hz1];
    const c1: Vec3 = [x1, y1 + hy1, z1 + hz1];
    const d1: Vec3 = [x1, y1 - hy1, z1 + hz1];

    // Ends
    this.addQuad(a0, d0, c0, b0, [-sx, 0, 0], part, tone);
    this.addQuad(a1, b1, c1, d1, [sx, 0, 0], part, topTone);
    // Top / bottom
    this.addQuad(d0, d1, c1, c0, [0, 0, 1], part, topTone);
    this.addQuad(a0, b0, b1, a1, [0, 0, -1], part, tone);
    // Left (-y) / Right (+y)
    this.addQuad(a0, a1, d1, d0, [0, -1, 0], part, tone);
    this.addQuad(b0, c0, c1, b1, [0, 1, 0], part, tone);
  }

  /**
   * Adds a vertical tapered limb/post between bottom `(x0, y0, z0)` and top `(x1, y1, z1)`.
   */
  addLimbZ(
    x0: number,
    y0: number,
    z0: number,
    hx0: number,
    hy0: number,
    x1: number,
    y1: number,
    z1: number,
    hx1: number,
    hy1: number,
    part: number,
    tone: number,
  ): void {
    const a0: Vec3 = [x0 - hx0, y0 - hy0, z0];
    const b0: Vec3 = [x0 + hx0, y0 - hy0, z0];
    const c0: Vec3 = [x0 + hx0, y0 + hy0, z0];
    const d0: Vec3 = [x0 - hx0, y0 + hy0, z0];

    const a1: Vec3 = [x1 - hx1, y1 - hy1, z1];
    const b1: Vec3 = [x1 + hx1, y1 - hy1, z1];
    const c1: Vec3 = [x1 + hx1, y1 + hy1, z1];
    const d1: Vec3 = [x1 - hx1, y1 + hy1, z1];

    this.addQuad(a0, d0, c0, b0, [0, 0, -1], part, tone);
    this.addQuad(a1, b1, c1, d1, [0, 0, 1], part, tone);
    this.addQuad(a0, b0, b1, a1, [0, -1, 0], part, tone);
    this.addQuad(c0, d0, d1, c1, [0, 1, 0], part, tone);
    this.addQuad(b0, c0, c1, b1, [1, 0, 0], part, tone);
    this.addQuad(d0, a0, a1, d1, [-1, 0, 0], part, tone);
  }

  /** Adds a spanwise airfoil/wing panel extending outward along `+y` or `-y`. */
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
    const leInLo: Vec3 = [xIn1, yIn, zIn - thickIn];
    const teInLo: Vec3 = [xIn0, yIn, zIn - thickIn * 0.6];
    const leInHi: Vec3 = [xIn1, yIn, zIn + thickIn];
    const teInHi: Vec3 = [xIn0, yIn, zIn + thickIn * 0.6];

    const leOutLo: Vec3 = [xOut1, yOut, zOut - thickOut];
    const teOutLo: Vec3 = [xOut0, yOut, zOut - thickOut * 0.6];
    const leOutHi: Vec3 = [xOut1, yOut, zOut + thickOut];
    const teOutHi: Vec3 = [xOut0, yOut, zOut + thickOut * 0.6];

    this.addQuad(leInHi, teInHi, teOutHi, leOutHi, [0, 0, 1], part, tipTone);
    this.addQuad(leInLo, leOutLo, teOutLo, teInLo, [0, 0, -1], part, tone);
    this.addQuad(leInLo, leInHi, leOutHi, leOutLo, [1, 0, 0], part, tipTone);
    this.addQuad(teInLo, teOutLo, teOutHi, teInHi, [-1, 0, 0], part, tone);
    this.addQuad(leInLo, teInLo, teInHi, leInHi, [-sy, 0, 0], part, tone);
    this.addQuad(leOutLo, leOutHi, teOutHi, teOutLo, [0, sy, 0], part, tipTone);
  }
}

function buildGrazer(b: MeshBuilder): void {
  // Elongated herbivore torso + dorsal spine accent (z = 0.42..0.82).
  b.addTaperedSegmentX(-0.34, 0, 0.58, 0.14, 0.14, 0.22, 0, 0.64, 0.17, 0.18, 0, 0.0, 0.45);
  // Arched neck & narrow grazing head (+x forward).
  b.addTaperedSegmentX(0.18, 0, 0.66, 0.1, 0.11, 0.38, 0, 0.88, 0.075, 0.085, 0, 0.15, 0.75);
  b.addTaperedSegmentX(0.35, 0, 0.89, 0.075, 0.075, 0.54, 0, 0.84, 0.045, 0.055, 0, 0.25, 0.85);
  // Twin crest horns (accent).
  b.addLimbZ(0.36, -0.055, 0.94, 0.02, 0.018, 0.3, -0.08, 1.07, 0.01, 0.01, 0, 1.0);
  b.addLimbZ(0.36, 0.055, 0.94, 0.02, 0.018, 0.3, 0.08, 1.07, 0.01, 0.01, 0, 1.0);
  // 4 articulated legs touching z = 0 ground, anchored at shoulder/hip height (~0.52).
  b.addLimbZ(0.18, -0.13, 0.0, 0.032, 0.032, 0.18, -0.11, 0.54, 0.048, 0.046, 1, 0.1);
  b.addLimbZ(0.18, 0.13, 0.0, 0.032, 0.032, 0.18, 0.11, 0.54, 0.048, 0.046, 2, 0.1);
  b.addLimbZ(-0.26, -0.12, 0.0, 0.032, 0.032, -0.24, -0.1, 0.52, 0.052, 0.046, 3, 0.1);
  b.addLimbZ(-0.26, 0.12, 0.0, 0.032, 0.032, -0.24, 0.1, 0.52, 0.052, 0.046, 4, 0.1);
  // Articulated counter-balance tail.
  b.addTaperedSegmentX(-0.34, 0, 0.62, 0.05, 0.05, -0.56, 0, 0.5, 0.02, 0.025, 5, 0.65, 1.0);
}

function buildGlider(b: MeshBuilder): void {
  // Fusiform soaring body centered around z = 0.
  b.addTaperedSegmentX(-0.32, 0, 0.0, 0.06, 0.05, 0.14, 0, 0.01, 0.095, 0.08, 0, 0.0, 0.5);
  b.addTaperedSegmentX(0.14, 0, 0.01, 0.085, 0.07, 0.48, 0, 0.03, 0.02, 0.025, 0, 0.25, 0.9);
  // Left & right two-stage swept cambered wings (inner wing + swept wingtip).
  b.addWingY(-0.18, 0.18, -0.07, 0.02, 0.028, -0.26, 0.05, -0.52, 0.04, 0.02, 1, 0.1, 0.4);
  b.addWingY(-0.26, 0.05, -0.52, 0.04, 0.02, -0.36, -0.12, -0.96, 0.09, 0.01, 1, 0.35, 1.0);
  b.addWingY(-0.18, 0.18, 0.07, 0.02, 0.028, -0.26, 0.05, 0.52, 0.04, 0.02, 2, 0.1, 0.4);
  b.addWingY(-0.26, 0.05, 0.52, 0.04, 0.02, -0.36, -0.12, 0.96, 0.09, 0.01, 2, 0.35, 1.0);
  // Forked tail plane + fin keel.
  b.addWingY(-0.48, -0.28, -0.02, 0.0, 0.014, -0.56, -0.38, -0.24, 0.03, 0.008, 5, 0.6, 1.0);
  b.addWingY(-0.48, -0.28, 0.02, 0.0, 0.014, -0.56, -0.38, 0.24, 0.03, 0.008, 5, 0.6, 1.0);
}

function buildShoaler(b: MeshBuilder): void {
  // Streamlined hydrofoil torso (forward nose + mid hull + caudal peduncle).
  b.addTaperedSegmentX(0.05, 0, 0.0, 0.11, 0.14, 0.48, 0, 0.0, 0.03, 0.04, 0, 0.0, 0.4);
  b.addTaperedSegmentX(-0.28, 0, 0.0, 0.07, 0.1, 0.05, 0, 0.0, 0.11, 0.14, 0, 0.05, 0.55);
  b.addTaperedSegmentX(-0.48, 0, 0.0, 0.028, 0.045, -0.28, 0, 0.0, 0.07, 0.1, 5, 0.35, 0.85);
  // Dorsal fin (accent).
  b.addLimbZ(-0.08, 0.0, 0.11, 0.12, 0.014, -0.2, 0.0, 0.27, 0.05, 0.008, 0, 1.0);
  // Pectoral fins (part 1/2).
  b.addWingY(-0.06, 0.12, -0.08, -0.03, 0.015, -0.22, -0.04, -0.28, -0.08, 0.008, 1, 0.45, 0.9);
  b.addWingY(-0.06, 0.12, 0.08, -0.03, 0.015, -0.22, -0.04, 0.28, -0.08, 0.008, 2, 0.45, 0.9);
  // Vertical caudal fluke (part 5) with lateral wave response.
  b.addLimbZ(-0.56, 0.0, -0.15, 0.09, 0.012, -0.56, 0.0, 0.15, 0.09, 0.012, 5, 1.0);
}

function buildBurrower(b: MeshBuilder): void {
  // Low armored chitinous carapace (z in 0.08..0.46) + head shield + digging claws.
  b.addTaperedSegmentX(-0.28, 0, 0.26, 0.21, 0.15, 0.18, 0, 0.27, 0.22, 0.16, 0, 0.0, 0.55);
  b.addTaperedSegmentX(0.18, 0, 0.25, 0.19, 0.14, 0.42, 0, 0.2, 0.13, 0.09, 0, 0.2, 0.85);
  // Twin heavy digging fore-spades (accent).
  b.addWingY(0.28, 0.54, -0.12, 0.14, 0.025, 0.36, 0.56, -0.25, 0.1, 0.014, 1, 0.7, 1.0);
  b.addWingY(0.28, 0.54, 0.12, 0.14, 0.025, 0.36, 0.56, 0.25, 0.1, 0.014, 2, 0.7, 1.0);
  // Segmented rear abdomen.
  b.addTaperedSegmentX(-0.52, 0, 0.2, 0.11, 0.09, -0.28, 0, 0.25, 0.2, 0.14, 5, 0.25, 0.7);
  // 6 skittering side legs anchored at hull edges down to z = 0.
  b.addLimbZ(0.14, -0.26, 0.0, 0.028, 0.028, 0.14, -0.17, 0.22, 0.036, 0.03, 1, 0.3);
  b.addLimbZ(-0.04, -0.28, 0.0, 0.028, 0.028, -0.04, -0.18, 0.22, 0.036, 0.03, 3, 0.3);
  b.addLimbZ(-0.22, -0.25, 0.0, 0.028, 0.028, -0.22, -0.16, 0.21, 0.036, 0.03, 1, 0.3);
  b.addLimbZ(0.14, 0.26, 0.0, 0.028, 0.028, 0.14, 0.17, 0.22, 0.036, 0.03, 2, 0.3);
  b.addLimbZ(-0.04, 0.28, 0.0, 0.028, 0.028, -0.04, 0.18, 0.22, 0.036, 0.03, 4, 0.3);
  b.addLimbZ(-0.22, 0.25, 0.0, 0.028, 0.028, -0.22, 0.16, 0.21, 0.036, 0.03, 2, 0.3);
}

function buildConstruct(b: MeshBuilder): void {
  // Faceted builder ceramic lower hover chassis (z in 0.24..0.62) + sensor visor bar.
  b.addTaperedSegmentX(-0.28, 0, 0.42, 0.22, 0.16, 0.3, 0, 0.42, 0.18, 0.14, 0, 0.0, 0.25);
  // Glowing builder eye bar at nose (`tone = 1.0`).
  b.addTaperedSegmentX(0.29, 0, 0.43, 0.12, 0.045, 0.34, 0, 0.43, 0.1, 0.04, 0, 1.0, 1.0);
  // Counter-rotating upper sensor crown (`part = 1`).
  b.addLimbZ(-0.02, 0.0, 0.62, 0.14, 0.14, -0.02, 0.0, 0.78, 0.18, 0.18, 1, 0.65);
  b.addLimbZ(-0.02, 0.0, 0.78, 0.18, 0.04, -0.02, 0.0, 0.85, 0.14, 0.03, 1, 1.0);
  // Twin forward maintenance manipulator pylons (`parts 2, 3`).
  b.addTaperedSegmentX(
    0.05,
    -0.24,
    0.34,
    0.045,
    0.045,
    0.44,
    -0.2,
    0.26,
    0.025,
    0.025,
    2,
    0.2,
    0.8,
  );
  b.addTaperedSegmentX(0.05, 0.24, 0.34, 0.045, 0.045, 0.44, 0.2, 0.26, 0.025, 0.025, 3, 0.2, 0.8);
  // Rear directional antenna vane (`part = 5`).
  b.addLimbZ(-0.34, 0.0, 0.48, 0.03, 0.025, -0.44, 0.0, 0.84, 0.015, 0.015, 5, 1.0);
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
 * Builds (and caches) the shared indexed vertex/index atlas covering all 5 fauna body plans.
 * Static VRAM total is ~20 KiB across all 5 archetypes combined.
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
