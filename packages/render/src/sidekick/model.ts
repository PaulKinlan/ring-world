// Sculpted SK4 Survey Drone 3D geometry built for ModelPass (`DecodedModel`, 3 LOD levels,
// crease-welded smooth normals via `SmoothMeshBuilder` & `sampleBezierProfile` in
// `../artifacts/lathe.ts`, outward winding matching `MODEL_VERTEX_LAYOUT`, octahedral normals
// via `octEncode`, zero colour baked — material roles resolve dynamically from palettes).
import { type DecodedModel, MODEL_MASK_BYTES, type ModelLodRange } from '@arcward/core';
import { SmoothMeshBuilder, sampleBezierProfile } from '../artifacts/lathe.ts';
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
type RingSpec = readonly [r: number, axis: number, matId: number, ao: number, hard?: boolean];
type StrutStation = readonly [p: Vec3, rx: number, ry: number, matId: number, ao: number];
interface VertexMeta {
  readonly u: number;
  readonly v: number;
  readonly matId: number;
  readonly ao: number;
  readonly wear: number;
}

const TWO_PI = Math.PI * 2;
const clampInt = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(x)));

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm3(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-8 ? [v[0] / len, v[1] / len, v[2] / len] : fallback;
}

class Sk4MeshBuilder {
  readonly #pos: number[] = [];
  readonly #nrm: number[] = [];
  readonly #uv: number[] = [];
  readonly #masks: number[] = [];
  readonly #idx: number[] = [];
  readonly #lods: ModelLodRange[] = [];
  #mb = new SmoothMeshBuilder();
  #meta: VertexMeta[] = [];
  #min: [number, number, number] = [Infinity, Infinity, Infinity];
  #max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  beginLod(): void {
    this.#mb = new SmoothMeshBuilder();
    this.#meta = [];
  }

  endLod(creaseDeg = 64): void {
    const verts: number[] = [];
    const inds: number[] = [];
    this.#mb.flush(verts, inds, creaseDeg);
    const baseVert = this.#pos.length / 3;
    const firstIndex = this.#idx.length;
    const count = Math.floor(verts.length / 8);

    for (let i = 0; i < count; i++) {
      const o = i * 8;
      const x = verts[o] ?? 0;
      const y = verts[o + 1] ?? 0;
      const z = verts[o + 2] ?? 0;
      const meta = this.#meta[Math.round(verts[o + 3] ?? 0)] ?? {
        u: 0.5,
        v: 0.5,
        matId: 0,
        ao: 0.86,
        wear: 0.2,
      };
      this.#pos.push(x, y, z);
      if (x < this.#min[0]) this.#min[0] = x;
      if (y < this.#min[1]) this.#min[1] = y;
      if (z < this.#min[2]) this.#min[2] = z;
      if (x > this.#max[0]) this.#max[0] = x;
      if (y > this.#max[1]) this.#max[1] = y;
      if (z > this.#max[2]) this.#max[2] = z;

      const [ux, uy, uz] = norm3(
        [verts[o + 4] ?? 0, verts[o + 5] ?? 1, verts[o + 6] ?? 0],
        [0, 1, 0],
      );
      const [ex, ey] = octEncode(ux, uy, uz);
      this.#nrm.push(
        clampInt((ex * 2 - 1) * 32767, -32767, 32767),
        clampInt((ey * 2 - 1) * 32767, -32767, 32767),
      );
      this.#uv.push(clampInt(meta.u * 65535, 0, 65535), clampInt(meta.v * 65535, 0, 65535));
      this.#masks.push(
        meta.matId & 0x7,
        clampInt(meta.ao * 255, 0, 255),
        clampInt(meta.wear * 255, 0, 255),
        0,
      );
    }

    for (let i = 0; i < inds.length; i++) this.#idx.push(baseVert + (inds[i] ?? 0));
    this.#lods.push({ firstIndex, indexCount: inds.length });
    this.#meta = [];
  }

  v(
    x: number,
    y: number,
    z: number,
    matId: number,
    ao = 0.88,
    wear = 0.2,
    u = 0.5,
    vC = 0.5,
  ): number {
    const id = this.#meta.length;
    this.#meta.push({ u, v: vC, matId, ao, wear });
    return this.#mb.addVertex(x, y, z, id, matId);
  }

  /** Welded multi-station loft around +Y (zForward=false) or +Z (zForward=true). */
  addLathe(
    c0: number,
    c1: number,
    aspect: number,
    sides: number,
    zForward: boolean,
    stations: readonly RingSpec[],
  ): void {
    if (stations.length < 2) return;
    const nSides = Math.max(5, Math.floor(sides));
    const phase = zForward ? 0 : Math.PI / nSides;
    const pushRing = (st: RingSpec, vFrac: number): number[] => {
      const [r, ax, mat, ao] = st;
      if (r <= 1e-4) {
        const pole = zForward
          ? this.v(c0, c1, ax, mat, ao, 0.16, 0.5, vFrac)
          : this.v(c0, ax, c1, mat, ao, 0.2, 0.5, vFrac);
        return Array.from({ length: nSides }, () => pole);
      }
      const ring: number[] = [];
      for (let i = 0; i < nSides; i++) {
        const a = (i / nSides) * TWO_PI + phase;
        const p = Math.cos(a) * r;
        const q = Math.sin(a) * r * aspect;
        ring.push(
          zForward
            ? this.v(c0 + p, c1 + q, ax, mat, ao, 0.16, i / nSides, vFrac)
            : this.v(c0 + p, ax, c1 + q, mat, ao, 0.2, i / nSides, vFrac),
        );
      }
      return ring;
    };

    let prev = stations[0];
    if (!prev) return;
    let prevRing = pushRing(prev, 0);
    for (let s = 1; s < stations.length; s++) {
      const st = stations[s];
      if (!st) continue;
      const vFrac = s / (stations.length - 1);
      const curRing = pushRing(st, vFrac);
      const da = st[1] - prev[1];
      const dr = st[0] - prev[0];
      const absDa = Math.abs(da);
      const axialHint = absDa < 1e-6 ? (zForward ? 1 : dr <= 0 ? -1 : 1) : da > 0 ? -dr : dr;

      for (let i = 0; i < nSides; i++) {
        const next = (i + 1) % nSides;
        const midA = ((i + 0.5) / nSides) * TWO_PI + phase;
        const rp = Math.cos(midA) * aspect * absDa;
        const rq = Math.sin(midA) * absDa;
        const [hx, hy, hz] = zForward ? [rp, rq, axialHint] : [rp, axialHint, rq];
        if (prev[0] <= 1e-4 && st[0] > 1e-4) {
          this.#mb.addTri(prevRing[0] ?? 0, curRing[next] ?? 0, curRing[i] ?? 0, hx, hy, hz);
        } else if (st[0] <= 1e-4 && prev[0] > 1e-4) {
          this.#mb.addTri(prevRing[i] ?? 0, prevRing[next] ?? 0, curRing[0] ?? 0, hx, hy, hz);
        } else if (prev[0] > 1e-4 && st[0] > 1e-4) {
          this.#mb.addQuad(
            prevRing[i] ?? 0,
            curRing[i] ?? 0,
            curRing[next] ?? 0,
            prevRing[next] ?? 0,
            hx,
            hy,
            hz,
          );
        }
      }
      prevRing = st[4] && s < stations.length - 1 ? pushRing(st, vFrac) : curRing;
      prev = st;
    }
  }

  /** Smooth multi-station loft along an arbitrary 3D polyline with tapered poles (`r = 0`). */
  addLoftedPath(sides: number, stations: readonly StrutStation[]): void {
    if (stations.length < 2) return;
    const nSides = Math.max(5, Math.floor(sides));
    const rings: number[][] = [];
    const axes: { rx: Vec3; ux: Vec3; fwd: Vec3 }[] = [];

    for (let s = 0; s < stations.length; s++) {
      const st = stations[s];
      if (!st) continue;
      const pPrev = stations[Math.max(0, s - 1)]?.[0] ?? st[0];
      const pNext = stations[Math.min(stations.length - 1, s + 1)]?.[0] ?? st[0];
      const fwd = norm3([pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]], [0, 0, 1]);
      const upRef: Vec3 = Math.abs(fwd[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const rx = norm3(cross3(fwd, upRef), [1, 0, 0]);
      const ux = norm3(cross3(rx, fwd), [0, 1, 0]);
      axes.push({ rx, ux, fwd });

      const [pos, radX, radY, mat, ao] = st;
      if (radX <= 1e-4 && radY <= 1e-4) {
        const pole = this.v(pos[0], pos[1], pos[2], mat, ao, 0.22, s / (stations.length - 1), 0.5);
        rings.push(Array.from({ length: nSides }, () => pole));
      } else {
        const ring: number[] = [];
        for (let i = 0; i < nSides; i++) {
          const a = (i / nSides) * TWO_PI + Math.PI / nSides;
          const cx = Math.cos(a) * radX;
          const sy = Math.sin(a) * radY;
          ring.push(
            this.v(
              pos[0] + rx[0] * cx + ux[0] * sy,
              pos[1] + rx[1] * cx + ux[1] * sy,
              pos[2] + rx[2] * cx + ux[2] * sy,
              mat,
              ao,
              0.22,
              s / (stations.length - 1),
              i / nSides,
            ),
          );
        }
        rings.push(ring);
      }
    }

    for (let s = 0; s < stations.length - 1; s++) {
      const a = stations[s];
      const b = stations[s + 1];
      const rA = rings[s];
      const rB = rings[s + 1];
      const ax = axes[s];
      if (!a || !b || !rA || !rB || !ax) continue;
      const pA = a[1] <= 1e-4 && a[2] <= 1e-4;
      const pB = b[1] <= 1e-4 && b[2] <= 1e-4;
      const segLen = Math.hypot(b[0][0] - a[0][0], b[0][1] - a[0][1], b[0][2] - a[0][2]) || 1;
      const dRad = 0.5 * (b[1] - a[1] + (b[2] - a[2]));

      for (let i = 0; i < nSides; i++) {
        const next = (i + 1) % nSides;
        const midA = ((i + 0.5) / nSides) * TWO_PI + Math.PI / nSides;
        const mc = Math.cos(midA) * segLen;
        const ms = Math.sin(midA) * segLen;
        const hx = ax.rx[0] * mc + ax.ux[0] * ms - ax.fwd[0] * dRad;
        const hy = ax.rx[1] * mc + ax.ux[1] * ms - ax.fwd[1] * dRad;
        const hz = ax.rx[2] * mc + ax.ux[2] * ms - ax.fwd[2] * dRad;
        if (pA && !pB) this.#mb.addTri(rA[0] ?? 0, rB[next] ?? 0, rB[i] ?? 0, hx, hy, hz);
        else if (!pA && pB) this.#mb.addTri(rA[i] ?? 0, rA[next] ?? 0, rB[0] ?? 0, hx, hy, hz);
        else if (!pA && !pB)
          this.#mb.addQuad(rA[i] ?? 0, rB[i] ?? 0, rB[next] ?? 0, rA[next] ?? 0, hx, hy, hz);
      }
    }
  }

  /** Split-crescent contoured thruster shroud with beveled lip & tapered rounded tips. */
  addCrescentArc(
    cy: number,
    rIn: number,
    rOut: number,
    halfH: number,
    aStart: number,
    aEnd: number,
    segments: number,
    matBody: number,
    matTip: number,
  ): void {
    const rMid = 0.5 * (rIn + rOut);
    const prof: readonly (readonly [number, number, number, number])[] = [
      [rIn, -halfH, -0.5, -0.8],
      [rIn, halfH, -0.5, 0.8],
      [rOut - 0.022, halfH, 0.15, 0.98],
      [rOut, halfH * 0.62, 0.9, 0.4],
      [rOut, -halfH * 0.62, 0.9, -0.4],
      [rOut - 0.022, -halfH, 0.15, -0.98],
    ];
    const makeRing = (ang: number, t: number, mat: number) => {
      const c = Math.cos(ang);
      const sn = Math.sin(ang);
      const taper = 0.55 + 0.45 * Math.sin(t * Math.PI);
      return prof.map((pt, p) => {
        const rad = rMid + (pt[0] - rMid) * taper;
        return this.v(c * rad, cy + pt[1] * taper, sn * rad, mat, 0.9, 0.24, t, p / prof.length);
      });
    };

    const rings: number[][] = [];
    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      rings.push(makeRing(aStart + (aEnd - aStart) * t, t, matBody));
    }
    for (let s = 0; s < segments; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      if (!r0 || !r1) continue;
      const aMid = aStart + ((aEnd - aStart) * (s + 0.5)) / segments;
      const cMid = Math.cos(aMid);
      const sMid = Math.sin(aMid);
      for (let p = 0; p < prof.length; p++) {
        const pN = (p + 1) % prof.length;
        const aPt = prof[p];
        const bPt = prof[pN];
        if (!aPt || !bPt) continue;
        const outDr = 0.5 * (aPt[2] + bPt[2]);
        const outDy = 0.5 * (aPt[3] + bPt[3]);
        this.#mb.addQuad(
          r0[p] ?? 0,
          r0[pN] ?? 0,
          r1[pN] ?? 0,
          r1[p] ?? 0,
          cMid * outDr,
          outDy,
          sMid * outDr,
        );
      }
    }
    for (const [tEnd, ang, dir] of [
      [0, aStart, -1],
      [1, aEnd, 1],
    ] as const) {
      const c = Math.cos(ang);
      const sn = Math.sin(ang);
      const cap = makeRing(ang, tEnd, matTip);
      const ctr = this.v(c * rMid, cy, sn * rMid, matTip, 0.86, 0.22);
      for (let p = 0; p < prof.length; p++) {
        this.#mb.addTri(ctr, cap[p] ?? 0, cap[(p + 1) % prof.length] ?? 0, -sn * dir, 0, c * dir);
      }
    }
  }

  build(): DecodedModel {
    const min: [number, number, number] = this.#pos.length > 0 ? this.#min : [-0.5, 0, -0.5];
    const max: [number, number, number] = this.#pos.length > 0 ? this.#max : [0.5, 0.5, 0.5];
    let maxR2 = 0;
    for (let i = 0; i < this.#pos.length; i += 3) {
      const px = this.#pos[i] ?? 0;
      const py = this.#pos[i + 1] ?? 0;
      const pz = this.#pos[i + 2] ?? 0;
      const r2 = px * px + py * py + pz * pz;
      if (r2 > maxR2) maxR2 = r2;
    }
    if (this.#masks.length !== (this.#pos.length / 3) * MODEL_MASK_BYTES) {
      throw new Error('SK4 mesh mask byte count mismatch');
    }
    return {
      positions: new Float32Array(this.#pos),
      normalsOct: new Int16Array(this.#nrm),
      uvs: new Uint16Array(this.#uv),
      masks: new Uint8Array(this.#masks),
      indices: new Uint16Array(this.#idx),
      lods: this.#lods,
      boundsM: { min, max, radius: Math.max(0.15, Math.sqrt(maxR2)) },
    };
  }
}

function taperedStrut(
  b: Sk4MeshBuilder,
  p0: Vec3,
  p1: Vec3,
  rx: number,
  ry: number,
  sides: number,
  matId: number,
  ao: number,
): void {
  const lerp3 = (t: number): Vec3 => [
    p0[0] + (p1[0] - p0[0]) * t,
    p0[1] + (p1[1] - p0[1]) * t,
    p0[2] + (p1[2] - p0[2]) * t,
  ];
  b.addLoftedPath(sides, [
    [p0, 0, 0, matId, ao * 0.88],
    [lerp3(0.08), rx * 0.72, ry * 0.72, matId, ao * 0.95],
    [lerp3(0.18), rx, ry, matId, ao],
    [lerp3(0.82), rx, ry, matId, ao],
    [lerp3(0.92), rx * 0.72, ry * 0.72, matId, ao * 0.95],
    [p1, 0, 0, matId, ao * 0.88],
  ]);
}

function bez(
  r0: number,
  z0: number,
  r1: number,
  z1: number,
  r2: number,
  z2: number,
  r3: number,
  z3: number,
  steps: number,
  creaseEnd = false,
) {
  return sampleBezierProfile([{ r0, z0, r1, z1, r2, z2, r3, z3, steps, creaseEnd }]);
}

function appendChassisLod(
  b: Sk4MeshBuilder,
  hullSides: number,
  arcSegs: number,
  bezSteps: number,
): void {
  b.beginLod();
  const lower = bez(0, -0.018, 0.14, -0.015, 0.24, 0.035, 0.278, 0.135, bezSteps, true);
  const upper = bez(0.278, 0.135, 0.26, 0.205, 0.14, 0.252, 0, 0.262, bezSteps);
  b.addLathe(0, -0.01, 1.22, hullSides, false, [
    ...lower.map((s): RingSpec => [s.r, s.z, MAT.secondary, 0.85, s.hardBreak]),
    ...upper.map((s): RingSpec => [s.r, s.z, MAT.primary, 0.94]),
  ]);
  b.addLathe(0, 0.125, 1.0, Math.max(6, hullSides - 2), true, [
    [0.128, 0.16, MAT.trim, 0.84],
    [0.118, 0.215, MAT.accent, 0.92],
    [0.092, 0.258, MAT.trim, 0.88, true],
    [0.068, 0.258, MAT.glass, 0.98, true],
    [0.056, 0.292, MAT.glass, 0.99],
    [0.034, 0.314, MAT.glass, 1.0],
    [0, 0.322, MAT.glass, 1.0],
  ]);
  taperedStrut(b, [0, 0.245, -0.22], [0, 0.31, 0.08], 0.022, 0.04, 6, MAT.marking, 0.95);
  taperedStrut(b, [-0.18, 0.1, 0], [-0.35, 0.09, 0], 0.03, 0.024, 6, MAT.metal, 0.82);
  taperedStrut(b, [0.18, 0.1, 0], [0.35, 0.09, 0], 0.03, 0.024, 6, MAT.metal, 0.82);
  b.addCrescentArc(
    0.09,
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
    0.09,
    0.31,
    0.42,
    0.038,
    Math.PI * 0.64,
    Math.PI * 1.36,
    arcSegs,
    MAT.primary,
    MAT.accent,
  );
  b.endLod(64);
}

function appendSkidsLod(b: Sk4MeshBuilder, strutSides: number, includeToe: boolean): void {
  b.beginLod();
  for (const s of [-1, 1] as const) {
    taperedStrut(
      b,
      [s * 0.14, 0.02, 0.1],
      [s * 0.26, -0.18, 0.13],
      0.02,
      0.02,
      strutSides,
      MAT.metal,
      0.78,
    );
    taperedStrut(
      b,
      [s * 0.14, 0.02, -0.11],
      [s * 0.26, -0.18, -0.13],
      0.02,
      0.02,
      strutSides,
      MAT.metal,
      0.78,
    );
    const blade: StrutStation[] = [
      [[s * 0.26, -0.19, -0.24], 0, 0, MAT.trim, 0.72],
      [[s * 0.26, -0.19, -0.2], 0.024, 0.016, MAT.trim, 0.73],
      [[s * 0.26, -0.19, -0.14], 0.03, 0.022, MAT.trim, 0.74],
      [[s * 0.26, -0.19, 0.16], 0.03, 0.022, MAT.trim, 0.76],
      ...(includeToe
        ? ([
            [[s * 0.26, -0.16, 0.24], 0.026, 0.018, MAT.accent, 0.88],
            [[s * 0.26, -0.125, 0.3], 0, 0, MAT.accent, 0.9],
          ] as const)
        : ([[[s * 0.26, -0.185, 0.23], 0, 0, MAT.trim, 0.74]] as const)),
    ];
    b.addLoftedPath(strutSides, blade);
  }
  b.endLod(72);
}

function appendGimbalLod(b: Sk4MeshBuilder, sides: number, nozzleSteps: number): void {
  b.beginLod();
  const nozzle = bez(0, -0.225, 0.048, -0.195, 0.068, -0.14, 0.078, -0.1, nozzleSteps, true);
  const collar = bez(0.088, -0.1, 0.098, -0.065, 0.106, -0.02, 0.112, 0.02, nozzleSteps);
  b.addLathe(0, 0.055, 1.0, sides, false, [
    ...nozzle.map((s): RingSpec => [s.r, s.z, MAT.accent, 0.95, s.hardBreak]),
    ...collar.map((s): RingSpec => [s.r, s.z, MAT.metal, 0.82]),
  ]);
  b.endLod(64);
}

let cachedModels: readonly DecodedModel[] | null = null;

/**
 * Builds and caches the 3 procedural SK4 Survey Drone sub-models (`[chassis, skids, gimbal]`),
 * each containing 3 LOD levels conforming strictly to `MODEL_VERTEX_LAYOUT` (`@arcward/core`).
 */
export function buildSk4DroneModels(): readonly DecodedModel[] {
  if (cachedModels) return cachedModels;

  const chassis = new Sk4MeshBuilder();
  appendChassisLod(chassis, 14, 12, 4);
  appendChassisLod(chassis, 10, 8, 3);
  appendChassisLod(chassis, 8, 5, 2);

  const skids = new Sk4MeshBuilder();
  appendSkidsLod(skids, 8, true);
  appendSkidsLod(skids, 7, true);
  appendSkidsLod(skids, 6, false);

  const gimbal = new Sk4MeshBuilder();
  appendGimbalLod(gimbal, 12, 4);
  appendGimbalLod(gimbal, 8, 3);
  appendGimbalLod(gimbal, 6, 2);

  cachedModels = [chassis.build(), skids.build(), gimbal.build()];
  return cachedModels;
}
