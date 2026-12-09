// Pure deterministic 3D geometry builder for Niven's Ringworld Rim-Wall Containment Buttresses,
// Jagged Dredged Spill-Mountain Spires, and Sunlit Stratospheric Cloud-Shelf Caps.
//
// Coordinate & winding convention (decision 2026-12-08-render-pass-conventions):
// - Local x: along-wall (`s`) coordinate in `[-0.56, +0.56]` (scaled by `actualCellS`; overlaps
//   ±0.06 past ±0.50 so neighboring sectors form an unbroken Ringworld rim wall).
// - Local y: inward distance from the outer rim wall plane `y = 0` onto the ring floor `y > 0`
//   (scaled by `inwardDepthM`).
// - Local z: normalized altitude (`-0.08..1.03`), scaled by `buttressHeightM` for wall/buttress
//   sub-assemblies (`zoneParam < 0.35`), by `buttressHeightM * spireHeightFrac` for jagged
//   spill-mountain spires (`0.35 <= zoneParam < 0.70`), and positioned around `cloudShelfFrac`
//   for stratospheric cloud-shelf caps (`zoneParam >= 0.75`).
// - Front faces wind CLOCKWISE (`frontFace: 'cw'`, `cullMode: 'back'`) when viewed from outside
//   in the mirrored left-handed camera frame (`(v1 - v0) x (v2 - v0)` points OUTWARD along `n`
//   in right-handed local space, matching `starship-docks` / `sky-riders` / `hero-landmarks`).
// - Zero `Math.random()`.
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

class RimMeshBuilder {
  readonly #verts: number[] = [];
  readonly #indices: number[] = [];

  /**
   * Emits a flat-shaded triangle whose outward normal is oriented along `outwardHint`
   * (verified via `(b - a) x (c - a) · outwardHint > 0`, matching `frontFace: 'cw'` in Arcward's
   * mirrored left-handed `viewProjection`).
   */
  addTri(a: Vec3, b: Vec3, c: Vec3, outwardHint: Vec3, zoneParam: number, matBand: number): void {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];

    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return;

    const dotHint = nx * outwardHint[0] + ny * outwardHint[1] + nz * outwardHint[2];
    let p1 = b;
    let p2 = c;
    if (dotHint < 0) {
      p1 = c;
      p2 = b;
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const invLen = 1 / len;
    nx *= invLen;
    ny *= invLen;
    nz *= invLen;

    const base = this.#verts.length / RIM_SPIRE_VERTEX_FLOATS;
    this.#pushVert(a, nx, ny, nz, zoneParam, matBand);
    this.#pushVert(p1, nx, ny, nz, zoneParam, matBand);
    this.#pushVert(p2, nx, ny, nz, zoneParam, matBand);
    this.#indices.push(base, base + 1, base + 2);
  }

  /** Emits a flat-shaded outward quad `(v0, v1, v2, v3)` split across `(v0,v1,v2)` and `(v0,v2,v3)`. */
  addQuad(
    v0: Vec3,
    v1: Vec3,
    v2: Vec3,
    v3: Vec3,
    outwardHint: Vec3,
    zoneParam: number,
    matBand: number,
  ): void {
    this.addTri(v0, v1, v2, outwardHint, zoneParam, matBand);
    this.addTri(v0, v2, v3, outwardHint, zoneParam, matBand);
  }

  /**
   * Emits a tapered inward-jutting trapezoidal architectural buttress rib extending from
   * `(z0, y0)` at base to `(z1, y1)` at top with beveled front and flank facets.
   */
  addButtressRib(
    cx: number,
    halfWBase: number,
    halfWTop: number,
    yBack: number,
    yFrontBase: number,
    yFrontTop: number,
    z0: number,
    z1: number,
    zoneParam: number,
    matBand: number,
  ): void {
    const bl0: Vec3 = [cx - halfWBase, yBack, z0];
    const br0: Vec3 = [cx + halfWBase, yBack, z0];
    const fl0: Vec3 = [cx - halfWBase * 0.72, yFrontBase, z0];
    const fr0: Vec3 = [cx + halfWBase * 0.72, yFrontBase, z0];

    const bl1: Vec3 = [cx - halfWTop, yBack, z1];
    const br1: Vec3 = [cx + halfWTop, yBack, z1];
    const fl1: Vec3 = [cx - halfWTop * 0.68, yFrontTop, z1];
    const fr1: Vec3 = [cx + halfWTop * 0.68, yFrontTop, z1];

    // Inward front face (+y, slight +z tilt from taper)
    this.addQuad(fl0, fr0, fr1, fl1, [0, 1, 0.25], zoneParam, matBand);
    // Left chamfer flank (-x, +y)
    this.addQuad(bl0, fl0, fl1, bl1, [-0.85, 0.52, 0.1], zoneParam, matBand);
    // Right chamfer flank (+x, +y)
    this.addQuad(fr0, br0, br1, fr1, [0.85, 0.52, 0.1], zoneParam, matBand);
    // Top beveled cap (+z)
    this.addQuad(bl1, fl1, fr1, br1, [0, 0.15, 1], zoneParam, matBand + 0.1);
  }

  /**
   * Emits a faceted jagged pyramidal alpine spill-mountain spire rising from a 5-point base apron
   * (`y` inward toward the ring floor, anchored against `yBack` on the rim wall) up to a razor
   * summit ridge `(peakX, peakY, peakZ)`.
   */
  addJaggedSpire(
    cx: number,
    spanX: number,
    yBack: number,
    yFoot: number,
    zBase: number,
    peakX: number,
    peakY: number,
    peakZ: number,
    shoulderZ: number,
    zoneParam: number,
  ): void {
    const apex: Vec3 = [peakX, peakY, peakZ];
    const midLeft: Vec3 = [cx - spanX * 0.56, yBack + (yFoot - yBack) * 0.52, shoulderZ];
    const midCenter: Vec3 = [
      cx + (peakX - cx) * 0.35,
      yBack + (yFoot - yBack) * 0.68,
      shoulderZ * 0.9,
    ];
    const midRight: Vec3 = [cx + spanX * 0.58, yBack + (yFoot - yBack) * 0.48, shoulderZ * 0.96];

    const footBackL: Vec3 = [cx - spanX, yBack, zBase];
    const footFrontL: Vec3 = [cx - spanX * 0.62, yFoot * 0.88, zBase];
    const footCenter: Vec3 = [cx + (peakX - cx) * 0.2, yFoot, zBase];
    const footFrontR: Vec3 = [cx + spanX * 0.64, yFoot * 0.85, zBase];
    const footBackR: Vec3 = [cx + spanX, yBack, zBase];

    // Upper snow/crag spire facets (matBand = 0.58 catches sunlit frost/granite)
    const backApexL: Vec3 = [cx - spanX * 0.48, yBack, shoulderZ * 1.05];
    const backApexR: Vec3 = [cx + spanX * 0.48, yBack, shoulderZ * 1.02];
    this.addTri(backApexL, midLeft, apex, [-0.65, 0.55, 0.52], zoneParam, 0.58);
    this.addTri(midLeft, midCenter, apex, [-0.3, 0.8, 0.52], zoneParam, 0.58);
    this.addTri(midCenter, midRight, apex, [0.32, 0.78, 0.52], zoneParam, 0.58);
    this.addTri(midRight, backApexR, apex, [0.65, 0.55, 0.52], zoneParam, 0.58);

    // Lower dredged basalt-granite talus apron facets (matBand = 0.35)
    this.addQuad(footBackL, footFrontL, midLeft, backApexL, [-0.72, 0.58, 0.38], zoneParam, 0.35);
    this.addQuad(footFrontL, footCenter, midCenter, midLeft, [-0.34, 0.82, 0.45], zoneParam, 0.35);
    this.addQuad(footCenter, footFrontR, midRight, midCenter, [0.34, 0.82, 0.45], zoneParam, 0.35);
    this.addQuad(footFrontR, footBackR, backApexR, midRight, [0.72, 0.58, 0.38], zoneParam, 0.35);
  }

  /**
   * Emits a sculpted lenticular stratospheric cloud-shelf ribbon hugging the spire shoulders
   * (`zoneParam >= 0.80`, `matBand = 0.90`). Top face catches warm sunlit silver-gold while
   * underside and front bevel show cool atmospheric violet-blue shadowing.
   */
  addCloudShelfTier(
    x0: number,
    x1: number,
    yBack: number,
    yFront: number,
    zCenter: number,
    halfThick: number,
    zoneParam: number,
  ): void {
    const segs = 4;
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      const xa = x0 + (x1 - x0) * t0;
      const xb = x0 + (x1 - x0) * t1;
      const archA = Math.sin(t0 * Math.PI);
      const archB = Math.sin(t1 * Math.PI);

      const yfA = yBack + (yFront - yBack) * (0.55 + 0.45 * archA);
      const yfB = yBack + (yFront - yBack) * (0.55 + 0.45 * archB);
      const zTopA = zCenter + halfThick * (0.55 + 0.65 * archA);
      const zTopB = zCenter + halfThick * (0.55 + 0.65 * archB);
      const zBotA = zCenter - halfThick * (0.4 + 0.35 * archA);
      const zBotB = zCenter - halfThick * (0.4 + 0.35 * archB);

      const backTopA: Vec3 = [xa, yBack, zTopA * 0.98 + zCenter * 0.02];
      const backTopB: Vec3 = [xb, yBack, zTopB * 0.98 + zCenter * 0.02];
      const frontTopA: Vec3 = [xa, yfA * 0.86 + yBack * 0.14, zTopA];
      const frontTopB: Vec3 = [xb, yfB * 0.86 + yBack * 0.14, zTopB];
      const frontRimA: Vec3 = [xa, yfA, zCenter];
      const frontRimB: Vec3 = [xb, yfB, zCenter];
      const frontBotA: Vec3 = [xa, yfA * 0.8 + yBack * 0.2, zBotA];
      const frontBotB: Vec3 = [xb, yfB * 0.8 + yBack * 0.2, zBotB];
      const backBotA: Vec3 = [xa, yBack, zBotA];
      const backBotB: Vec3 = [xb, yBack, zBotB];

      // Sunlit cloud-shelf top (+z)
      this.addQuad(backTopA, frontTopA, frontTopB, backTopB, [0, 0.22, 0.97], zoneParam, 0.9);
      // Forward sunlit upper cloud roll (+y, +z)
      this.addQuad(frontTopA, frontRimA, frontRimB, frontTopB, [0, 0.84, 0.54], zoneParam, 0.9);
      // Forward shadowed lower cloud roll (+y, -z)
      this.addQuad(frontRimA, frontBotA, frontBotB, frontRimB, [0, 0.84, -0.54], zoneParam, 0.9);
      // Shaded cloud-shelf underside (-z)
      this.addQuad(frontBotA, backBotA, backBotB, frontBotB, [0, 0.2, -0.98], zoneParam, 0.9);
    }
  }

  #pushVert(p: Vec3, nx: number, ny: number, nz: number, zoneParam: number, matBand: number): void {
    this.#verts.push(p[0], p[1], p[2], zoneParam, nx, ny, nz, matBand);
  }

  build(): RimSpireMeshData {
    const vertices = new Float32Array(new ArrayBuffer(this.#verts.length * 4));
    vertices.set(this.#verts);
    const indices = new Uint32Array(new ArrayBuffer(this.#indices.length * 4));
    indices.set(this.#indices);
    return {
      vertices,
      indices,
      vertexCount: this.#verts.length / RIM_SPIRE_VERTEX_FLOATS,
      triangleCount: this.#indices.length / 3,
    };
  }
}

/**
 * Builds the deterministic composite Niven Ringworld Rim-Wall Buttress + Jagged Spill-Mountain
 * Spire + Stratospheric Cloud-Shelf Cap unit mesh (`0` `Math.random()`, strictly outward-CW).
 */
export function buildRimSpireMesh(): RimSpireMeshData {
  const b = new RimMeshBuilder();

  // 1. Monumental continuous scrith rim-wall containment curtain (x in [-0.56, +0.56], z in [-0.08, 1.00]).
  // Overlaps ±0.06 past ±0.50 so neighboring sectors fuse seamlessly into a continuous Ringworld wall.
  b.addQuad(
    [-0.56, 0.04, -0.08],
    [0.56, 0.04, -0.08],
    [0.56, 0.02, 0.52],
    [-0.56, 0.02, 0.52],
    [0, 1, 0],
    0.12,
    0.08,
  );
  b.addQuad(
    [-0.56, 0.02, 0.52],
    [0.56, 0.02, 0.52],
    [0.56, 0.0, 1.0],
    [-0.56, 0.0, 1.0],
    [0, 1, 0],
    0.12,
    0.08,
  );
  // Beveled sunlit rim-wall crest lip catching grazing high-altitude sunlight (`matBand = 0.22`).
  b.addQuad(
    [-0.56, 0.0, 1.0],
    [0.56, 0.0, 1.0],
    [0.56, 0.05, 1.02],
    [-0.56, 0.05, 1.02],
    [0, 0.45, 0.89],
    0.18,
    0.22,
  );

  // 2. Three towering tapered scrith containment buttress ribs (central hero rib + twin flank piers).
  b.addButtressRib(0.0, 0.15, 0.065, 0.01, 0.34, 0.095, -0.08, 0.99, 0.15, 0.08);
  b.addButtressRib(-0.36, 0.095, 0.042, 0.01, 0.22, 0.065, -0.08, 0.92, 0.15, 0.08);
  b.addButtressRib(0.36, 0.095, 0.042, 0.01, 0.22, 0.065, -0.08, 0.92, 0.15, 0.08);

  // 3. Horizontal megastructure tension collar bands across the wall (`matBand = 0.22`).
  const collarZs = [0.46, 0.74, 0.93];
  for (const cz of collarZs) {
    const yIn = 0.05 + (1.0 - cz) * 0.06;
    b.addQuad(
      [-0.54, yIn, cz - 0.014],
      [0.54, yIn, cz - 0.014],
      [0.54, yIn, cz + 0.014],
      [-0.54, yIn, cz + 0.014],
      [0, 1, 0.1],
      0.22,
      0.22,
    );
    b.addQuad(
      [-0.54, 0.01, cz + 0.014],
      [-0.54, yIn, cz + 0.014],
      [0.54, yIn, cz + 0.014],
      [0.54, 0.01, cz + 0.014],
      [0, 0.15, 0.98],
      0.22,
      0.22,
    );
  }

  // 4. Jagged dredged Spill-Mountain spires (`zoneParam = 0.48`, height scaled by `spireHeightFrac` in VS):
  // Central hero alpine spire jutting far onto the ring floor + twin asymmetric flanking peaks.
  b.addJaggedSpire(0.02, 0.42, 0.05, 1.0, -0.06, -0.04, 0.28, 1.0, 0.56, 0.48);
  b.addJaggedSpire(-0.34, 0.3, 0.04, 0.78, -0.06, -0.31, 0.24, 0.76, 0.42, 0.48);
  b.addJaggedSpire(0.35, 0.31, 0.04, 0.82, -0.06, 0.38, 0.26, 0.82, 0.45, 0.48);

  // 5. Dual stacked sunlit stratospheric cloud-shelf caps (`zoneParam = 0.86 / 0.94`, `matBand = 0.90`).
  // Collapsed off-screen in vertex shader when `cloudShelfFrac <= 0` (airless rings).
  b.addCloudShelfTier(-0.52, 0.52, 0.12, 0.72, 0.0, 0.055, 0.86);
  b.addCloudShelfTier(-0.36, 0.42, 0.16, 0.58, 0.085, 0.04, 0.94);

  return b.build();
}
