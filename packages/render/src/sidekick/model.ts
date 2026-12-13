// Procedural SK4 Survey Drone 3D geometry built for ModelPass (`DecodedModel`, 3 LOD levels,
// CCW front faces mapped to CW by model.wgsl.ts, octahedral normals via `octEncode`, zero
// colour baked — material roles resolve dynamically from ring/culture palettes).
import { type DecodedModel, MODEL_MASK_BYTES, type ModelLodRange } from '@arcward/core';
import { octEncode } from '../wgsl/octahedral.ts';

/** Per-model material role map passed to `ModelPass.setModelMaterials`. */
export const SK4_MODEL_ROLES: readonly string[] = [
  'primary', // 0: main alloy carapace
  'secondary', // 1: slate underbelly & bays
  'accent', // 2: survey/ember energy collar & trim stripes
  'metal', // 3: structural titanium shroud arms & skids
  'trim', // 4: dark optic bezel & landing shoe pads
  'glass', // 5: forward cyclops survey lens
  'marking', // 6: dorsal heading spine fin
];

export const SK4_CONCEPT_SKETCH = [
  '       ◇                 ◇           Agent Holo-Badge (Design 37)',
  '   ╭─╭─┴─╮─╮         ╭─╭───╮─╮',
  ' ╭─╯ ╔═══╗ ╰─╮     ╭─╯ ╔═══╗ ╰─╮     Split-crescent ducted shrouds',
  ' │ ╭─╢(◉)╟─╮ │     │   ║(◉)║   │     + cantilevered sapphire lens',
  ' ╰─╯ ╚═╦═╝ ╰─╯     └─┬─╢   ╟─┬─┘',
  '    ░  ║  ░         ╱   ▼*▼   ╲      Flight thruster -> Landed skids',
  '                    └──┴───┴──┘      & ventral dig/survey emitter',
].join('\n');

const MAT = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  glass: 5,
  marking: 6,
} as const;

type Vec3 = readonly [number, number, number];

class Sk4MeshBuilder {
  readonly #pos: number[] = [];
  readonly #nrm: number[] = [];
  readonly #uv: number[] = [];
  readonly #masks: number[] = [];
  readonly #idx: number[] = [];
  readonly #lods: ModelLodRange[] = [];

  #minX = Number.POSITIVE_INFINITY;
  #minY = Number.POSITIVE_INFINITY;
  #minZ = Number.POSITIVE_INFINITY;
  #maxX = Number.NEGATIVE_INFINITY;
  #maxY = Number.NEGATIVE_INFINITY;
  #maxZ = Number.NEGATIVE_INFINITY;

  beginLod(): number {
    return this.#idx.length;
  }

  endLod(firstIndex: number): void {
    this.#lods.push({ firstIndex, indexCount: this.#idx.length - firstIndex });
  }

  #pushVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    matId: number,
    ao: number,
    wear: number,
  ): number {
    const idx = this.#pos.length / 3;
    this.#pos.push(x, y, z);
    if (x < this.#minX) this.#minX = x;
    if (y < this.#minY) this.#minY = y;
    if (z < this.#minZ) this.#minZ = z;
    if (x > this.#maxX) this.#maxX = x;
    if (y > this.#maxY) this.#maxY = y;
    if (z > this.#maxZ) this.#maxZ = z;

    const len = Math.hypot(nx, ny, nz);
    const ux = len > 1e-8 ? nx / len : 0;
    const uy = len > 1e-8 ? ny / len : 1;
    const uz = len > 1e-8 ? nz / len : 0;
    const [ex, ey] = octEncode(ux, uy, uz);
    this.#nrm.push(
      Math.max(-32767, Math.min(32767, Math.round((ex * 2 - 1) * 32767))),
      Math.max(-32767, Math.min(32767, Math.round((ey * 2 - 1) * 32767))),
    );
    this.#uv.push(
      Math.max(0, Math.min(65535, Math.round(u * 65535))),
      Math.max(0, Math.min(65535, Math.round(v * 65535))),
    );
    this.#masks.push(
      matId & 0x7,
      Math.max(0, Math.min(255, Math.round(ao * 255))),
      Math.max(0, Math.min(255, Math.round(wear * 255))),
      0,
    );
    return idx;
  }

  addTriOutward(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    outward: Vec3,
    matId: number,
    ao = 0.86,
    wear = 0.2,
  ): void {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const dot = nx * outward[0] + ny * outward[1] + nz * outward[2];
    let p1 = b;
    let p2 = c;
    if (dot < 0) {
      p1 = c;
      p2 = b;
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const base = this.#pos.length / 3;
    this.#pushVertex(a[0], a[1], a[2], nx, ny, nz, 0.25, 0.25, matId, ao, wear);
    this.#pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, 0.75, 0.25, matId, ao, wear);
    this.#pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, 0.5, 0.75, matId, ao, wear);
    this.#idx.push(base, base + 1, base + 2);
  }

  addQuadOutward(
    p00: Vec3,
    p10: Vec3,
    p11: Vec3,
    p01: Vec3,
    outward: Vec3,
    matId: number,
    ao = 0.86,
    wear = 0.2,
  ): void {
    this.addTriOutward(p00, p10, p11, outward, matId, ao, wear);
    this.addTriOutward(p00, p11, p01, outward, matId, ao, wear);
  }

  /** Closed tapered hexagonal/octagonal prism aligned with the +Y axis (`h` height). */
  addLoftedPrism(
    cx: number,
    yBottom: number,
    yTop: number,
    cz: number,
    rxBottom: number,
    rzBottom: number,
    rxTop: number,
    rzTop: number,
    sides: number,
    matBody: number,
    matTop: number,
    matBottom: number,
    aoSide = 0.88,
  ): void {
    const bot: Vec3[] = [];
    const top: Vec3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + Math.PI / sides;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      bot.push([cx + cs * rxBottom, yBottom, cz + sn * rzBottom]);
      top.push([cx + cs * rxTop, yTop, cz + sn * rzTop]);
    }
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      const b0 = bot[i] as Vec3;
      const b1 = bot[next] as Vec3;
      const t1 = top[next] as Vec3;
      const t0 = top[i] as Vec3;
      const midX = (b0[0] + b1[0] + t1[0] + t0[0]) * 0.25 - cx;
      const midY = (b0[1] + b1[1] + t1[1] + t0[1]) * 0.25 - (yBottom + yTop) * 0.5;
      const midZ = (b0[2] + b1[2] + t1[2] + t0[2]) * 0.25 - cz;
      this.addQuadOutward(b0, b1, t1, t0, [midX, midY * 0.35, midZ], matBody, aoSide, 0.24);
    }
    const topCenter: Vec3 = [cx, yTop, cz];
    const botCenter: Vec3 = [cx, yBottom, cz];
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      this.addTriOutward(
        topCenter,
        top[next] as Vec3,
        top[i] as Vec3,
        [0, 1, 0],
        matTop,
        0.96,
        0.16,
      );
      this.addTriOutward(
        botCenter,
        bot[i] as Vec3,
        bot[next] as Vec3,
        [0, -1, 0],
        matBottom,
        0.68,
        0.28,
      );
    }
  }

  /** Axis-aligned or sheared rectangular strut centered around `[cx, cy, cz]` with extents `(hx, hy, hz)`. */
  addBeam(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    halfW: number,
    halfH: number,
    matId: number,
    ao = 0.8,
  ): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const horizLen = Math.hypot(dx, dz) || 1;
    // Perpendicular horizontal unit normal for beam thickness.
    const px = (-dz / horizLen) * halfW;
    const pz = (dx / horizLen) * halfW;

    const a0: Vec3 = [x0 - px, y0 - halfH, z0 - pz];
    const a1: Vec3 = [x0 + px, y0 - halfH, z0 + pz];
    const a2: Vec3 = [x0 + px, y0 + halfH, z0 + pz];
    const a3: Vec3 = [x0 - px, y0 + halfH, z0 - pz];

    const b0: Vec3 = [x1 - px, y1 - halfH, z1 - pz];
    const b1: Vec3 = [x1 + px, y1 - halfH, z1 + pz];
    const b2: Vec3 = [x1 + px, y1 + halfH, z1 + pz];
    const b3: Vec3 = [x1 - px, y1 + halfH, z1 - pz];

    this.addQuadOutward(a3, a2, b2, b3, [0, 1, 0], matId, Math.min(1, ao + 0.1), 0.2);
    this.addQuadOutward(a0, b0, b1, a1, [0, -1, 0], matId, ao * 0.78, 0.25);
    this.addQuadOutward(a1, b1, b2, a2, [px, 0, pz], matId, ao, 0.2);
    this.addQuadOutward(a0, a3, b3, b0, [-px, 0, -pz], matId, ao, 0.2);
    this.addQuadOutward(a0, a1, a2, a3, [-dx, y0 - y1, -dz], matId, ao, 0.2);
    this.addQuadOutward(b0, b3, b2, b1, [dx, y1 - y0, dz], matId, ao, 0.2);
  }

  /** Split-crescent ducted shroud arc centered at `(cx, cy, cz)`. */
  addCrescentArc(
    cx: number,
    cy: number,
    cz: number,
    rInner: number,
    rOuter: number,
    halfH: number,
    startRad: number,
    endRad: number,
    segments: number,
    matTop: number,
    matRim: number,
  ): void {
    for (let i = 0; i < segments; i++) {
      const a0 = startRad + ((endRad - startRad) * i) / segments;
      const a1 = startRad + ((endRad - startRad) * (i + 1)) / segments;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      const amid = 0.5 * (a0 + a1);
      const nx = Math.cos(amid);
      const nz = Math.sin(amid);

      const it0: Vec3 = [cx + c0 * rInner, cy + halfH, cz + s0 * rInner];
      const ot0: Vec3 = [cx + c0 * rOuter, cy + halfH, cz + s0 * rOuter];
      const ot1: Vec3 = [cx + c1 * rOuter, cy + halfH, cz + s1 * rOuter];
      const it1: Vec3 = [cx + c1 * rInner, cy + halfH, cz + s1 * rInner];

      const ib0: Vec3 = [cx + c0 * rInner, cy - halfH, cz + s0 * rInner];
      const ob0: Vec3 = [cx + c0 * rOuter, cy - halfH, cz + s0 * rOuter];
      const ob1: Vec3 = [cx + c1 * rOuter, cy - halfH, cz + s1 * rOuter];
      const ib1: Vec3 = [cx + c1 * rInner, cy - halfH, cz + s1 * rInner];

      this.addQuadOutward(it0, ot0, ot1, it1, [0, 1, 0], matTop, 0.94, 0.22);
      this.addQuadOutward(ib0, ib1, ob1, ob0, [0, -1, 0], matRim, 0.65, 0.3);
      this.addQuadOutward(ob0, ob1, ot1, ot0, [nx, 0, nz], matTop, 0.88, 0.35);
      this.addQuadOutward(ib0, it0, it1, ib1, [-nx, 0, -nz], matRim, 0.72, 0.15);

      if (i === 0) {
        this.addQuadOutward(ib0, ob0, ot0, it0, [s0, 0, -c0], matRim, 0.82, 0.25);
      }
      if (i === segments - 1) {
        this.addQuadOutward(ib1, it1, ot1, ob1, [-s1, 0, c1], matRim, 0.82, 0.25);
      }
    }
  }

  build(): DecodedModel {
    const minX = Number.isFinite(this.#minX) ? this.#minX : -0.5;
    const minY = Number.isFinite(this.#minY) ? this.#minY : 0;
    const minZ = Number.isFinite(this.#minZ) ? this.#minZ : -0.5;
    const maxX = Number.isFinite(this.#maxX) ? this.#maxX : 0.5;
    const maxY = Number.isFinite(this.#maxY) ? this.#maxY : 0.5;
    const maxZ = Number.isFinite(this.#maxZ) ? this.#maxZ : 0.5;
    let maxR2 = 0;
    for (let i = 0; i < this.#pos.length; i += 3) {
      const px = this.#pos[i] as number;
      const py = this.#pos[i + 1] as number;
      const pz = this.#pos[i + 2] as number;
      const r2 = px * px + py * py + pz * pz;
      if (r2 > maxR2) maxR2 = r2;
    }
    const radius = Math.max(0.15, Math.sqrt(maxR2));
    const expectedMasks = (this.#pos.length / 3) * MODEL_MASK_BYTES;
    if (this.#masks.length !== expectedMasks) {
      throw new Error('SK4 mesh mask byte count mismatch');
    }
    return {
      positions: new Float32Array(this.#pos),
      normalsOct: new Int16Array(this.#nrm),
      uvs: new Uint16Array(this.#uv),
      masks: new Uint8Array(this.#masks),
      indices: new Uint16Array(this.#idx),
      lods: this.#lods,
      boundsM: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        radius,
      },
    };
  }
}

function appendChassisLod(b: Sk4MeshBuilder, hullSides: number, arcSegs: number): void {
  const start = b.beginLod();
  // Core tapered octagonal survey hull.
  b.addLoftedPrism(
    0,
    0.0,
    0.14,
    0,
    0.24,
    0.3,
    0.28,
    0.34,
    hullSides,
    MAT.secondary,
    MAT.primary,
    MAT.secondary,
    0.85,
  );
  // Domed upper sensor carapace.
  b.addLoftedPrism(
    0,
    0.14,
    0.25,
    -0.02,
    0.24,
    0.28,
    0.14,
    0.18,
    hullSides,
    MAT.primary,
    MAT.primary,
    MAT.secondary,
    0.94,
  );
  // Accent chevron nose collar.
  b.addLoftedPrism(
    0,
    0.09,
    0.16,
    0.19,
    0.13,
    0.11,
    0.11,
    0.1,
    Math.max(6, hullSides - 2),
    MAT.trim,
    MAT.accent,
    MAT.trim,
    0.9,
  );
  // Forward sapphire cyclops lens facing +z.
  b.addLoftedPrism(
    0,
    0.09,
    0.15,
    0.28,
    0.065,
    0.065,
    0.052,
    0.052,
    Math.max(6, hullSides - 2),
    MAT.glass,
    MAT.glass,
    MAT.trim,
    0.98,
  );
  // Dorsal heading spine fin (marking color for instant heading clarity).
  b.addBeam(0, 0.24, -0.22, 0, 0.31, 0.08, 0.024, 0.045, MAT.marking, 0.95);
  // Twin port & starboard structural shroud pylons.
  b.addBeam(-0.18, 0.1, 0.0, -0.35, 0.09, 0.0, 0.032, 0.026, MAT.metal, 0.82);
  b.addBeam(0.18, 0.1, 0.0, 0.35, 0.09, 0.0, 0.032, 0.026, MAT.metal, 0.82);
  // Split-crescent outer thruster shrouds wrapping port (+x? no, -x/+x) sides.
  b.addCrescentArc(
    0,
    0.09,
    0,
    0.31,
    0.42,
    0.038,
    -Math.PI * 0.36,
    Math.PI * 0.36,
    arcSegs,
    MAT.primary,
    MAT.accent,
  );
  b.addCrescentArc(
    0,
    0.09,
    0,
    0.31,
    0.42,
    0.038,
    Math.PI * 0.64,
    Math.PI * 1.36,
    arcSegs,
    MAT.primary,
    MAT.accent,
  );
  b.endLod(start);
}

function appendSkidsLod(b: Sk4MeshBuilder, shoeSegs: number): void {
  const start = b.beginLod();
  for (const side of [-1, 1] as const) {
    // Twin splayed struts per ski-shoe.
    b.addBeam(side * 0.14, 0.02, 0.1, side * 0.26, -0.18, 0.13, 0.02, 0.02, MAT.metal, 0.78);
    b.addBeam(side * 0.14, 0.02, -0.11, side * 0.26, -0.18, -0.13, 0.02, 0.02, MAT.metal, 0.78);
    // Curved ski-shoe contact blade.
    b.addBeam(side * 0.26, -0.19, -0.22, side * 0.26, -0.19, 0.22, 0.032, 0.02, MAT.trim, 0.72);
    if (shoeSegs > 4) {
      // Turned-up front toe pad on each landing shoe.
      b.addBeam(side * 0.26, -0.19, 0.2, side * 0.26, -0.13, 0.29, 0.028, 0.016, MAT.accent, 0.88);
    }
  }
  b.endLod(start);
}

function appendGimbalLod(b: Sk4MeshBuilder, sides: number): void {
  const start = b.beginLod();
  b.addLoftedPrism(
    0,
    -0.1,
    0.02,
    0.05,
    0.09,
    0.09,
    0.11,
    0.11,
    sides,
    MAT.metal,
    MAT.secondary,
    MAT.trim,
    0.82,
  );
  b.addLoftedPrism(
    0,
    -0.22,
    -0.1,
    0.06,
    0.032,
    0.032,
    0.078,
    0.078,
    sides,
    MAT.accent,
    MAT.metal,
    MAT.accent,
    0.95,
  );
  b.endLod(start);
}

let cachedModels: readonly DecodedModel[] | null = null;

/**
 * Builds and caches the 3 procedural SK4 Survey Drone sub-models (`[chassis, skids, gimbal]`),
 * each containing 3 LOD levels conforming strictly to `MODEL_VERTEX_LAYOUT` (`@arcward/core`).
 */
export function buildSk4DroneModels(): readonly DecodedModel[] {
  if (cachedModels) return cachedModels;

  const chassis = new Sk4MeshBuilder();
  appendChassisLod(chassis, 10, 10); // LOD0 (~280 tris)
  appendChassisLod(chassis, 8, 6); // LOD1 (~180 tris)
  appendChassisLod(chassis, 6, 4); // LOD2 (~120 tris)

  const skids = new Sk4MeshBuilder();
  appendSkidsLod(skids, 8);
  appendSkidsLod(skids, 6);
  appendSkidsLod(skids, 4);

  const gimbal = new Sk4MeshBuilder();
  appendGimbalLod(gimbal, 8);
  appendGimbalLod(gimbal, 6);
  appendGimbalLod(gimbal, 5);

  cachedModels = [chassis.build(), skids.build(), gimbal.build()];
  return cachedModels;
}
