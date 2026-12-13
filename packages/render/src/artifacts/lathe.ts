// Shared procedural smooth-lathe, cubic-Bezier profile, chamfered-prism, and crease-aware
// normal-welding geometry builder for Ringworld physical artifacts & hero landmarks (#5856).
// Emits 8-float vertices `(x, y, z, tagA, nx, ny, nz, tagB)` with strict outward CW winding
// (`dot(cross(B - A, C - A), outward) > 0`, matching `frontFace: 'cw', cullMode: 'back'`).

const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;

export type Vec3 = readonly [number, number, number];

export interface BezierProfileSegment {
  readonly r0: number;
  readonly z0: number;
  readonly r1: number;
  readonly z1: number;
  readonly r2: number;
  readonly z2: number;
  readonly r3: number;
  readonly z3: number;
  readonly steps: number;
  /** Keep a sharp crease across the end station (`t = 1`) before the next segment. */
  readonly creaseEnd?: boolean;
}

export interface ProfileRingStation {
  readonly r: number;
  readonly z: number;
  /** Optional explicit hard-crease break after this ring. */
  readonly hardBreak?: boolean;
  readonly tagA?: number;
  readonly tagB?: number;
}

interface RawVertex {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tagA: number;
  readonly tagB: number;
}

interface RawTri {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly angA: number;
  readonly angB: number;
  readonly angC: number;
}

function clamp1(x: number): number {
  return Math.max(-1, Math.min(1, x));
}

function cornerAngle(
  ox: number,
  oy: number,
  oz: number,
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
): number {
  const ux = px - ox;
  const uy = py - oy;
  const uz = pz - oz;
  const vx = qx - ox;
  const vy = qy - oy;
  const vz = qz - oz;
  const ul = Math.hypot(ux, uy, uz);
  const vl = Math.hypot(vx, vy, vz);
  if (ul <= 1e-10 || vl <= 1e-10) return 0;
  return Math.acos(clamp1((ux * vx + uy * vy + uz * vz) / (ul * vl)));
}

/**
 * Welded mesh builder accumulating raw vertices and outward-CW triangles, then computing
 * angle-weighted smooth normals across faces meeting within `creaseDeg`.
 */
export class SmoothMeshBuilder {
  readonly #verts: RawVertex[] = [];
  readonly #tris: RawTri[] = [];

  addVertex(x: number, y: number, z: number, tagA: number, tagB: number): number {
    const idx = this.#verts.length;
    this.#verts.push({ x, y, z, tagA, tagB });
    return idx;
  }

  /** Emits an outward CW triangle (`dot(cross(B - A, C - A), hint) > 0`). */
  addTri(i0: number, i1: number, i2: number, hx: number, hy: number, hz: number): void {
    const p0 = this.#verts[i0];
    const p1 = this.#verts[i1];
    const p2 = this.#verts[i2];
    if (!p0 || !p1 || !p2) return;

    const e1x = p1.x - p0.x;
    const e1y = p1.y - p0.y;
    const e1z = p1.z - p0.z;
    const e2x = p2.x - p0.x;
    const e2y = p2.y - p0.y;
    const e2z = p2.z - p0.z;
    let cx = e1y * e2z - e1z * e2y;
    let cy = e1z * e2x - e1x * e2z;
    let cz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(cx, cy, cz);
    if (len <= 1e-10) return;

    const flip = cx * hx + cy * hy + cz * hz < 0;
    const a = i0;
    const b = flip ? i2 : i1;
    const c = flip ? i1 : i2;
    if (flip) {
      cx = -cx;
      cy = -cy;
      cz = -cz;
    }

    const va = p0;
    const vb = flip ? p2 : p1;
    const vc = flip ? p1 : p2;
    const inv = 1 / len;
    this.#tris.push({
      a,
      b,
      c,
      nx: cx * inv,
      ny: cy * inv,
      nz: cz * inv,
      angA: cornerAngle(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z),
      angB: cornerAngle(vb.x, vb.y, vb.z, vc.x, vc.y, vc.z, va.x, va.y, va.z),
      angC: cornerAngle(vc.x, vc.y, vc.z, va.x, va.y, va.z, vb.x, vb.y, vb.z),
    });
  }

  addQuad(
    i0: number,
    i1: number,
    i2: number,
    i3: number,
    hx: number,
    hy: number,
    hz: number,
  ): void {
    this.addTri(i0, i1, i2, hx, hy, hz);
    this.addTri(i0, i2, i3, hx, hy, hz);
  }

  /**
   * Flushes accumulated vertices & triangles into flat interleaved GPU buffers (`stride = 8` floats),
   * welding smooth shared corners and splitting sharp creases (`angle > creaseDeg`).
   */
  flush(outVerts: number[], outIndices: number[], creaseDeg = 50): void {
    const verts = this.#verts;
    const tris = this.#tris;
    if (tris.length === 0) return;

    const creaseCos = Math.cos(Math.max(1, Math.min(179, creaseDeg)) * DEG_TO_RAD);
    const incident: { triIdx: number; angle: number }[][] = Array.from(
      { length: verts.length },
      () => [],
    );
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      if (!t) continue;
      incident[t.a]?.push({ triIdx: ti, angle: t.angA });
      incident[t.b]?.push({ triIdx: ti, angle: t.angB });
      incident[t.c]?.push({ triIdx: ti, angle: t.angC });
    }

    const emitted = new Map<string, number>();

    const emitCorner = (rawIdx: number, triIdx: number): number => {
      const rv = verts[rawIdx];
      const tri = tris[triIdx];
      const inc = incident[rawIdx];
      if (!rv || !tri || !inc) return 0;

      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < inc.length; k++) {
        const ref = inc[k];
        if (!ref) continue;
        const other = tris[ref.triIdx];
        if (!other) continue;
        const d = tri.nx * other.nx + tri.ny * other.ny + tri.nz * other.nz;
        if (d >= creaseCos) {
          const w = ref.angle > 1e-6 ? ref.angle : 1e-3;
          sx += other.nx * w;
          sy += other.ny * w;
          sz += other.nz * w;
        }
      }
      let len = Math.hypot(sx, sy, sz);
      if (len <= 1e-10 || sx * tri.nx + sy * tri.ny + sz * tri.nz <= 1e-6) {
        sx = tri.nx;
        sy = tri.ny;
        sz = tri.nz;
        len = 1;
      }
      const inv = 1 / len;
      const nx = sx * inv;
      const ny = sy * inv;
      const nz = sz * inv;

      const key = `${rawIdx}|${Math.round(nx * 500)}|${Math.round(ny * 500)}|${Math.round(nz * 500)}`;
      const hit = emitted.get(key);
      if (hit !== undefined) return hit;

      const outIdx = Math.floor(outVerts.length / 8);
      outVerts.push(rv.x, rv.y, rv.z, rv.tagA, nx, ny, nz, rv.tagB);
      emitted.set(key, outIdx);
      return outIdx;
    };

    for (let ti = 0; ti < tris.length; ti++) {
      const tri = tris[ti];
      if (!tri) continue;
      outIndices.push(emitCorner(tri.a, ti), emitCorner(tri.b, ti), emitCorner(tri.c, ti));
    }

    this.#verts.length = 0;
    this.#tris.length = 0;
  }
}

/** Evaluates a chain of cubic Bezier `(r, z)` lathe profile segments into discrete rings. */
export function sampleBezierProfile(
  segments: readonly BezierProfileSegment[],
): ProfileRingStation[] {
  const out: ProfileRingStation[] = [];
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    if (!seg) continue;
    const prevSeg = sIdx > 0 ? segments[sIdx - 1] : undefined;
    const steps = Math.max(1, Math.floor(seg.steps));
    const startStep = sIdx === 0 || prevSeg?.creaseEnd ? 0 : 1;
    for (let k = startStep; k <= steps; k++) {
      const t = k / steps;
      const u = 1 - t;
      const u2 = u * u;
      const t2 = t * t;
      const b0 = u2 * u;
      const b1 = 3 * u2 * t;
      const b2 = 3 * u * t2;
      const b3 = t2 * t;
      const r = b0 * seg.r0 + b1 * seg.r1 + b2 * seg.r2 + b3 * seg.r3;
      const z = b0 * seg.z0 + b1 * seg.z1 + b2 * seg.z2 + b3 * seg.z3;
      out.push({
        r: Math.max(0, r),
        z,
        hardBreak: Boolean(seg.creaseEnd && k === steps),
      });
    }
  }
  return out;
}

export interface LatheOptions {
  readonly cx?: number;
  readonly cy?: number;
  readonly sides: number;
  readonly phaseRad?: number;
  readonly stations: readonly ProfileRingStation[];
  readonly tagA: number;
  readonly tagB: number;
  readonly capBottom?: boolean;
  readonly capTop?: boolean;
}

/**
 * Generates an indexed, seam-welded curved surface of revolution around `(cx, cy)` along `+z`.
 * Adjacent stations sharing `hardBreak !== true` reuse ring vertex indices for smooth interpolation;
 * stations with `hardBreak === true` duplicate the ring boundary for crisp intentional crease edges.
 */
export function addLatheSurface(mb: SmoothMeshBuilder, opts: LatheOptions): void {
  const cx = opts.cx ?? 0;
  const cy = opts.cy ?? 0;
  const sides = Math.max(6, Math.floor(opts.sides));
  const phaseRad = opts.phaseRad ?? 0;
  const stations = opts.stations;
  if (stations.length < 2) return;

  const cosTab: number[] = [];
  const sinTab: number[] = [];
  for (let i = 0; i < sides; i++) {
    const a = phaseRad + (i / sides) * TWO_PI;
    cosTab.push(Math.cos(a));
    sinTab.push(Math.sin(a));
  }

  const pushRing = (st: ProfileRingStation): number[] => {
    const tagA = st.tagA ?? opts.tagA;
    const tagB = st.tagB ?? opts.tagB;
    if (st.r <= 1e-4) {
      const pole = mb.addVertex(cx, cy, st.z, tagA, tagB);
      return Array.from({ length: sides }, () => pole);
    }
    const ring: number[] = [];
    for (let i = 0; i < sides; i++) {
      ring.push(
        mb.addVertex(cx + (cosTab[i] ?? 0) * st.r, cy + (sinTab[i] ?? 0) * st.r, st.z, tagA, tagB),
      );
    }
    return ring;
  };

  let prevSt = stations[0];
  if (!prevSt) return;
  let prevRing = pushRing(prevSt);

  if (opts.capBottom && prevSt.r > 1e-4) {
    const botCapRing = pushRing(prevSt);
    const botCenter = mb.addVertex(
      cx,
      cy,
      prevSt.z,
      prevSt.tagA ?? opts.tagA,
      prevSt.tagB ?? opts.tagB,
    );
    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      mb.addTri(botCenter, botCapRing[i] ?? 0, botCapRing[n] ?? 0, 0, 0, -1);
    }
  }

  for (let s = 1; s < stations.length; s++) {
    const st = stations[s];
    if (!st) continue;
    const curRing = pushRing(st);
    const dz = st.z - prevSt.z;
    const dr = st.r - prevSt.r;

    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      const midA = phaseRad + ((i + 0.5) / sides) * TWO_PI;
      const hx = Math.cos(midA) * (dz >= 0 ? 1 : -1);
      const hy = Math.sin(midA) * (dz >= 0 ? 1 : -1);
      const hz = -dr;
      if (prevSt.r <= 1e-4 && st.r > 1e-4) {
        mb.addTri(prevRing[0] ?? 0, curRing[n] ?? 0, curRing[i] ?? 0, hx, hy, hz);
      } else if (st.r <= 1e-4 && prevSt.r > 1e-4) {
        mb.addTri(prevRing[i] ?? 0, prevRing[n] ?? 0, curRing[0] ?? 0, hx, hy, hz);
      } else if (prevSt.r > 1e-4 && st.r > 1e-4) {
        mb.addQuad(
          prevRing[i] ?? 0,
          curRing[i] ?? 0,
          curRing[n] ?? 0,
          prevRing[n] ?? 0,
          hx,
          hy,
          hz,
        );
      }
    }

    if (st.hardBreak && s < stations.length - 1) {
      prevRing = pushRing(st);
    } else {
      prevRing = curRing;
    }
    prevSt = st;
  }

  if (opts.capTop && prevSt.r > 1e-4) {
    const topCapRing = pushRing(prevSt);
    const topCenter = mb.addVertex(
      cx,
      cy,
      prevSt.z,
      prevSt.tagA ?? opts.tagA,
      prevSt.tagB ?? opts.tagB,
    );
    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      mb.addTri(topCenter, topCapRing[n] ?? 0, topCapRing[i] ?? 0, 0, 0, 1);
    }
  }
}

export interface ChamferedPrismOptions {
  readonly cx?: number;
  readonly cy?: number;
  readonly z0: number;
  readonly z1: number;
  readonly rx0: number;
  readonly ry0: number;
  readonly rx1: number;
  readonly ry1: number;
  readonly sides: number;
  readonly phaseRad?: number;
  readonly bevelZ?: number;
  readonly bevelFrac?: number;
  readonly tagA: number;
  readonly tagB: number;
  readonly capBottom?: boolean;
  readonly capTop?: boolean;
  /** Optional subtle radial fluting amplitude inside `[0, 0.14]` on `sides * 2` ring points. */
  readonly fluteDepth?: number;
}

/**
 * Generates an indexed beveled/chamfered prism or fluted shaft with optional bottom & top caps.
 */
export function addChamferedPrismZ(mb: SmoothMeshBuilder, opts: ChamferedPrismOptions): void {
  const cx = opts.cx ?? 0;
  const cy = opts.cy ?? 0;
  const phase = opts.phaseRad ?? 0;
  const sides = Math.max(3, Math.floor(opts.sides));
  const h = opts.z1 - opts.z0;
  if (h <= 1e-4) return;

  const fluteDepth = Math.max(0, Math.min(0.14, opts.fluteDepth ?? 0));
  const ringSegs = fluteDepth > 0 ? sides * 2 : sides;
  const bevelZ = Math.min(h * 0.25, opts.bevelZ ?? Math.min(0.35, h * 0.12));
  const bFrac = Math.max(0, Math.min(0.25, opts.bevelFrac ?? 0.08));

  const ringPoints = (z: number, rx: number, ry: number): number[] => {
    const pts: number[] = [];
    for (let i = 0; i < ringSegs; i++) {
      const a = phase + (i / ringSegs) * TWO_PI;
      const fluteMul = fluteDepth > 0 && i % 2 === 1 ? 1 - fluteDepth : 1;
      pts.push(
        mb.addVertex(
          cx + Math.cos(a) * rx * fluteMul,
          cy + Math.sin(a) * ry * fluteMul,
          z,
          opts.tagA,
          opts.tagB,
        ),
      );
    }
    return pts;
  };

  interface Tier {
    readonly z: number;
    readonly rx: number;
    readonly ry: number;
  }
  const tiers: Tier[] = [];
  if (bevelZ > 1e-4 && bFrac > 1e-4 && opts.capBottom !== false) {
    tiers.push({ z: opts.z0, rx: opts.rx0 * (1 - bFrac), ry: opts.ry0 * (1 - bFrac) });
    tiers.push({ z: opts.z0 + bevelZ, rx: opts.rx0, ry: opts.ry0 });
  } else {
    tiers.push({ z: opts.z0, rx: opts.rx0, ry: opts.ry0 });
  }

  if (bevelZ > 1e-4 && bFrac > 1e-4 && opts.capTop !== false) {
    tiers.push({ z: opts.z1 - bevelZ, rx: opts.rx1, ry: opts.ry1 });
    tiers.push({ z: opts.z1, rx: opts.rx1 * (1 - bFrac), ry: opts.ry1 * (1 - bFrac) });
  } else {
    tiers.push({ z: opts.z1, rx: opts.rx1, ry: opts.ry1 });
  }

  const rings = tiers.map((t) => ringPoints(t.z, t.rx, t.ry));
  for (let t = 0; t < rings.length - 1; t++) {
    const rBot = rings[t];
    const rTop = rings[t + 1];
    const tier0 = tiers[t];
    const tier1 = tiers[t + 1];
    if (!rBot || !rTop || !tier0 || !tier1) continue;
    const dr = (tier1.rx - tier0.rx + (tier1.ry - tier0.ry)) * 0.5;
    const dz = tier1.z - tier0.z;
    for (let i = 0; i < ringSegs; i++) {
      const n = (i + 1) % ringSegs;
      const midA = phase + ((i + 0.5) / ringSegs) * TWO_PI;
      mb.addQuad(
        rBot[i] ?? 0,
        rTop[i] ?? 0,
        rTop[n] ?? 0,
        rBot[n] ?? 0,
        Math.cos(midA) * dz,
        Math.sin(midA) * dz,
        -dr,
      );
    }
  }

  const firstTier = tiers[0];
  const firstRing = rings[0];
  if (
    opts.capBottom !== false &&
    firstTier &&
    firstRing &&
    firstTier.rx > 1e-4 &&
    firstTier.ry > 1e-4
  ) {
    const center = mb.addVertex(cx, cy, firstTier.z, opts.tagA, opts.tagB);
    for (let i = 0; i < ringSegs; i++) {
      mb.addTri(center, firstRing[i] ?? 0, firstRing[(i + 1) % ringSegs] ?? 0, 0, 0, -1);
    }
  }
  const lastTier = tiers[tiers.length - 1];
  const lastRing = rings[rings.length - 1];
  if (opts.capTop !== false && lastTier && lastRing && lastTier.rx > 1e-4 && lastTier.ry > 1e-4) {
    const center = mb.addVertex(cx, cy, lastTier.z, opts.tagA, opts.tagB);
    for (let i = 0; i < ringSegs; i++) {
      mb.addTri(center, lastRing[(i + 1) % ringSegs] ?? 0, lastRing[i] ?? 0, 0, 0, 1);
    }
  }
}
