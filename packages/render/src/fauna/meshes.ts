// High-detail procedural organic & industrial multi-LOD triangle meshes for all 5 ring-native
// fauna body plans (`render-fauna-meshes-v2`, #5228, `?flags=fauna`).
//
// Builds smooth-normal welded spline lofts, cambered airfoils, sculpted ellipsoids, and beveled
// armor/chassis plates in camera-tangent space (`+x` forward, `+y` right, `+z` up, normalized to
// `bodyLength ≈ 1.0`, grounded feet at `z = 0` for `grazer` & `burrower`) with:
//   - verified outward CW winding (`frontFace: 'cw'`)
//   - area-weighted smooth vertex normals with configurable crease-angle hard-edge splits
//   - baked per-vertex ambient occlusion (sky hemisphere + joint/crevice occluders)
//   - body-space `(u, v)` coordinates and anatomical `FAUNA_MATERIAL_ID` regions (`0..7`)
//   - 3 detail levels per species (`LOD0: 1,200–2,800 tris`, `LOD1: ~450`, `LOD2: ~150`)
import {
  FAUNA_BODY_PLANS,
  FAUNA_LOD_COUNT,
  FAUNA_MATERIAL_ID,
  FAUNA_VERTEX_FLOATS,
  type FaunaLodLevel,
  type FaunaMaterialId,
  type FaunaMeshAtlas,
  type FaunaMeshRange,
} from './types.ts';

type Vec3 = readonly [number, number, number];

const TWO_PI = Math.PI * 2;
const DEG = Math.PI / 180;
const MAT = FAUNA_MATERIAL_ID;

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return l > 1e-10 ? [x / l, y / l, z / l] : [0, 0, 1];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

interface AoAnchor {
  readonly pos: Vec3;
  readonly radius: number;
  readonly strength: number;
}

interface RawVertex {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tone: number;
  readonly part: number;
  readonly u: number;
  readonly v: number;
  readonly ao: number;
  readonly mat: FaunaMaterialId;
}

interface RawTri {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly areaNx: number;
  readonly areaNy: number;
  readonly areaNz: number;
}

interface TubeStation {
  readonly pos: Vec3;
  /** Half-width along local frame `right` axis (typically `+y` for X-tubes, `+x` for Z-tubes). */
  readonly rx: number;
  /** Half-height along local frame `up` axis (typically `+z` for X-tubes, `+y` for Z-tubes). */
  readonly ry: number;
  /** Optional asymmetric scale applied to the `+up` (dorsal) half. */
  readonly topScale?: number;
  /** Optional asymmetric scale applied to the `-up` (ventral) half. */
  readonly bottomScale?: number;
  /** Optional cosine dorsal ridge / bulge amplitude (`0` = pure ellipse). */
  readonly ridgeAmp?: number;
  /** Optional squareness / superellipse bevel exponent (`1.0` = ellipse, `0.65` = chamfered). */
  readonly superExp?: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly bellyTone?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly bellyMat?: FaunaMaterialId;
  readonly u?: number;
  readonly ao?: number;
}

interface TubeOptions {
  readonly part: number;
  readonly sides: number;
  /** Catmull-Rom subdivisions per station segment (`1` = linear, `2..3` = smooth spline). */
  readonly subdiv?: number;
  readonly upHint?: Vec3;
  readonly capStart?: 'dome' | 'flat' | 'open';
  readonly capEnd?: 'dome' | 'flat' | 'open';
  readonly domeRings?: number;
  readonly creaseDeg?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly bellyMat?: FaunaMaterialId;
  /** Radial dorsal angle threshold `cos(a) > dorsalCut` that switches to `topMat`. */
  readonly dorsalCut?: number;
  /** Radial ventral angle threshold `cos(a) < bellyCut` that switches to `bellyMat`. */
  readonly bellyCut?: number;
  /** Keep smooth normals across `body`/`belly`/`crest` seams inside one tube. */
  readonly smoothAcrossMats?: boolean;
}

interface FoilStation {
  /** Leading edge position. */
  readonly le: Vec3;
  /** Trailing edge position. */
  readonly te: Vec3;
  /** Thickness (metres in normalized body space). */
  readonly thick: number;
  /** Upper-surface camber fraction of chord (`0.04..0.14`). */
  readonly camber?: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly u: number;
  readonly ao?: number;
}

interface FoilOptions {
  readonly part: number;
  readonly chordSegs: number;
  readonly spanSubdiv?: number;
  readonly upHint?: Vec3;
  readonly creaseDeg?: number;
  readonly capRoot?: boolean;
  readonly capTip?: boolean;
}

interface EllipsoidOptions {
  readonly part: number;
  readonly segU: number;
  readonly segV: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly mat: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly ao?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly roll?: number;
  readonly uStart?: number;
  readonly uEnd?: number;
  /** Optional partial polar cap range in radians (`[0, PI]` = full sphere). */
  readonly phiMin?: number;
  readonly phiMax?: number;
  readonly creaseDeg?: number;
}

/**
 * Welded smooth-normal + crease-split organic mesh builder emitting 12-float (`48 B`) vertices
 * into a shared atlas buffer (`posTone`, `normPart`, `uvAoMat`).
 */
class SculptMeshBuilder {
  readonly verts: number[] = [];
  readonly indices: number[] = [];

  #partVerts: RawVertex[] = [];
  #partTris: RawTri[] = [];
  #aoAnchors: AoAnchor[] = [];
  #meshStartVert = 0;

  get vertexCount(): number {
    return this.verts.length / FAUNA_VERTEX_FLOATS;
  }

  get indexCount(): number {
    return this.indices.length;
  }

  /** Starts a new species/LOD mesh, resetting AO occluder anchors. */
  beginSpeciesMesh(): void {
    this.#aoAnchors = [];
    this.#meshStartVert = this.vertexCount;
  }

  /** Registers an ambient-occlusion crevice/joint anchor baked into this species mesh. */
  addAoAnchor(pos: Vec3, radius: number, strength = 0.45): void {
    this.#aoAnchors.push({ pos, radius, strength });
  }

  /** Finalizes baked AO across all vertices emitted since `beginSpeciesMesh()`. */
  finishSpeciesMesh(groundContactStrength = 0, groundMinZ = false): void {
    const endVert = this.vertexCount;
    const anchors = this.#aoAnchors;
    for (let v = this.#meshStartVert; v < endVert; v++) {
      const base = v * FAUNA_VERTEX_FLOATS;
      const x = this.verts[base] as number;
      const y = this.verts[base + 1] as number;
      let z = this.verts[base + 2] as number;
      if (groundMinZ && z < 0) {
        z = 0;
        this.verts[base + 2] = 0;
      }
      const nz = this.verts[base + 6] as number;
      const baseAo = this.verts[base + 10] as number;
      const mat = this.verts[base + 11] as number;

      // Emissive optics stay self-lit (`ao = 1.0`).
      if (mat === MAT.emissive) {
        this.verts[base + 10] = 1;
        continue;
      }

      // Sky-hemisphere tilt softly darkens downward-facing bellies & under-wings.
      let ao = baseAo * (0.66 + 0.34 * smoothstep(-0.9, 0.35, nz));

      // Joint / visor / carapace crevice anchors.
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i] as AoAnchor;
        const dx = x - a.pos[0];
        const dy = y - a.pos[1];
        const dz = z - a.pos[2];
        const dSq = dx * dx + dy * dy + dz * dz;
        const rSq = a.radius * a.radius;
        if (dSq < rSq * 4) {
          const atten = Math.exp(-dSq / (2 * rSq));
          ao *= 1 - a.strength * atten;
        }
      }

      // Ground contact bounce darkening near z = 0 for grounded creatures.
      if (groundContactStrength > 0 && z < 0.14) {
        const nearGround = 1 - smoothstep(0.0, 0.14, Math.max(0, z));
        ao *= 1 - groundContactStrength * nearGround * (0.4 + 0.6 * clamp01(-nz * 0.5 + 0.5));
      }

      this.verts[base + 10] = Math.max(0.18, Math.min(1, ao));
    }
  }

  #beginPart(): void {
    this.#partVerts = [];
    this.#partTris = [];
  }

  #pushRaw(
    x: number,
    y: number,
    z: number,
    tone: number,
    part: number,
    u: number,
    v: number,
    ao: number,
    mat: FaunaMaterialId,
  ): number {
    const id = this.#partVerts.length;
    this.#partVerts.push({
      x,
      y,
      z,
      tone: clamp01(tone),
      part,
      u: clamp01(u),
      v: clamp01(v),
      ao: clamp01(ao),
      mat,
    });
    return id;
  }

  /** Emits an outward-oriented triangle into the active part buffer (`dot(e1×e2, hint) > 0`). */
  #addRawTri(i0: number, i1: number, i2: number, hint: Vec3): void {
    const p0 = this.#partVerts[i0];
    const p1 = this.#partVerts[i1];
    const p2 = this.#partVerts[i2];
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

    const flip = cx * hint[0] + cy * hint[1] + cz * hint[2] < 0;
    const a = i0;
    const b = flip ? i2 : i1;
    const c = flip ? i1 : i2;
    if (flip) {
      cx = -cx;
      cy = -cy;
      cz = -cz;
    }
    const inv = 1 / len;
    this.#partTris.push({
      a,
      b,
      c,
      nx: cx * inv,
      ny: cy * inv,
      nz: cz * inv,
      areaNx: cx,
      areaNy: cy,
      areaNz: cz,
    });
  }

  #addRawQuad(i0: number, i1: number, i2: number, i3: number, hint: Vec3): void {
    this.#addRawTri(i0, i1, i2, hint);
    this.#addRawTri(i0, i2, i3, hint);
  }

  /**
   * Computes crease-aware area-weighted smooth normals for the active part and flushes welded
   * 12-float vertices + indices into the shared atlas. Guarantees `dot(faceNormal, vertNormal) > 0`.
   */
  #flushPart(creaseDeg = 52): void {
    const rawVerts = this.#partVerts;
    const tris = this.#partTris;
    if (tris.length === 0) return;

    const creaseCos = Math.cos(Math.max(1, Math.min(179, creaseDeg)) * DEG);
    const incident: number[][] = Array.from({ length: rawVerts.length }, () => []);
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti] as RawTri;
      incident[t.a]?.push(ti);
      incident[t.b]?.push(ti);
      incident[t.c]?.push(ti);
    }

    // Map `(rawVertIdx, quantizedNormal)` -> emitted atlas vertex index for smooth welding.
    const emittedPerRaw = new Map<string, number>();

    const emitCorner = (rawIdx: number, triIdx: number): number => {
      const rv = rawVerts[rawIdx] as RawVertex;
      const tri = tris[triIdx] as RawTri;
      const inc = incident[rawIdx] as number[];

      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < inc.length; k++) {
        const other = tris[inc[k] as number] as RawTri;
        const d = tri.nx * other.nx + tri.ny * other.ny + tri.nz * other.nz;
        if (d >= creaseCos) {
          sx += other.areaNx;
          sy += other.areaNy;
          sz += other.areaNz;
        }
      }
      let len = Math.hypot(sx, sy, sz);
      // Fallback to face normal if opposing triangles cancelled out or flipped against `tri`.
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
      const existing = emittedPerRaw.get(key);
      if (existing !== undefined) return existing;

      const outIdx = this.vertexCount;
      this.verts.push(rv.x, rv.y, rv.z, rv.tone, nx, ny, nz, rv.part, rv.u, rv.v, rv.ao, rv.mat);
      emittedPerRaw.set(key, outIdx);
      return outIdx;
    };

    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti] as RawTri;
      const ea = emitCorner(t.a, ti);
      const eb = emitCorner(t.b, ti);
      const ec = emitCorner(t.c, ti);
      this.indices.push(ea, eb, ec);
    }

    this.#partVerts = [];
    this.#partTris = [];
  }

  /**
   * Builds a smooth welded 3D spline tube with parallel-transport frames, asymmetric dorsal/ventral
   * cross-sections, optional rounded dome caps, and crease-aware smooth normals.
   */
  addSplineTube(control: readonly TubeStation[], opts: TubeOptions): void {
    if (control.length < 2 || opts.sides < 3) return;
    const subdiv = Math.max(1, Math.floor(opts.subdiv ?? 1));
    const sides = Math.max(3, Math.floor(opts.sides));
    const defaultMat = opts.mat ?? MAT.body;
    const dorsalCut = opts.dorsalCut ?? 0.72;
    const bellyCut = opts.bellyCut ?? -0.42;

    // 1. Resample control stations via Catmull-Rom when subdiv > 1.
    const stations: TubeStation[] = [];
    const nCtrl = control.length;
    for (let i = 0; i < nCtrl - 1; i++) {
      const s0 = control[Math.max(0, i - 1)] as TubeStation;
      const s1 = control[i] as TubeStation;
      const s2 = control[i + 1] as TubeStation;
      const s3 = control[Math.min(nCtrl - 1, i + 2)] as TubeStation;
      const steps = i === nCtrl - 2 ? subdiv : subdiv;
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        if (k === 0) {
          stations.push(s1);
        } else {
          const rx = Math.max(0.002, catmullRom(s0.rx, s1.rx, s2.rx, s3.rx, t));
          const ry = Math.max(0.002, catmullRom(s0.ry, s1.ry, s2.ry, s3.ry, t));
          const u1 = s1.u ?? i / Math.max(1, nCtrl - 1);
          const u2 = s2.u ?? (i + 1) / Math.max(1, nCtrl - 1);
          const src = t < 0.5 ? s1 : s2;
          stations.push({
            pos: [
              catmullRom(s0.pos[0], s1.pos[0], s2.pos[0], s3.pos[0], t),
              catmullRom(s0.pos[1], s1.pos[1], s2.pos[1], s3.pos[1], t),
              catmullRom(s0.pos[2], s1.pos[2], s2.pos[2], s3.pos[2], t),
            ],
            rx,
            ry,
            topScale: (s1.topScale ?? 1) + ((s2.topScale ?? 1) - (s1.topScale ?? 1)) * t,
            bottomScale:
              (s1.bottomScale ?? 1) + ((s2.bottomScale ?? 1) - (s1.bottomScale ?? 1)) * t,
            ridgeAmp: (s1.ridgeAmp ?? 0) + ((s2.ridgeAmp ?? 0) - (s1.ridgeAmp ?? 0)) * t,
            superExp: (s1.superExp ?? 1) + ((s2.superExp ?? 1) - (s1.superExp ?? 1)) * t,
            tone: s1.tone + (s2.tone - s1.tone) * t,
            topTone:
              (s1.topTone ?? s1.tone) + ((s2.topTone ?? s2.tone) - (s1.topTone ?? s1.tone)) * t,
            bellyTone:
              (s1.bellyTone ?? s1.tone) +
              ((s2.bellyTone ?? s2.tone) - (s1.bellyTone ?? s1.tone)) * t,
            mat: src.mat,
            topMat: src.topMat,
            bellyMat: src.bellyMat,
            u: u1 + (u2 - u1) * t,
            ao: (s1.ao ?? 1) + ((s2.ao ?? 1) - (s1.ao ?? 1)) * t,
          });
        }
      }
    }
    stations.push(control[nCtrl - 1] as TubeStation);

    // 2. Compute smooth parallel-transport frames (tangent, right, up) along stations.
    const tangents: Vec3[] = [];
    for (let i = 0; i < stations.length; i++) {
      const prev = (stations[Math.max(0, i - 1)] as TubeStation).pos;
      const next = (stations[Math.min(stations.length - 1, i + 1)] as TubeStation).pos;
      tangents.push(normalize3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]));
    }

    const ups: Vec3[] = [];
    const rights: Vec3[] = [];
    const initUp = opts.upHint ?? [0, 0, 1];
    for (let i = 0; i < stations.length; i++) {
      const T = tangents[i] as Vec3;
      let refUp = i === 0 ? initUp : (ups[i - 1] as Vec3);
      // Project refUp orthogonal to T; fall back to alternate axis if parallel.
      let d = dot3(refUp, T);
      if (Math.abs(d) > 0.98) {
        refUp = Math.abs(T[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        d = dot3(refUp, T);
      }
      const U = normalize3(refUp[0] - T[0] * d, refUp[1] - T[1] * d, refUp[2] - T[2] * d);
      const R = normalize3(...cross3(T, U));
      // Ensure right-handed basis `(T, R, U)` where `cross(R, U) = T`.
      const U2 = normalize3(...cross3(R, T));
      rights.push(R);
      ups.push(U2);
    }

    // 3. Optionally prepend/append tapered dome cap rings so ends are rounded, not pinched.
    const capStart = opts.capStart ?? 'dome';
    const capEnd = opts.capEnd ?? 'dome';
    const domeRings = Math.max(1, Math.floor(opts.domeRings ?? (sides >= 12 ? 2 : 1)));

    const allStations: {
      st: TubeStation;
      T: Vec3;
      R: Vec3;
      U: Vec3;
      center: Vec3;
    }[] = [];

    const firstSt = stations[0] as TubeStation;
    const firstT = tangents[0] as Vec3;
    const firstR = rights[0] as Vec3;
    const firstU = ups[0] as Vec3;
    if (capStart === 'dome') {
      const capDepth = Math.min(firstSt.rx, firstSt.ry) * 0.72;
      for (let d = domeRings; d >= 1; d--) {
        const ang = (d / (domeRings + 1)) * (Math.PI * 0.5);
        const scale = Math.cos(ang);
        const offset = Math.sin(ang) * capDepth;
        const pos: Vec3 = [
          firstSt.pos[0] - firstT[0] * offset,
          firstSt.pos[1] - firstT[1] * offset,
          firstSt.pos[2] - firstT[2] * offset,
        ];
        allStations.push({
          st: {
            ...firstSt,
            pos,
            rx: Math.max(0.0015, firstSt.rx * scale),
            ry: Math.max(0.0015, firstSt.ry * scale),
          },
          T: firstT,
          R: firstR,
          U: firstU,
          center: pos,
        });
      }
    }

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i] as TubeStation;
      allStations.push({
        st,
        T: tangents[i] as Vec3,
        R: rights[i] as Vec3,
        U: ups[i] as Vec3,
        center: st.pos,
      });
    }

    const lastIdx = stations.length - 1;
    const lastSt = stations[lastIdx] as TubeStation;
    const lastT = tangents[lastIdx] as Vec3;
    const lastR = rights[lastIdx] as Vec3;
    const lastU = ups[lastIdx] as Vec3;
    if (capEnd === 'dome') {
      const capDepth = Math.min(lastSt.rx, lastSt.ry) * 0.72;
      for (let d = 1; d <= domeRings; d++) {
        const ang = (d / (domeRings + 1)) * (Math.PI * 0.5);
        const scale = Math.cos(ang);
        const offset = Math.sin(ang) * capDepth;
        const pos: Vec3 = [
          lastSt.pos[0] + lastT[0] * offset,
          lastSt.pos[1] + lastT[1] * offset,
          lastSt.pos[2] + lastT[2] * offset,
        ];
        allStations.push({
          st: {
            ...lastSt,
            pos,
            rx: Math.max(0.0015, lastSt.rx * scale),
            ry: Math.max(0.0015, lastSt.ry * scale),
          },
          T: lastT,
          R: lastR,
          U: lastU,
          center: pos,
        });
      }
    }

    // 4. Emit welded ring vertices and side quads.
    this.#beginPart();
    const ringVerts: number[][] = [];
    const ringDirs: Vec3[][] = [];

    for (let s = 0; s < allStations.length; s++) {
      const { st, R, U } = allStations[s] as (typeof allStations)[number];
      const uCoord = st.u ?? s / Math.max(1, allStations.length - 1);
      const topScale = st.topScale ?? 1;
      const botScale = st.bottomScale ?? 1;
      const ridge = st.ridgeAmp ?? 0;
      const exp = st.superExp ?? 1;
      const stMat = st.mat ?? defaultMat;
      const stTopMat = st.topMat ?? opts.topMat ?? stMat;
      const stBellyMat = st.bellyMat ?? opts.bellyMat ?? stMat;
      const stTopTone = st.topTone ?? st.tone;
      const stBellyTone = st.bellyTone ?? st.tone;
      const stAo = st.ao ?? 1;

      const ids: number[] = [];
      const dirs: Vec3[] = [];
      for (let k = 0; k < sides; k++) {
        // Angle 0 = dorsal (+U), stepping clockwise around +R -> -U -> -R.
        const a = (k / sides) * TWO_PI;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const sSin = exp === 1 ? sinA : Math.sign(sinA) * Math.abs(sinA) ** exp;
        const sCos = exp === 1 ? cosA : Math.sign(cosA) * Math.abs(cosA) ** exp;
        const vScale = sCos >= 0 ? topScale : botScale;
        const ridgeBoost = ridge > 0 && cosA > 0 ? ridge * cosA * cosA * cosA : 0;

        const lr = st.rx * sSin;
        const lu = st.ry * sCos * vScale + ridgeBoost;
        const px = st.pos[0] + R[0] * lr + U[0] * lu;
        const py = st.pos[1] + R[1] * lr + U[1] * lu;
        const pz = st.pos[2] + R[2] * lr + U[2] * lu;

        const dorsalW = Math.max(0, cosA);
        const bellyW = Math.max(0, -cosA);
        const tone =
          cosA >= 0
            ? st.tone + (stTopTone - st.tone) * dorsalW
            : st.tone + (stBellyTone - st.tone) * bellyW;
        const mat = cosA > dorsalCut ? stTopMat : cosA < bellyCut ? stBellyMat : stMat;
        const vCoord = 0.5 + 0.5 * cosA; // 0 = belly, 0.5 = flank, 1 = dorsal crest

        ids.push(this.#pushRaw(px, py, pz, tone, opts.part, uCoord, vCoord, stAo, mat));
        dirs.push(
          normalize3(
            R[0] * sinA + U[0] * cosA,
            R[1] * sinA + U[1] * cosA,
            R[2] * sinA + U[2] * cosA,
          ),
        );
      }
      ringVerts.push(ids);
      ringDirs.push(dirs);
    }

    for (let s = 0; s < ringVerts.length - 1; s++) {
      const r0 = ringVerts[s] as number[];
      const r1 = ringVerts[s + 1] as number[];
      const d0 = ringDirs[s] as Vec3[];
      const d1 = ringDirs[s + 1] as Vec3[];
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        const a0 = d0[k] as Vec3;
        const a1 = d0[kn] as Vec3;
        const b0 = d1[k] as Vec3;
        const b1 = d1[kn] as Vec3;
        const hint: Vec3 = [
          a0[0] + a1[0] + b0[0] + b1[0],
          a0[1] + a1[1] + b0[1] + b1[1],
          a0[2] + a1[2] + b0[2] + b1[2],
        ];
        this.#addRawQuad(
          r0[k] as number,
          r1[k] as number,
          r1[kn] as number,
          r0[kn] as number,
          hint,
        );
      }
    }

    // 5. Close start & end poles cleanly.
    if (capStart !== 'open') {
      const capDepth = capStart === 'dome' ? Math.min(firstSt.rx, firstSt.ry) * 0.72 : 0;
      const polePos: Vec3 = [
        firstSt.pos[0] - firstT[0] * capDepth,
        firstSt.pos[1] - firstT[1] * capDepth,
        firstSt.pos[2] - firstT[2] * capDepth,
      ];
      const poleId = this.#pushRaw(
        polePos[0],
        polePos[1],
        polePos[2],
        firstSt.tone,
        opts.part,
        firstSt.u ?? 0,
        0.5,
        firstSt.ao ?? 1,
        firstSt.mat ?? defaultMat,
      );
      const rStart = ringVerts[0] as number[];
      const hintStart: Vec3 = [-firstT[0], -firstT[1], -firstT[2]];
      for (let k = 0; k < sides; k++) {
        this.#addRawTri(poleId, rStart[(k + 1) % sides] as number, rStart[k] as number, hintStart);
      }
    }
    if (capEnd !== 'open') {
      const capDepth = capEnd === 'dome' ? Math.min(lastSt.rx, lastSt.ry) * 0.72 : 0;
      const polePos: Vec3 = [
        lastSt.pos[0] + lastT[0] * capDepth,
        lastSt.pos[1] + lastT[1] * capDepth,
        lastSt.pos[2] + lastT[2] * capDepth,
      ];
      const poleId = this.#pushRaw(
        polePos[0],
        polePos[1],
        polePos[2],
        lastSt.topTone ?? lastSt.tone,
        opts.part,
        lastSt.u ?? 1,
        0.5,
        lastSt.ao ?? 1,
        lastSt.topMat ?? lastSt.mat ?? defaultMat,
      );
      const rEnd = ringVerts[ringVerts.length - 1] as number[];
      const hintEnd: Vec3 = [lastT[0], lastT[1], lastT[2]];
      for (let k = 0; k < sides; k++) {
        this.#addRawTri(poleId, rEnd[k] as number, rEnd[(k + 1) % sides] as number, hintEnd);
      }
    }

    this.#flushPart(opts.creaseDeg ?? 54);
  }

  /**
   * Builds a smooth UV-ellipsoid (for glossy eyes, visor domes, optic cores, and joint caps).
   */
  addEllipsoid(center: Vec3, radii: Vec3, opts: EllipsoidOptions): void {
    const segU = Math.max(6, Math.floor(opts.segU));
    const segV = Math.max(4, Math.floor(opts.segV));
    const phiMin = opts.phiMin ?? 0;
    const phiMax = opts.phiMax ?? Math.PI;
    const cy = Math.cos(opts.yaw ?? 0);
    const sy = Math.sin(opts.yaw ?? 0);
    const cp = Math.cos(opts.pitch ?? 0);
    const sp = Math.sin(opts.pitch ?? 0);
    const cr = Math.cos(opts.roll ?? 0);
    const sr = Math.sin(opts.roll ?? 0);

    const xform = (lx: number, ly: number, lz: number): Vec3 => {
      // Roll (X) -> Pitch (Y) -> Yaw (Z)
      const y1 = ly * cr - lz * sr;
      const z1 = ly * sr + lz * cr;
      const x2 = lx * cp + z1 * sp;
      const z2 = -lx * sp + z1 * cp;
      return [center[0] + x2 * cy - y1 * sy, center[1] + x2 * sy + y1 * cy, center[2] + z2];
    };

    this.#beginPart();
    const rings: number[][] = [];
    const dirs: Vec3[][] = [];
    const uStart = opts.uStart ?? 0;
    const uEnd = opts.uEnd ?? 1;
    const ao = opts.ao ?? 1;
    const topTone = opts.topTone ?? opts.tone;
    const topMat = opts.topMat ?? opts.mat;

    for (let iv = 0; iv <= segV; iv++) {
      const f = iv / segV;
      const phi = phiMin + (phiMax - phiMin) * f;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const ring: number[] = [];
      const rDirs: Vec3[] = [];
      for (let iu = 0; iu < segU; iu++) {
        const theta = (iu / segU) * TWO_PI;
        const ux = sinPhi * Math.cos(theta);
        const uy = sinPhi * Math.sin(theta);
        const uz = cosPhi;
        const p = xform(ux * radii[0], uy * radii[1], uz * radii[2]);
        const d = normalize3(p[0] - center[0], p[1] - center[1], p[2] - center[2]);
        const dorsalW = Math.max(0, uz);
        const tone = opts.tone + (topTone - opts.tone) * dorsalW;
        const mat = uz > 0.65 ? topMat : opts.mat;
        ring.push(
          this.#pushRaw(
            p[0],
            p[1],
            p[2],
            tone,
            opts.part,
            uStart + (uEnd - uStart) * (0.5 + 0.5 * ux),
            0.5 + 0.5 * uz,
            ao,
            mat,
          ),
        );
        rDirs.push(d);
      }
      rings.push(ring);
      dirs.push(rDirs);
    }

    for (let iv = 0; iv < segV; iv++) {
      const r0 = rings[iv] as number[];
      const r1 = rings[iv + 1] as number[];
      const d0 = dirs[iv] as Vec3[];
      const d1 = dirs[iv + 1] as Vec3[];
      const isTopPole = iv === 0 && phiMin <= 1e-4;
      const isBotPole = iv === segV - 1 && phiMax >= Math.PI - 1e-4;
      for (let iu = 0; iu < segU; iu++) {
        const inxt = (iu + 1) % segU;
        const a0 = d0[iu] as Vec3;
        const a1 = d0[inxt] as Vec3;
        const b0 = d1[iu] as Vec3;
        const b1 = d1[inxt] as Vec3;
        const hint: Vec3 = [
          a0[0] + a1[0] + b0[0] + b1[0],
          a0[1] + a1[1] + b0[1] + b1[1],
          a0[2] + a1[2] + b0[2] + b1[2],
        ];
        if (isTopPole) {
          this.#addRawTri(r0[0] as number, r1[inxt] as number, r1[iu] as number, hint);
        } else if (isBotPole) {
          this.#addRawTri(r0[iu] as number, r0[inxt] as number, r1[0] as number, hint);
        } else {
          this.#addRawQuad(
            r0[iu] as number,
            r0[inxt] as number,
            r1[inxt] as number,
            r1[iu] as number,
            hint,
          );
        }
      }
    }

    this.#flushPart(opts.creaseDeg ?? 65);
  }

  /**
   * Builds a smooth cambered NACA-style airfoil/wing/fin/feather swept across span stations.
   */
  addCamberedFoil(control: readonly FoilStation[], opts: FoilOptions): void {
    if (control.length < 2) return;
    const chordSegs = Math.max(2, Math.floor(opts.chordSegs));
    const spanSubdiv = Math.max(1, Math.floor(opts.spanSubdiv ?? 1));

    const stations: FoilStation[] = [];
    for (let i = 0; i < control.length - 1; i++) {
      const a = control[i] as FoilStation;
      const b = control[i + 1] as FoilStation;
      for (let k = 0; k < spanSubdiv; k++) {
        const t = k / spanSubdiv;
        stations.push({
          le: [
            a.le[0] + (b.le[0] - a.le[0]) * t,
            a.le[1] + (b.le[1] - a.le[1]) * t,
            a.le[2] + (b.le[2] - a.le[2]) * t,
          ],
          te: [
            a.te[0] + (b.te[0] - a.te[0]) * t,
            a.te[1] + (b.te[1] - a.te[1]) * t,
            a.te[2] + (b.te[2] - a.te[2]) * t,
          ],
          thick: a.thick + (b.thick - a.thick) * t,
          camber: (a.camber ?? 0.06) + ((b.camber ?? 0.06) - (a.camber ?? 0.06)) * t,
          tone: a.tone + (b.tone - a.tone) * t,
          topTone: (a.topTone ?? a.tone) + ((b.topTone ?? b.tone) - (a.topTone ?? a.tone)) * t,
          mat: t < 0.5 ? a.mat : b.mat,
          topMat: t < 0.5 ? a.topMat : b.topMat,
          u: a.u + (b.u - a.u) * t,
          ao: (a.ao ?? 1) + ((b.ao ?? 1) - (a.ao ?? 1)) * t,
        });
      }
    }
    stations.push(control[control.length - 1] as FoilStation);

    // Compute consistent airfoil thickness normal from chord × span.
    const first = stations[0] as FoilStation;
    const last = stations[stations.length - 1] as FoilStation;
    const spanDir = normalize3(
      last.le[0] - first.le[0],
      last.le[1] - first.le[1],
      last.le[2] - first.le[2],
    );
    const chordDir0 = normalize3(
      first.le[0] - first.te[0],
      first.le[1] - first.te[1],
      first.le[2] - first.te[2],
    );
    let foilUp = normalize3(...cross3(chordDir0, spanDir));
    const upHint = opts.upHint ?? [0, 0, 1];
    if (dot3(foilUp, upHint) < 0) {
      foilUp = [-foilUp[0], -foilUp[1], -foilUp[2]];
    }

    // Closed airfoil profile loop: LE (0) -> upper surface -> TE -> lower surface -> back to LE.
    const profileCount = chordSegs * 2;
    this.#beginPart();
    const rings: number[][] = [];
    const dirs: Vec3[][] = [];

    for (let s = 0; s < stations.length; s++) {
      const st = stations[s] as FoilStation;
      const cx = st.te[0] - st.le[0];
      const cy = st.te[1] - st.le[1];
      const cz = st.te[2] - st.le[2];
      const chordLen = Math.hypot(cx, cy, cz);
      const camber = (st.camber ?? 0.06) * chordLen;
      const mat = st.mat ?? MAT.membrane;
      const topMat = st.topMat ?? mat;
      const topTone = st.topTone ?? st.tone;
      const ao = st.ao ?? 1;

      const ring: number[] = [];
      const rDirs: Vec3[] = [];
      for (let k = 0; k < profileCount; k++) {
        const isUpper = k <= chordSegs;
        const frac = isUpper ? k / chordSegs : (profileCount - k) / chordSegs;
        // NACA-like thickness distribution: rounded LE, tapered TE.
        const halfT =
          st.thick *
          0.5 *
          Math.max(0.06, Math.sin(Math.PI * Math.sqrt(clamp01(frac)))) *
          (1 - 0.35 * frac);
        const cambZ = camber * Math.sin(Math.PI * frac);
        const signedT = k === 0 || k === chordSegs ? 0 : isUpper ? halfT : -halfT * 0.72;
        const off = cambZ + signedT;

        const px = st.le[0] + cx * frac + foilUp[0] * off;
        const py = st.le[1] + cy * frac + foilUp[1] * off;
        const pz = st.le[2] + cz * frac + foilUp[2] * off;

        let dir: Vec3;
        if (k === 0) {
          dir = normalize3(-cx, -cy, -cz);
        } else if (k === chordSegs) {
          dir = normalize3(cx, cy, cz);
        } else {
          dir = isUpper ? foilUp : [-foilUp[0], -foilUp[1], -foilUp[2]];
        }

        const tone = isUpper ? topTone : st.tone;
        const vMat = isUpper && frac < 0.35 ? topMat : mat;
        ring.push(this.#pushRaw(px, py, pz, tone, opts.part, st.u, frac, ao, vMat));
        rDirs.push(dir);
      }
      rings.push(ring);
      dirs.push(rDirs);
    }

    for (let s = 0; s < rings.length - 1; s++) {
      const r0 = rings[s] as number[];
      const r1 = rings[s + 1] as number[];
      const d0 = dirs[s] as Vec3[];
      const d1 = dirs[s + 1] as Vec3[];
      for (let k = 0; k < profileCount; k++) {
        const kn = (k + 1) % profileCount;
        const a0 = d0[k] as Vec3;
        const a1 = d0[kn] as Vec3;
        const b0 = d1[k] as Vec3;
        const b1 = d1[kn] as Vec3;
        const hint: Vec3 = [
          a0[0] + a1[0] + b0[0] + b1[0],
          a0[1] + a1[1] + b0[1] + b1[1],
          a0[2] + a1[2] + b0[2] + b1[2],
        ];
        this.#addRawQuad(
          r0[k] as number,
          r1[k] as number,
          r1[kn] as number,
          r0[kn] as number,
          hint,
        );
      }
    }

    // Optional clean root & tip caps.
    if (opts.capRoot !== false) {
      const r0 = rings[0] as number[];
      const cPos: Vec3 = [
        0.5 * (first.le[0] + first.te[0]),
        0.5 * (first.le[1] + first.te[1]),
        0.5 * (first.le[2] + first.te[2]),
      ];
      const cid = this.#pushRaw(
        cPos[0],
        cPos[1],
        cPos[2],
        first.tone,
        opts.part,
        first.u,
        0.5,
        first.ao ?? 1,
        first.mat ?? MAT.membrane,
      );
      const hint: Vec3 = [-spanDir[0], -spanDir[1], -spanDir[2]];
      for (let k = 0; k < profileCount; k++) {
        this.#addRawTri(cid, r0[(k + 1) % profileCount] as number, r0[k] as number, hint);
      }
    }
    if (opts.capTip !== false) {
      const rN = rings[rings.length - 1] as number[];
      const cPos: Vec3 = [
        0.5 * (last.le[0] + last.te[0]),
        0.5 * (last.le[1] + last.te[1]),
        0.5 * (last.le[2] + last.te[2]),
      ];
      const cid = this.#pushRaw(
        cPos[0],
        cPos[1],
        cPos[2],
        last.topTone ?? last.tone,
        opts.part,
        last.u,
        0.5,
        last.ao ?? 1,
        last.topMat ?? last.mat ?? MAT.membrane,
      );
      for (let k = 0; k < profileCount; k++) {
        this.#addRawTri(cid, rN[k] as number, rN[(k + 1) % profileCount] as number, spanDir);
      }
    }

    this.#flushPart(opts.creaseDeg ?? 46);
  }
}

// ============================================================================
// 1. GRAZER (planId = 0) — Sculpted ring ungulate with grounded hooves (z = 0)
// ============================================================================
function buildGrazer(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 18 : lod === 1 ? 8 : 6;
  const bodySubdiv = lod === 0 ? 2 : 1;
  const legSides = lod === 0 ? 10 : lod === 1 ? 5 : 4;
  const hornSides = lod === 0 ? 8 : lod === 1 ? 4 : 3;
  const tailSides = lod === 0 ? 8 : lod === 1 ? 4 : 3;

  // Sculpted torso -> broad muscled chest/withers -> arched graceful neck -> distinct head & muzzle.
  const torsoStations: TubeStation[] =
    lod === 2
      ? [
          {
            pos: [-0.39, 0, 0.56],
            rx: 0.085,
            ry: 0.09,
            tone: 0.14,
            topTone: 0.62,
            bellyTone: 0.05,
            u: 0.08,
          },
          {
            pos: [-0.14, 0, 0.6],
            rx: 0.155,
            ry: 0.155,
            tone: 0.06,
            topTone: 0.84,
            bellyTone: 0.02,
            u: 0.35,
          },
          {
            pos: [0.16, 0, 0.64],
            rx: 0.16,
            ry: 0.17,
            tone: 0.09,
            topTone: 0.9,
            bellyTone: 0.04,
            u: 0.58,
          },
          {
            pos: [0.36, 0, 0.84],
            rx: 0.075,
            ry: 0.085,
            tone: 0.18,
            topTone: 0.88,
            bellyTone: 0.08,
            u: 0.82,
          },
          {
            pos: [0.58, 0, 0.83],
            rx: 0.034,
            ry: 0.038,
            tone: 0.3,
            topTone: 0.76,
            bellyTone: 0.18,
            u: 1.0,
          },
        ]
      : [
          {
            pos: [-0.39, 0, 0.56],
            rx: 0.085,
            ry: 0.09,
            topScale: 1.05,
            bottomScale: 0.9,
            tone: 0.14,
            topTone: 0.62,
            bellyTone: 0.05,
            u: 0.08,
          },
          {
            pos: [-0.26, 0, 0.61],
            rx: 0.155,
            ry: 0.145,
            topScale: 1.08,
            bottomScale: 0.92,
            ridgeAmp: 0.014,
            tone: 0.08,
            topTone: 0.78,
            bellyTone: 0.03,
            u: 0.22,
          },
          {
            pos: [-0.08, 0, 0.59],
            rx: 0.145,
            ry: 0.155,
            topScale: 1.02,
            bottomScale: 1.06,
            ridgeAmp: 0.012,
            tone: 0.06,
            topTone: 0.84,
            bellyTone: 0.02,
            u: 0.38,
          },
          {
            pos: [0.12, 0, 0.62],
            rx: 0.165,
            ry: 0.175,
            topScale: 1.12,
            bottomScale: 1.04,
            ridgeAmp: 0.022,
            tone: 0.09,
            topTone: 0.9,
            bellyTone: 0.04,
            u: 0.54,
          },
          {
            pos: [0.25, 0, 0.68],
            rx: 0.12,
            ry: 0.135,
            topScale: 1.1,
            bottomScale: 0.95,
            ridgeAmp: 0.024,
            tone: 0.14,
            topTone: 0.92,
            bellyTone: 0.06,
            u: 0.66,
          },
          {
            pos: [0.34, 0, 0.81],
            rx: 0.072,
            ry: 0.088,
            topScale: 1.12,
            bottomScale: 0.9,
            ridgeAmp: 0.02,
            tone: 0.18,
            topTone: 0.88,
            bellyTone: 0.08,
            u: 0.78,
          },
          {
            pos: [0.42, 0, 0.91],
            rx: 0.076,
            ry: 0.082,
            topScale: 1.06,
            bottomScale: 0.96,
            tone: 0.22,
            topTone: 0.9,
            bellyTone: 0.1,
            u: 0.87,
          },
          {
            pos: [0.51, 0, 0.88],
            rx: 0.052,
            ry: 0.056,
            topScale: 0.95,
            bottomScale: 0.92,
            tone: 0.26,
            topTone: 0.82,
            bellyTone: 0.12,
            u: 0.94,
          },
          {
            pos: [0.59, 0, 0.83],
            rx: 0.032,
            ry: 0.036,
            topScale: 0.92,
            bottomScale: 0.88,
            tone: 0.3,
            topTone: 0.76,
            bellyTone: 0.18,
            mat: MAT.body,
            topMat: MAT.body,
            bellyMat: MAT.horn,
            u: 1.0,
          },
        ];
  b.addSplineTube(torsoStations, {
    part: 0,
    sides: bodySides,
    subdiv: bodySubdiv,
    mat: MAT.body,
    topMat: MAT.crest,
    bellyMat: MAT.belly,
    dorsalCut: 0.78,
    bellyCut: -0.35,
    capStart: lod === 2 ? 'flat' : 'dome',
    capEnd: lod === 2 ? 'flat' : 'dome',
    domeRings: lod === 0 ? 2 : 1,
    creaseDeg: 58,
  });

  // Glossy inset eyes & cupped mobile ears (`LOD0` only for tiny details; `LOD1` keeps eyes).
  if (lod <= 1) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.455, side * 0.062, 0.915], [0.022, 0.017, 0.02], {
        part: 0,
        segU: lod === 0 ? 10 : 6,
        segV: lod === 0 ? 6 : 4,
        tone: 0.06,
        mat: MAT.eye,
        ao: 0.85,
      });
      b.addAoAnchor([0.455, side * 0.056, 0.915], 0.032, 0.35);
    }
  }
  if (lod === 0) {
    for (const side of [-1, 1] as const) {
      b.addCamberedFoil(
        [
          {
            le: [0.39, side * 0.05, 0.945],
            te: [0.355, side * 0.052, 0.935],
            thick: 0.016,
            camber: 0.12,
            tone: 0.2,
            topTone: 0.32,
            mat: MAT.membrane,
            topMat: MAT.body,
            u: 0.0,
            ao: 0.75,
          },
          {
            le: [0.37, side * 0.115, 0.985],
            te: [0.325, side * 0.11, 0.965],
            thick: 0.01,
            camber: 0.1,
            tone: 0.28,
            topTone: 0.42,
            mat: MAT.membrane,
            topMat: MAT.body,
            u: 0.65,
          },
          {
            le: [0.345, side * 0.155, 1.005],
            te: [0.32, side * 0.148, 0.995],
            thick: 0.005,
            camber: 0.04,
            tone: 0.36,
            topTone: 0.48,
            mat: MAT.body,
            topMat: MAT.body,
            u: 1.0,
          },
        ],
        { part: 0, chordSegs: 3, upHint: [0.3, 0, 1], creaseDeg: 48 },
      );
    }
  }

  // Swept curved keratin horns with glowing crest tips.
  for (const side of [-1, 1] as const) {
    const hornStations: TubeStation[] =
      lod === 2
        ? [
            {
              pos: [0.41, side * 0.042, 0.95],
              rx: 0.022,
              ry: 0.02,
              tone: 0.6,
              mat: MAT.horn,
              u: 0.0,
            },
            {
              pos: [0.29, side * 0.1, 1.15],
              rx: 0.006,
              ry: 0.006,
              tone: 1.0,
              mat: MAT.crest,
              u: 1.0,
            },
          ]
        : [
            {
              pos: [0.41, side * 0.042, 0.95],
              rx: 0.022,
              ry: 0.02,
              tone: 0.55,
              topTone: 0.65,
              mat: MAT.horn,
              u: 0.0,
              ao: 0.72,
            },
            {
              pos: [0.37, side * 0.075, 1.03],
              rx: 0.017,
              ry: 0.015,
              tone: 0.72,
              topTone: 0.85,
              mat: MAT.horn,
              u: 0.45,
            },
            {
              pos: [0.31, side * 0.105, 1.11],
              rx: 0.011,
              ry: 0.01,
              tone: 0.9,
              topTone: 0.98,
              mat: MAT.horn,
              topMat: MAT.crest,
              u: 0.8,
            },
            {
              pos: [0.27, side * 0.095, 1.17],
              rx: 0.005,
              ry: 0.005,
              tone: 1.0,
              topTone: 1.0,
              mat: MAT.crest,
              u: 1.0,
            },
          ];
    b.addSplineTube(hornStations, {
      part: 0,
      sides: hornSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'open',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: 1,
      creaseDeg: 45,
    });
  }

  // 4 articulated 3-segment legs rooted deep inside shoulders/hips (z = 0.58) down to flat hooves at z = 0.0!
  const legs: readonly { x: number; y: number; part: number; front: boolean }[] = [
    { x: 0.17, y: -0.115, part: 1, front: true },
    { x: 0.17, y: 0.115, part: 2, front: true },
    { x: -0.24, y: -0.11, part: 3, front: false },
    { x: -0.24, y: 0.11, part: 4, front: false },
  ];
  for (const leg of legs) {
    const kneeX = leg.front ? leg.x + 0.025 : leg.x - 0.055;
    const ankleX = leg.front ? leg.x - 0.01 : leg.x - 0.03;
    const hoofX = leg.front ? leg.x + 0.015 : leg.x - 0.015;
    const legStations: TubeStation[] =
      lod === 0
        ? [
            {
              pos: [hoofX, leg.y * 1.04, 0.0],
              rx: 0.027,
              ry: 0.032,
              tone: 0.12,
              mat: MAT.horn,
              u: 1.0,
              ao: 0.72,
            },
            {
              pos: [hoofX, leg.y * 1.04, 0.042],
              rx: 0.022,
              ry: 0.025,
              tone: 0.14,
              mat: MAT.horn,
              u: 0.92,
              ao: 0.8,
            },
            {
              pos: [ankleX, leg.y * 1.03, 0.095],
              rx: 0.019,
              ry: 0.021,
              tone: 0.16,
              mat: MAT.body,
              u: 0.8,
            },
            {
              pos: [kneeX, leg.y * 1.0, 0.29],
              rx: 0.028,
              ry: 0.032,
              tone: 0.13,
              mat: MAT.body,
              u: 0.48,
            },
            {
              pos: [leg.x, leg.y * 0.92, 0.46],
              rx: 0.048,
              ry: 0.056,
              tone: 0.1,
              mat: MAT.body,
              u: 0.2,
            },
            {
              pos: [leg.x, leg.y * 0.78, 0.58],
              rx: 0.058,
              ry: 0.068,
              tone: 0.08,
              mat: MAT.body,
              u: 0.0,
              ao: 0.65,
            },
          ]
        : lod === 1
          ? [
              {
                pos: [hoofX, leg.y * 1.04, 0.0],
                rx: 0.026,
                ry: 0.03,
                tone: 0.12,
                mat: MAT.horn,
                u: 1.0,
                ao: 0.74,
              },
              {
                pos: [kneeX, leg.y * 1.0, 0.28],
                rx: 0.028,
                ry: 0.032,
                tone: 0.13,
                mat: MAT.body,
                u: 0.5,
              },
              {
                pos: [leg.x, leg.y * 0.82, 0.57],
                rx: 0.054,
                ry: 0.064,
                tone: 0.08,
                mat: MAT.body,
                u: 0.0,
                ao: 0.66,
              },
            ]
          : [
              {
                pos: [hoofX, leg.y * 1.04, 0.0],
                rx: 0.025,
                ry: 0.028,
                tone: 0.14,
                mat: MAT.horn,
                u: 1.0,
              },
              {
                pos: [leg.x, leg.y * 0.84, 0.56],
                rx: 0.05,
                ry: 0.058,
                tone: 0.08,
                mat: MAT.body,
                u: 0.0,
              },
            ];
    b.addSplineTube(legStations, {
      part: leg.part,
      sides: legSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'flat',
      capEnd: lod === 0 ? 'dome' : 'open',
      domeRings: 1,
      creaseDeg: 48,
    });
    b.addAoAnchor([leg.x, leg.y * 0.95, 0.5], 0.085, 0.42);
  }

  // Sweeping counter-balance tail with sculpted bioluminescent plume (`part = 5`).
  const tailStations: TubeStation[] =
    lod === 2
      ? [
          { pos: [-0.35, 0, 0.58], rx: 0.042, ry: 0.042, tone: 0.35, mat: MAT.body, u: 0.0 },
          { pos: [-0.64, 0, 0.42], rx: 0.016, ry: 0.018, tone: 1.0, mat: MAT.crest, u: 1.0 },
        ]
      : [
          {
            pos: [-0.35, 0, 0.58],
            rx: 0.044,
            ry: 0.044,
            tone: 0.25,
            topTone: 0.65,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 0.0,
            ao: 0.7,
          },
          {
            pos: [-0.46, 0, 0.54],
            rx: 0.028,
            ry: 0.03,
            tone: 0.48,
            topTone: 0.82,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 0.4,
          },
          {
            pos: [-0.57, 0, 0.46],
            rx: 0.034,
            ry: 0.038,
            tone: 0.78,
            topTone: 0.96,
            mat: MAT.crest,
            u: 0.78,
          },
          {
            pos: [-0.66, 0, 0.41],
            rx: 0.012,
            ry: 0.014,
            tone: 0.95,
            topTone: 1.0,
            mat: MAT.crest,
            u: 1.0,
          },
        ];
  b.addSplineTube(tailStations, {
    part: 5,
    sides: tailSides,
    subdiv: lod === 0 ? 2 : 1,
    capStart: 'open',
    capEnd: lod === 2 ? 'flat' : 'dome',
    domeRings: 1,
    creaseDeg: 58,
  });
  b.addAoAnchor([-0.36, 0, 0.56], 0.07, 0.35);

  b.finishSpeciesMesh(0.28, true);
}

// ============================================================================
// 2. GLIDER (planId = 1) — Streamlined avian/raptor soarer with feathered wings
// ============================================================================
function buildGlider(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 18 : lod === 1 ? 10 : 6;
  const chordSegs = lod === 0 ? 5 : lod === 1 ? 3 : 2;
  const spanSubdiv = lod === 0 ? 2 : 1;

  // Sleek aerodynamic avian torso, deep breast keel, streamlined neck, and raptor head.
  b.addSplineTube(
    [
      {
        pos: [-0.39, 0, 0.0],
        rx: 0.034,
        ry: 0.026,
        tone: 0.2,
        topTone: 0.72,
        bellyTone: 0.08,
        u: 0.06,
      },
      {
        pos: [-0.22, 0, 0.008],
        rx: 0.078,
        ry: 0.062,
        topScale: 0.95,
        bottomScale: 1.12,
        tone: 0.1,
        topTone: 0.78,
        bellyTone: 0.04,
        u: 0.25,
      },
      {
        pos: [0.02, 0, 0.014],
        rx: 0.098,
        ry: 0.084,
        topScale: 0.92,
        bottomScale: 1.24,
        ridgeAmp: 0.012,
        tone: 0.08,
        topTone: 0.85,
        bellyTone: 0.03,
        u: 0.48,
      },
      {
        pos: [0.22, 0, 0.026],
        rx: 0.078,
        ry: 0.068,
        topScale: 1.0,
        bottomScale: 1.12,
        tone: 0.14,
        topTone: 0.9,
        bellyTone: 0.06,
        u: 0.68,
      },
      {
        pos: [0.35, 0, 0.044],
        rx: 0.048,
        ry: 0.046,
        topScale: 1.08,
        bottomScale: 0.95,
        ridgeAmp: 0.015,
        tone: 0.22,
        topTone: 0.94,
        bellyTone: 0.1,
        u: 0.84,
      },
      {
        pos: [0.45, 0, 0.05],
        rx: 0.044,
        ry: 0.042,
        topScale: 1.05,
        bottomScale: 0.92,
        tone: 0.28,
        topTone: 0.96,
        bellyTone: 0.14,
        u: 0.95,
      },
    ],
    {
      part: 0,
      sides: bodySides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: MAT.crest,
      bellyMat: MAT.belly,
      dorsalCut: 0.74,
      bellyCut: -0.28,
      creaseDeg: 58,
    },
  );

  // Curved raptor beak (`horn`) rooted smoothly into the head.
  b.addSplineTube(
    [
      { pos: [0.45, 0, 0.048], rx: 0.026, ry: 0.026, tone: 0.35, mat: MAT.horn, u: 0.0 },
      { pos: [0.53, 0, 0.044], rx: 0.016, ry: 0.018, tone: 0.48, mat: MAT.horn, u: 0.55 },
      { pos: [0.59, 0, 0.026], rx: 0.005, ry: 0.006, tone: 0.62, mat: MAT.horn, u: 1.0 },
    ],
    {
      part: 0,
      sides: lod === 0 ? 10 : 6,
      subdiv: 1,
      capStart: 'open',
      capEnd: 'dome',
      domeRings: 1,
      creaseDeg: 44,
    },
  );

  // Glossy forward-angled eyes (LOD0 & LOD1).
  if (lod <= 1) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.445, side * 0.036, 0.06], [0.015, 0.012, 0.014], {
        part: 0,
        segU: lod === 0 ? 10 : 6,
        segV: lod === 0 ? 6 : 4,
        tone: 0.05,
        mat: MAT.eye,
      });
    }
  }

  // Swept cambered soaring wings (`part 1` left, `part 2` right) rooted solidly inside chest (`|y| = 0.05`).
  for (const side of [-1, 1] as const) {
    const part = side < 0 ? 1 : 2;
    b.addCamberedFoil(
      [
        {
          le: [0.22, side * 0.055, 0.022],
          te: [-0.2, side * 0.055, 0.01],
          thick: 0.036,
          camber: 0.09,
          tone: 0.1,
          topTone: 0.25,
          mat: MAT.body,
          topMat: MAT.body,
          u: 0.0,
          ao: 0.68,
        },
        {
          le: [0.18, side * 0.32, 0.048],
          te: [-0.22, side * 0.32, 0.028],
          thick: 0.028,
          camber: 0.085,
          tone: 0.16,
          topTone: 0.42,
          mat: MAT.membrane,
          topMat: MAT.body,
          u: 0.32,
        },
        {
          le: [0.06, side * 0.62, 0.082],
          te: [-0.28, side * 0.62, 0.064],
          thick: 0.019,
          camber: 0.07,
          tone: 0.34,
          topTone: 0.72,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.65,
        },
        {
          le: [-0.14, side * 0.9, 0.118],
          te: [-0.36, side * 0.88, 0.105],
          thick: 0.011,
          camber: 0.05,
          tone: 0.68,
          topTone: 0.94,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.92,
        },
        {
          le: [-0.26, side * 1.04, 0.138],
          te: [-0.39, side * 1.01, 0.132],
          thick: 0.006,
          camber: 0.03,
          tone: 0.88,
          topTone: 1.0,
          mat: MAT.crest,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part,
        chordSegs,
        spanSubdiv,
        upHint: [0, 0, 1],
        creaseDeg: 48,
        capRoot: false,
        capTip: true,
      },
    );
    b.addAoAnchor([0.02, side * 0.09, 0.015], 0.08, 0.38);

    // Sculpted fanned primary wingtip feathers (`LOD0`: 4 feathers, `LOD1`: 2 feathers).
    const featherCount = lod === 0 ? 4 : lod === 1 ? 2 : 0;
    for (let f = 0; f < featherCount; f++) {
      const frac = f / Math.max(1, featherCount - 1);
      const rootX = -0.14 - frac * 0.17;
      const rootY = side * (0.86 - frac * 0.08);
      const rootZ = 0.114 - frac * 0.012;
      const tipX = rootX - 0.12 - frac * 0.06;
      const tipY = side * (1.14 - frac * 0.12);
      const tipZ = rootZ + 0.036 - frac * 0.01;
      b.addCamberedFoil(
        [
          {
            le: [rootX + 0.024, rootY, rootZ],
            te: [rootX - 0.024, rootY, rootZ],
            thick: 0.008,
            camber: 0.04,
            tone: 0.72,
            topTone: 0.92,
            mat: MAT.membrane,
            topMat: MAT.crest,
            u: 0.85,
          },
          {
            le: [tipX + 0.01, tipY, tipZ],
            te: [tipX - 0.01, tipY, tipZ],
            thick: 0.004,
            camber: 0.02,
            tone: 0.92,
            topTone: 1.0,
            mat: MAT.crest,
            topMat: MAT.crest,
            u: 1.0,
          },
        ],
        {
          part,
          chordSegs: 2,
          spanSubdiv: 1,
          upHint: [0, 0, 1],
          creaseDeg: 44,
          capRoot: false,
          capTip: true,
        },
      );
    }
  }

  // Sculpted fanned tail feathers (`part = 5`), rooted smoothly into the rear torso.
  const tailPlumes = lod === 0 ? 5 : lod === 1 ? 3 : 2;
  for (let i = 0; i < tailPlumes; i++) {
    const spread = (i / Math.max(1, tailPlumes - 1)) * 2 - 1;
    const tipY = spread * 0.25;
    const tipX = -0.62 + Math.abs(spread) * 0.06;
    const tipZ = 0.025 + Math.abs(spread) * 0.028;
    const halfW = lod === 0 ? 0.036 : 0.055;
    b.addCamberedFoil(
      [
        {
          le: [-0.34, spread * 0.02 + halfW * 0.5, 0.004],
          te: [-0.34, spread * 0.02 - halfW * 0.5, 0.002],
          thick: 0.012,
          camber: 0.04,
          tone: 0.4,
          topTone: 0.72,
          mat: MAT.body,
          topMat: MAT.crest,
          u: 0.1,
        },
        {
          le: [tipX, tipY + halfW, tipZ],
          te: [tipX, tipY - halfW, tipZ],
          thick: 0.005,
          camber: 0.02,
          tone: 0.78,
          topTone: 1.0,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part: 5,
        chordSegs: lod === 0 ? 3 : 2,
        spanSubdiv: 1,
        upHint: [0, 0, 1],
        creaseDeg: 45,
        capRoot: false,
        capTip: true,
      },
    );
  }

  b.finishSpeciesMesh(0);
}

// ============================================================================
// 3. SHOALER (planId = 2) — Smooth hydrofoil swimmer with curved fins & fluke
// ============================================================================
function buildShoaler(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 20 : lod === 1 ? 12 : 6;
  const tailSides = lod === 0 ? 14 : lod === 1 ? 8 : 5;
  const chordSegs = lod === 0 ? 4 : lod === 1 ? 3 : 2;

  // Hydrodynamic teardrop body (`x: -0.26..+0.52`) with sculpted gill flare and dorsal ridge.
  b.addSplineTube(
    [
      {
        pos: [-0.26, 0, 0.0],
        rx: 0.058,
        ry: 0.078,
        topScale: 1.04,
        bottomScale: 0.96,
        ridgeAmp: 0.01,
        tone: 0.18,
        topTone: 0.84,
        bellyTone: 0.05,
        u: 0.3,
      },
      {
        pos: [-0.08, 0, 0.008],
        rx: 0.102,
        ry: 0.132,
        topScale: 1.06,
        bottomScale: 0.96,
        ridgeAmp: 0.016,
        tone: 0.08,
        topTone: 0.88,
        bellyTone: 0.03,
        u: 0.48,
      },
      {
        pos: [0.12, 0, 0.012],
        rx: 0.122,
        ry: 0.146,
        topScale: 1.05,
        bottomScale: 1.02,
        ridgeAmp: 0.014,
        tone: 0.06,
        topTone: 0.92,
        bellyTone: 0.02,
        u: 0.66,
      },
      {
        pos: [0.28, 0, 0.008],
        rx: 0.098,
        ry: 0.114,
        topScale: 1.02,
        bottomScale: 0.98,
        tone: 0.1,
        topTone: 0.88,
        bellyTone: 0.04,
        u: 0.8,
      },
      {
        pos: [0.42, 0, 0.002],
        rx: 0.052,
        ry: 0.062,
        topScale: 0.98,
        bottomScale: 0.94,
        tone: 0.18,
        topTone: 0.84,
        bellyTone: 0.08,
        u: 0.92,
      },
      {
        pos: [0.52, 0, 0.0],
        rx: 0.018,
        ry: 0.022,
        tone: 0.28,
        topTone: 0.86,
        bellyTone: 0.14,
        u: 1.0,
      },
    ],
    {
      part: 0,
      sides: bodySides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: MAT.crest,
      bellyMat: MAT.belly,
      dorsalCut: 0.72,
      bellyCut: -0.32,
      capStart: 'open',
      capEnd: 'dome',
      creaseDeg: 60,
    },
  );

  // Seamless tapered caudal peduncle (`part = 5`, matches torso cross-section at `x = -0.26`).
  b.addSplineTube(
    [
      {
        pos: [-0.54, 0, 0.0],
        rx: 0.018,
        ry: 0.032,
        tone: 0.56,
        topTone: 0.96,
        bellyTone: 0.28,
        u: 0.04,
      },
      {
        pos: [-0.4, 0, 0.0],
        rx: 0.034,
        ry: 0.052,
        tone: 0.34,
        topTone: 0.88,
        bellyTone: 0.14,
        u: 0.16,
      },
      {
        pos: [-0.26, 0, 0.0],
        rx: 0.058,
        ry: 0.078,
        topScale: 1.04,
        bottomScale: 0.96,
        ridgeAmp: 0.01,
        tone: 0.18,
        topTone: 0.84,
        bellyTone: 0.05,
        u: 0.3,
      },
    ],
    {
      part: 5,
      sides: tailSides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: MAT.crest,
      bellyMat: MAT.belly,
      dorsalCut: 0.72,
      bellyCut: -0.32,
      capStart: 'dome',
      capEnd: 'open',
      creaseDeg: 60,
    },
  );

  // Glossy lateral eyes + sculpted gill operculum ridges (LOD0 & LOD1).
  if (lod <= 1) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.365, side * 0.068, 0.028], [0.022, 0.016, 0.022], {
        part: 0,
        segU: lod === 0 ? 10 : 6,
        segV: lod === 0 ? 6 : 4,
        tone: 0.05,
        mat: MAT.eye,
      });
      if (lod === 0) {
        // Subtle lateral bioluminescent gill-ridge bar (`crest`).
        b.addSplineTube(
          [
            {
              pos: [0.23, side * 0.104, 0.05],
              rx: 0.008,
              ry: 0.009,
              tone: 0.85,
              mat: MAT.crest,
              u: 0.75,
            },
            {
              pos: [0.26, side * 0.112, 0.0],
              rx: 0.01,
              ry: 0.01,
              tone: 0.92,
              mat: MAT.crest,
              u: 0.78,
            },
            {
              pos: [0.22, side * 0.095, -0.055],
              rx: 0.008,
              ry: 0.009,
              tone: 0.78,
              mat: MAT.crest,
              u: 0.74,
            },
          ],
          {
            part: 0,
            sides: 6,
            upHint: [1, 0, 0],
            capStart: 'dome',
            capEnd: 'dome',
            domeRings: 1,
            creaseDeg: 55,
          },
        );
      }
    }
  }

  // Sweeping curved dorsal sail fin (`membrane` with `crest` leading edge).
  b.addCamberedFoil(
    [
      {
        le: [0.12, 0, 0.12],
        te: [-0.2, 0, 0.08],
        thick: 0.022,
        camber: 0.0,
        tone: 0.58,
        topTone: 0.82,
        mat: MAT.membrane,
        topMat: MAT.crest,
        u: 0.0,
        ao: 0.74,
      },
      {
        le: [-0.04, 0, 0.23],
        te: [-0.24, 0, 0.17],
        thick: 0.014,
        camber: 0.0,
        tone: 0.82,
        topTone: 0.94,
        mat: MAT.membrane,
        topMat: MAT.crest,
        u: 0.55,
      },
      {
        le: [-0.22, 0, 0.33],
        te: [-0.31, 0, 0.29],
        thick: 0.007,
        camber: 0.0,
        tone: 0.96,
        topTone: 1.0,
        mat: MAT.crest,
        topMat: MAT.crest,
        u: 1.0,
      },
    ],
    {
      part: 0,
      chordSegs,
      spanSubdiv: lod === 0 ? 2 : 1,
      upHint: [0, 1, 0],
      creaseDeg: 48,
      capRoot: false,
      capTip: true,
    },
  );

  // Paired curved pectoral hydrofoils (`part 1` left, `part 2` right) + small pelvic fins (`LOD0/1`).
  for (const side of [-1, 1] as const) {
    const part = side < 0 ? 1 : 2;
    b.addCamberedFoil(
      [
        {
          le: [0.16, side * 0.085, -0.025],
          te: [-0.02, side * 0.075, -0.032],
          thick: 0.018,
          camber: 0.06,
          tone: 0.42,
          topTone: 0.72,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.0,
          ao: 0.72,
        },
        {
          le: [0.02, side * 0.23, -0.055],
          te: [-0.14, side * 0.21, -0.062],
          thick: 0.011,
          camber: 0.05,
          tone: 0.72,
          topTone: 0.9,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.55,
        },
        {
          le: [-0.12, side * 0.36, -0.088],
          te: [-0.24, side * 0.33, -0.092],
          thick: 0.006,
          camber: 0.02,
          tone: 0.94,
          topTone: 1.0,
          mat: MAT.crest,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part,
        chordSegs,
        spanSubdiv: lod === 0 ? 2 : 1,
        upHint: [0, 0, 1],
        creaseDeg: 46,
        capRoot: false,
        capTip: true,
      },
    );
    b.addAoAnchor([0.08, side * 0.1, -0.028], 0.06, 0.35);

    if (lod <= 1) {
      b.addCamberedFoil(
        [
          {
            le: [-0.08, side * 0.055, -0.095],
            te: [-0.2, side * 0.045, -0.088],
            thick: 0.01,
            camber: 0.03,
            tone: 0.5,
            topTone: 0.8,
            mat: MAT.membrane,
            topMat: MAT.crest,
            u: 0.0,
          },
          {
            le: [-0.2, side * 0.15, -0.145],
            te: [-0.28, side * 0.135, -0.138],
            thick: 0.005,
            camber: 0.02,
            tone: 0.86,
            topTone: 0.98,
            mat: MAT.crest,
            topMat: MAT.crest,
            u: 1.0,
          },
        ],
        {
          part: 0,
          chordSegs: 2,
          spanSubdiv: 1,
          upHint: [0, 0, 1],
          creaseDeg: 45,
          capRoot: false,
          capTip: true,
        },
      );
    }
  }

  // Sweeping crescent forked caudal fluke (upper + lower lobes, `part = 5`).
  for (const lobe of [-1, 1] as const) {
    b.addCamberedFoil(
      [
        {
          le: [-0.5, 0, lobe * 0.008],
          te: [-0.58, 0, lobe * 0.005],
          thick: 0.018,
          camber: 0.0,
          tone: 0.65,
          topTone: 0.86,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.0,
        },
        {
          le: [-0.57, 0, lobe * 0.12],
          te: [-0.66, 0, lobe * 0.1],
          thick: 0.011,
          camber: 0.0,
          tone: 0.86,
          topTone: 0.96,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.55,
        },
        {
          le: [-0.67, 0, lobe * 0.23],
          te: [-0.73, 0, lobe * 0.21],
          thick: 0.005,
          camber: 0.0,
          tone: 0.98,
          topTone: 1.0,
          mat: MAT.crest,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part: 5,
        chordSegs,
        spanSubdiv: lod === 0 ? 2 : 1,
        upHint: [0, 1, 0],
        creaseDeg: 48,
        capRoot: false,
        capTip: true,
      },
    );
  }

  b.finishSpeciesMesh(0);
}

// ============================================================================
// 4. BURROWER (planId = 3) — Overlapping beveled chitin plates & grounded legs
// ============================================================================
function buildBurrower(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 16 : lod === 1 ? 8 : 6;
  const legSides = lod === 0 ? 8 : lod === 1 ? 4 : 3;

  // Inner armored body core (holds legs & plates solidly together with zero gaps).
  b.addSplineTube(
    [
      {
        pos: [-0.32, 0, 0.22],
        rx: 0.16,
        ry: 0.105,
        topScale: 1.15,
        bottomScale: 0.65,
        tone: 0.12,
        topTone: 0.72,
        bellyTone: 0.06,
        u: 0.15,
      },
      {
        pos: [-0.08, 0, 0.24],
        rx: 0.215,
        ry: 0.135,
        topScale: 1.2,
        bottomScale: 0.62,
        tone: 0.08,
        topTone: 0.84,
        bellyTone: 0.04,
        u: 0.45,
      },
      {
        pos: [0.18, 0, 0.23],
        rx: 0.195,
        ry: 0.125,
        topScale: 1.15,
        bottomScale: 0.65,
        tone: 0.12,
        topTone: 0.88,
        bellyTone: 0.06,
        u: 0.72,
      },
      {
        pos: [0.36, 0, 0.2],
        rx: 0.135,
        ry: 0.09,
        topScale: 1.05,
        bottomScale: 0.7,
        tone: 0.22,
        topTone: 0.84,
        bellyTone: 0.1,
        u: 0.9,
      },
      {
        pos: [0.47, 0, 0.17],
        rx: 0.065,
        ry: 0.048,
        tone: 0.35,
        topTone: 0.9,
        bellyTone: 0.15,
        u: 1.0,
      },
    ],
    {
      part: 0,
      sides: bodySides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: lod === 2 ? MAT.crest : MAT.trim,
      bellyMat: MAT.belly,
      dorsalCut: 0.65,
      bellyCut: -0.2,
      capStart: lod === 2 ? 'flat' : 'dome',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: lod === 0 ? 2 : 1,
      creaseDeg: 50,
    },
  );

  // Overlapping beveled dorsal chitin carapace plates (`LOD0`: 5 plates, `LOD1`: 3, `LOD2`: 0 —
  // at > 90 m individual overlapping plates are sub-pixel so LOD2 uses the vaulted core directly).
  const plateCount = lod === 0 ? 5 : lod === 1 ? 3 : 0;
  const plateSides = lod === 0 ? 14 : 8;
  for (let i = 0; i < plateCount; i++) {
    const f = i / Math.max(1, plateCount - 1);
    const xFront = 0.34 - f * 0.54;
    const xBack = xFront - 0.155;
    const bulge = Math.sin(Math.PI * (0.15 + 0.75 * f));
    const ry = 0.155 + 0.095 * bulge;
    const rz = 0.105 + 0.065 * bulge;
    const zBase = 0.22 + 0.045 * bulge;
    b.addSplineTube(
      [
        {
          pos: [xBack, 0, zBase + 0.014],
          rx: ry * 1.03,
          ry: rz * 1.02,
          topScale: 1.18,
          bottomScale: 0.32,
          superExp: 0.78,
          ridgeAmp: 0.014,
          tone: 0.18,
          topTone: 0.88,
          bellyTone: 0.1,
          mat: MAT.trim,
          topMat: MAT.emissive,
          bellyMat: MAT.trim,
          u: 1 - f,
          ao: 0.76,
        },
        {
          pos: [0.5 * (xFront + xBack), 0, zBase + 0.018],
          rx: ry * 1.01,
          ry: rz * 1.0,
          topScale: 1.16,
          bottomScale: 0.3,
          superExp: 0.78,
          ridgeAmp: 0.012,
          tone: 0.12,
          topTone: 0.62,
          bellyTone: 0.08,
          mat: MAT.body,
          topMat: MAT.crest,
          bellyMat: MAT.trim,
          u: 1 - f,
        },
        {
          pos: [xFront, 0, zBase],
          rx: ry * 0.92,
          ry: rz * 0.9,
          topScale: 1.1,
          bottomScale: 0.28,
          superExp: 0.78,
          tone: 0.1,
          topTone: 0.55,
          bellyTone: 0.08,
          mat: MAT.body,
          topMat: MAT.body,
          bellyMat: MAT.trim,
          u: 1 - f,
          ao: 0.65,
        },
      ],
      {
        part: 0,
        sides: plateSides,
        subdiv: 1,
        capStart: 'flat',
        capEnd: 'flat',
        dorsalCut: 0.84,
        bellyCut: -0.25,
        creaseDeg: 34,
      },
    );
    b.addAoAnchor([xFront, 0, zBase + rz * 0.6], 0.07, 0.38);
  }

  // Sculpted armored head visor eyes & curved pincer mandibles (`horn`).
  for (const side of [-1, 1] as const) {
    if (lod === 0) {
      b.addEllipsoid([0.41, side * 0.082, 0.215], [0.022, 0.016, 0.018], {
        part: 0,
        segU: 10,
        segV: 6,
        tone: 0.06,
        mat: MAT.eye,
      });
    }
    if (lod <= 1) {
      b.addSplineTube(
        [
          {
            pos: [0.44, side * 0.048, 0.165],
            rx: 0.022,
            ry: 0.018,
            tone: 0.45,
            mat: MAT.horn,
            u: 0.0,
          },
          {
            pos: [0.53, side * 0.072, 0.145],
            rx: 0.016,
            ry: 0.014,
            tone: 0.62,
            mat: MAT.horn,
            u: 0.55,
          },
          {
            pos: [0.58, side * 0.036, 0.135],
            rx: 0.007,
            ry: 0.006,
            tone: 0.78,
            mat: MAT.horn,
            u: 1.0,
          },
        ],
        {
          part: 0,
          sides: lod === 0 ? 8 : 4,
          subdiv: 1,
          upHint: [0, 0, 1],
          capStart: 'open',
          capEnd: 'dome',
          domeRings: 1,
          creaseDeg: 40,
        },
      );
    }
  }

  // Twin heavy curved digging fore-spades (`part 1` left, `part 2` right) rooted in shoulders.
  for (const side of [-1, 1] as const) {
    const part = side < 0 ? 1 : 2;
    const spadeStations: FoilStation[] =
      lod === 2
        ? [
            {
              le: [0.36, side * 0.14, 0.155],
              te: [0.22, side * 0.13, 0.16],
              thick: 0.028,
              camber: 0.08,
              tone: 0.45,
              topTone: 0.65,
              mat: MAT.horn,
              topMat: MAT.horn,
              u: 0.0,
            },
            {
              le: [0.59, side * 0.27, 0.08],
              te: [0.45, side * 0.27, 0.09],
              thick: 0.01,
              camber: 0.06,
              tone: 0.78,
              topTone: 0.96,
              mat: MAT.horn,
              topMat: MAT.crest,
              u: 1.0,
            },
          ]
        : [
            {
              le: [0.36, side * 0.14, 0.155],
              te: [0.22, side * 0.13, 0.16],
              thick: 0.03,
              camber: 0.1,
              tone: 0.35,
              topTone: 0.55,
              mat: MAT.trim,
              topMat: MAT.body,
              u: 0.0,
              ao: 0.72,
            },
            {
              le: [0.52, side * 0.24, 0.115],
              te: [0.35, side * 0.23, 0.125],
              thick: 0.022,
              camber: 0.12,
              tone: 0.58,
              topTone: 0.82,
              mat: MAT.horn,
              topMat: MAT.horn,
              u: 0.6,
            },
            {
              le: [0.6, side * 0.27, 0.075],
              te: [0.47, side * 0.28, 0.085],
              thick: 0.01,
              camber: 0.08,
              tone: 0.78,
              topTone: 0.96,
              mat: MAT.horn,
              topMat: MAT.crest,
              u: 1.0,
            },
          ];
    b.addCamberedFoil(spadeStations, {
      part,
      chordSegs: lod === 0 ? 4 : 2,
      spanSubdiv: 1,
      upHint: [0, 0, 1],
      creaseDeg: 38,
      capRoot: false,
      capTip: true,
    });
  }

  // Segmented rear armored abdomen (`part = 5`) overlapping rear carapace cleanly.
  b.addSplineTube(
    lod === 2
      ? [
          {
            pos: [-0.56, 0, 0.18],
            rx: 0.052,
            ry: 0.045,
            tone: 0.55,
            topTone: 0.95,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 0.0,
          },
          {
            pos: [-0.3, 0, 0.23],
            rx: 0.165,
            ry: 0.11,
            tone: 0.15,
            topTone: 0.72,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 1.0,
          },
        ]
      : [
          {
            pos: [-0.57, 0, 0.18],
            rx: 0.048,
            ry: 0.042,
            superExp: 0.82,
            tone: 0.52,
            topTone: 0.95,
            bellyTone: 0.18,
            mat: MAT.body,
            topMat: MAT.emissive,
            bellyMat: MAT.belly,
            u: 0.0,
          },
          {
            pos: [-0.45, 0, 0.21],
            rx: 0.115,
            ry: 0.088,
            topScale: 1.15,
            bottomScale: 0.6,
            superExp: 0.82,
            tone: 0.3,
            topTone: 0.84,
            bellyTone: 0.1,
            mat: MAT.body,
            topMat: MAT.crest,
            bellyMat: MAT.belly,
            u: 0.5,
          },
          {
            pos: [-0.3, 0, 0.23],
            rx: 0.165,
            ry: 0.11,
            topScale: 1.15,
            bottomScale: 0.62,
            superExp: 0.82,
            tone: 0.15,
            topTone: 0.72,
            bellyTone: 0.08,
            mat: MAT.body,
            topMat: MAT.crest,
            bellyMat: MAT.belly,
            u: 1.0,
          },
        ],
    {
      part: 5,
      sides: lod === 0 ? 14 : lod === 1 ? 8 : 5,
      subdiv: lod === 0 ? 2 : 1,
      capStart: lod === 2 ? 'flat' : 'dome',
      capEnd: 'open',
      dorsalCut: 0.78,
      bellyCut: -0.25,
      creaseDeg: 38,
    },
  );

  // 6 articulated 3-segment armored legs rooted inside lower hull (`z = 0.22`) down to `z = 0.0`!
  const skitterLegs: readonly [number, number, number][] = [
    [0.14, -1, 1],
    [-0.04, -1, 3],
    [-0.22, -1, 1],
    [0.14, 1, 2],
    [-0.04, 1, 4],
    [-0.22, 1, 2],
  ];
  for (const [lx, side, part] of skitterLegs) {
    const legStations: TubeStation[] =
      lod === 0
        ? [
            {
              pos: [lx, side * 0.315, 0.0],
              rx: 0.015,
              ry: 0.016,
              tone: 0.42,
              mat: MAT.horn,
              u: 1.0,
              ao: 0.75,
            },
            {
              pos: [lx, side * 0.315, 0.045],
              rx: 0.017,
              ry: 0.019,
              tone: 0.36,
              mat: MAT.horn,
              u: 0.82,
            },
            {
              pos: [lx, side * 0.28, 0.185],
              rx: 0.026,
              ry: 0.028,
              tone: 0.26,
              mat: MAT.trim,
              u: 0.42,
            },
            {
              pos: [lx, side * 0.16, 0.225],
              rx: 0.032,
              ry: 0.034,
              tone: 0.18,
              mat: MAT.body,
              u: 0.0,
              ao: 0.62,
            },
          ]
        : lod === 1
          ? [
              {
                pos: [lx, side * 0.315, 0.0],
                rx: 0.016,
                ry: 0.017,
                tone: 0.4,
                mat: MAT.horn,
                u: 1.0,
              },
              {
                pos: [lx, side * 0.28, 0.18],
                rx: 0.025,
                ry: 0.027,
                tone: 0.26,
                mat: MAT.trim,
                u: 0.45,
              },
              {
                pos: [lx, side * 0.16, 0.225],
                rx: 0.032,
                ry: 0.034,
                tone: 0.18,
                mat: MAT.body,
                u: 0.0,
              },
            ]
          : [
              {
                pos: [lx, side * 0.31, 0.0],
                rx: 0.018,
                ry: 0.018,
                tone: 0.35,
                mat: MAT.horn,
                u: 1.0,
              },
              {
                pos: [lx, side * 0.16, 0.22],
                rx: 0.03,
                ry: 0.03,
                tone: 0.18,
                mat: MAT.body,
                u: 0.0,
              },
            ];
    b.addSplineTube(legStations, {
      part,
      sides: legSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'flat',
      capEnd: lod === 0 ? 'dome' : 'open',
      domeRings: 1,
      creaseDeg: 40,
    });
    b.addAoAnchor([lx, side * 0.19, 0.21], 0.06, 0.42);
  }

  b.finishSpeciesMesh(0.32, true);
}

// ============================================================================
// 5. CONSTRUCT (planId = 4) — Cohesive ring-native autonomous surveyor drone
//    ZERO floating parts: beveled ovoid chassis, recessed glass visor + optic
//    core, integrated neck collar + coaxial rotating sensor head, solid arms.
// ============================================================================
function buildConstruct(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const hullSides = lod === 0 ? 20 : lod === 1 ? 10 : 6;
  const collarSides = lod === 0 ? 16 : lod === 1 ? 8 : 6;
  const armSides = lod === 0 ? 10 : lod === 1 ? 5 : 4;

  // 1. Sleek beveled ovoid ceramic/alloy main chassis (`x: -0.34..+0.32`, `z: 0.28..0.58`, `part = 0`).
  const chassisStations: TubeStation[] =
    lod === 2
      ? [
          { pos: [-0.34, 0, 0.43], rx: 0.125, ry: 0.095, tone: 0.12, topTone: 0.26, u: 0.04 },
          { pos: [-0.02, 0, 0.44], rx: 0.245, ry: 0.165, tone: 0.04, topTone: 0.2, u: 0.5 },
          { pos: [0.3, 0, 0.43], rx: 0.145, ry: 0.095, tone: 0.16, mat: MAT.trim, u: 1.0 },
        ]
      : [
          {
            pos: [-0.34, 0, 0.43],
            rx: 0.125,
            ry: 0.095,
            superExp: 0.84,
            tone: 0.12,
            topTone: 0.26,
            bellyTone: 0.08,
            u: 0.04,
          },
          {
            pos: [-0.22, 0, 0.435],
            rx: 0.215,
            ry: 0.148,
            topScale: 1.04,
            bottomScale: 0.94,
            superExp: 0.84,
            tone: 0.06,
            topTone: 0.22,
            bellyTone: 0.05,
            u: 0.22,
          },
          {
            pos: [-0.02, 0, 0.44],
            rx: 0.245,
            ry: 0.165,
            topScale: 1.05,
            bottomScale: 0.94,
            superExp: 0.84,
            tone: 0.04,
            topTone: 0.2,
            bellyTone: 0.04,
            u: 0.5,
          },
          {
            pos: [0.16, 0, 0.435],
            rx: 0.22,
            ry: 0.15,
            topScale: 1.02,
            bottomScale: 0.94,
            superExp: 0.84,
            tone: 0.06,
            topTone: 0.22,
            bellyTone: 0.05,
            u: 0.74,
          },
          {
            pos: [0.27, 0, 0.43],
            rx: 0.165,
            ry: 0.115,
            superExp: 0.82,
            tone: 0.14,
            topTone: 0.28,
            bellyTone: 0.1,
            mat: MAT.trim,
            topMat: MAT.trim,
            bellyMat: MAT.trim,
            u: 0.9,
            ao: 0.68,
          },
          {
            pos: [0.31, 0, 0.43],
            rx: 0.135,
            ry: 0.085,
            superExp: 0.8,
            tone: 0.18,
            topTone: 0.24,
            bellyTone: 0.14,
            mat: MAT.trim,
            topMat: MAT.trim,
            bellyMat: MAT.trim,
            u: 1.0,
            ao: 0.58,
          },
        ];
  b.addSplineTube(chassisStations, {
    part: 0,
    sides: hullSides,
    subdiv: lod === 0 ? 2 : 1,
    mat: MAT.body,
    topMat: MAT.body,
    bellyMat: MAT.belly,
    dorsalCut: 0.8,
    bellyCut: -0.45,
    capStart: lod === 2 ? 'flat' : 'dome',
    capEnd: 'flat',
    domeRings: lod === 0 ? 2 : 1,
    creaseDeg: 40,
  });

  // 2. Sculpted dark equatorial trim belt (`LOD0` only — subtle detail).
  if (lod === 0) {
    b.addSplineTube(
      [
        {
          pos: [-0.16, 0, 0.43],
          rx: 0.236,
          ry: 0.036,
          superExp: 0.72,
          tone: 0.22,
          mat: MAT.trim,
          u: 0.25,
        },
        {
          pos: [0.0, 0, 0.432],
          rx: 0.254,
          ry: 0.04,
          superExp: 0.72,
          tone: 0.22,
          mat: MAT.trim,
          u: 0.5,
        },
        {
          pos: [0.16, 0, 0.43],
          rx: 0.236,
          ry: 0.036,
          superExp: 0.72,
          tone: 0.22,
          mat: MAT.trim,
          u: 0.75,
        },
      ],
      { part: 0, sides: hullSides, subdiv: 1, capStart: 'open', capEnd: 'open', creaseDeg: 32 },
    );
  }

  // 3. Lower hover-field belly emitter ring (`LOD0/1`, flush on chassis underside `z = 0.27..0.30`).
  if (lod <= 1) {
    b.addSplineTube(
      [
        {
          pos: [-0.01, 0, 0.268],
          rx: 0.088,
          ry: 0.088,
          tone: 0.96,
          mat: MAT.emissive,
          u: 0.5,
          ao: 1.0,
        },
        {
          pos: [-0.01, 0, 0.285],
          rx: 0.115,
          ry: 0.115,
          tone: 0.25,
          mat: MAT.trim,
          u: 0.5,
          ao: 0.65,
        },
        {
          pos: [-0.01, 0, 0.315],
          rx: 0.135,
          ry: 0.135,
          tone: 0.18,
          mat: MAT.trim,
          u: 0.5,
          ao: 0.75,
        },
      ],
      {
        part: 0,
        sides: collarSides,
        subdiv: 1,
        upHint: [1, 0, 0],
        capStart: 'flat',
        capEnd: 'open',
        creaseDeg: 32,
      },
    );
    b.addAoAnchor([-0.01, 0, 0.295], 0.12, 0.35);
  }

  // 4. Recessed forward optical visor housing: curved dark Fresnel glass visor (`eye`) + glowing
  //    precision optic core (`emissive`, `tone = 1.0`) framed inside the nose cowl (`part = 0`).
  if (lod <= 1) {
    b.addEllipsoid([0.275, 0, 0.43], [0.072, 0.122, 0.064], {
      part: 0,
      segU: lod === 0 ? 16 : 8,
      segV: lod === 0 ? 9 : 4,
      tone: 0.12,
      mat: MAT.eye,
      ao: 0.78,
      creaseDeg: 65,
    });
  }
  b.addEllipsoid([0.335, 0, 0.43], [0.022, 0.044, 0.03], {
    part: 0,
    segU: lod === 0 ? 12 : 6,
    segV: lod === 0 ? 7 : 4,
    tone: 1.0,
    mat: MAT.emissive,
    ao: 1.0,
    creaseDeg: 65,
  });
  if (lod === 0) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.318, side * 0.072, 0.43], [0.015, 0.015, 0.015], {
        part: 0,
        segU: 8,
        segV: 5,
        tone: 0.96,
        mat: MAT.emissive,
        ao: 1.0,
      });
    }
  }
  b.addAoAnchor([0.3, 0, 0.43], 0.09, 0.45);

  // 5. Integrated beveled dorsal neck collar (`part = 0`, EXACTLY centered at `x = 0, y = 0`,
  //    `z = 0.53..0.64`) — welded solidly into chassis top (`z = 0.58`), ZERO floating gap!
  b.addSplineTube(
    lod === 2
      ? [
          { pos: [0, 0, 0.535], rx: 0.145, ry: 0.145, tone: 0.18, mat: MAT.trim, u: 0.5 },
          { pos: [0, 0, 0.645], rx: 0.112, ry: 0.112, tone: 0.22, mat: MAT.trim, u: 0.6 },
        ]
      : [
          {
            pos: [0, 0, 0.535],
            rx: 0.152,
            ry: 0.152,
            tone: 0.14,
            mat: MAT.body,
            u: 0.45,
            ao: 0.75,
          },
          { pos: [0, 0, 0.585], rx: 0.132, ry: 0.132, tone: 0.2, mat: MAT.trim, u: 0.5, ao: 0.62 },
          {
            pos: [0, 0, 0.625],
            rx: 0.106,
            ry: 0.106,
            tone: 0.26,
            mat: MAT.trim,
            u: 0.55,
            ao: 0.58,
          },
          { pos: [0, 0, 0.645], rx: 0.114, ry: 0.114, tone: 0.18, mat: MAT.trim, u: 0.6, ao: 0.7 },
        ],
    {
      part: 0,
      sides: collarSides,
      subdiv: 1,
      upHint: [1, 0, 0],
      capStart: 'open',
      capEnd: 'flat',
      creaseDeg: 32,
    },
  );
  b.addAoAnchor([0, 0, 0.615], 0.11, 0.46);

  // 6. Coaxial articulated upper sensor turret (`part = 1`, EXACTLY centered at `x = 0, y = 0`).
  b.addSplineTube(
    lod === 2
      ? [
          { pos: [0, 0, 0.62], rx: 0.11, ry: 0.11, tone: 0.18, mat: MAT.body, u: 0.0 },
          { pos: [0, 0, 0.72], rx: 0.145, ry: 0.145, tone: 0.22, mat: MAT.trim, u: 0.65 },
          { pos: [0, 0, 0.78], rx: 0.08, ry: 0.08, tone: 1.0, mat: MAT.emissive, u: 1.0, ao: 1.0 },
        ]
      : [
          { pos: [0, 0, 0.62], rx: 0.096, ry: 0.096, tone: 0.24, mat: MAT.trim, u: 0.0, ao: 0.65 },
          {
            pos: [0, 0, 0.655],
            rx: 0.138,
            ry: 0.138,
            superExp: 0.88,
            tone: 0.12,
            mat: MAT.body,
            u: 0.35,
          },
          {
            pos: [0, 0, 0.7],
            rx: 0.146,
            ry: 0.146,
            superExp: 0.88,
            tone: 0.22,
            mat: MAT.trim,
            u: 0.65,
          },
          {
            pos: [0, 0, 0.745],
            rx: 0.122,
            ry: 0.122,
            superExp: 0.88,
            tone: 0.14,
            mat: MAT.body,
            u: 0.88,
          },
          {
            pos: [0, 0, 0.775],
            rx: 0.072,
            ry: 0.072,
            tone: 0.94,
            topTone: 1.0,
            mat: MAT.emissive,
            u: 1.0,
            ao: 1.0,
          },
        ],
    {
      part: 1,
      sides: collarSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'flat',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: 1,
      creaseDeg: 34,
    },
  );
  if (lod === 0) {
    for (const dirX of [-1, 1] as const) {
      b.addEllipsoid([dirX * 0.138, 0, 0.7], [0.018, 0.032, 0.018], {
        part: 1,
        segU: 10,
        segV: 6,
        tone: 1.0,
        mat: MAT.emissive,
        ao: 1.0,
      });
    }
  }

  // 7. Twin sculpted flank stabilizer pods & precision emitter arms (`part = 2` left, `part = 3` right),
  //    rooted DEEP inside the chassis flanks (`|y| = 0.165` vs hull `rx = 0.245`).
  for (const [side, part] of [
    [-1, 2],
    [1, 3],
  ] as const) {
    const armStations: TubeStation[] =
      lod === 2
        ? [
            {
              pos: [-0.02, side * 0.165, 0.415],
              rx: 0.056,
              ry: 0.048,
              tone: 0.16,
              mat: MAT.body,
              u: 0.0,
            },
            {
              pos: [0.44, side * 0.195, 0.3],
              rx: 0.022,
              ry: 0.02,
              tone: 1.0,
              mat: MAT.emissive,
              u: 1.0,
            },
          ]
        : lod === 1
          ? [
              {
                pos: [-0.02, side * 0.165, 0.415],
                rx: 0.06,
                ry: 0.052,
                tone: 0.18,
                mat: MAT.trim,
                u: 0.0,
              },
              {
                pos: [0.18, side * 0.245, 0.355],
                rx: 0.04,
                ry: 0.036,
                tone: 0.14,
                mat: MAT.body,
                u: 0.5,
              },
              {
                pos: [0.44, side * 0.195, 0.3],
                rx: 0.02,
                ry: 0.018,
                tone: 1.0,
                mat: MAT.emissive,
                u: 1.0,
              },
            ]
          : [
              {
                pos: [-0.02, side * 0.165, 0.415],
                rx: 0.062,
                ry: 0.054,
                superExp: 0.84,
                tone: 0.18,
                mat: MAT.trim,
                u: 0.0,
                ao: 0.6,
              },
              {
                pos: [0.06, side * 0.255, 0.39],
                rx: 0.052,
                ry: 0.044,
                superExp: 0.84,
                tone: 0.1,
                mat: MAT.body,
                u: 0.25,
              },
              {
                pos: [0.22, side * 0.245, 0.345],
                rx: 0.036,
                ry: 0.032,
                superExp: 0.84,
                tone: 0.16,
                mat: MAT.body,
                u: 0.6,
              },
              {
                pos: [0.36, side * 0.215, 0.315],
                rx: 0.028,
                ry: 0.026,
                superExp: 0.8,
                tone: 0.26,
                mat: MAT.trim,
                u: 0.84,
              },
              {
                pos: [0.44, side * 0.195, 0.3],
                rx: 0.02,
                ry: 0.018,
                tone: 1.0,
                mat: MAT.emissive,
                u: 1.0,
                ao: 1.0,
              },
            ];
    b.addSplineTube(armStations, {
      part,
      sides: armSides,
      subdiv: lod === 0 ? 2 : 1,
      capStart: lod === 0 ? 'dome' : 'open',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: 1,
      creaseDeg: 36,
    });
    b.addAoAnchor([0.02, side * 0.21, 0.41], 0.085, 0.42);

    // Sculpted swept outer stabilizer winglet extending cleanly from each shoulder pod (`LOD0/1`).
    if (lod <= 1) {
      b.addCamberedFoil(
        [
          {
            le: [0.1, side * 0.24, 0.4],
            te: [-0.14, side * 0.21, 0.415],
            thick: 0.026,
            camber: 0.04,
            tone: 0.12,
            topTone: 0.2,
            mat: MAT.body,
            topMat: MAT.body,
            u: 0.0,
            ao: 0.72,
          },
          {
            le: [-0.02, side * 0.39, 0.455],
            te: [-0.22, side * 0.37, 0.465],
            thick: 0.014,
            camber: 0.03,
            tone: 0.24,
            topTone: 0.32,
            mat: MAT.trim,
            topMat: MAT.body,
            u: 0.75,
          },
          {
            le: [-0.12, side * 0.45, 0.485],
            te: [-0.24, side * 0.43, 0.492],
            thick: 0.008,
            camber: 0.02,
            tone: 0.94,
            topTone: 1.0,
            mat: MAT.emissive,
            topMat: MAT.emissive,
            u: 1.0,
          },
        ],
        {
          part,
          chordSegs: lod === 0 ? 3 : 2,
          spanSubdiv: 1,
          upHint: [0, 0, 1],
          creaseDeg: 36,
          capRoot: false,
          capTip: true,
        },
      );
    }
  }

  // 8. Rear sculpted dorsal stabilizer fin (`part = 5`), rooted solidly inside rear hull (`x = -0.20`).
  b.addCamberedFoil(
    lod === 2
      ? [
          {
            le: [-0.18, 0, 0.48],
            te: [-0.34, 0, 0.44],
            thick: 0.03,
            camber: 0.0,
            tone: 0.16,
            topTone: 0.26,
            mat: MAT.body,
            topMat: MAT.trim,
            u: 0.0,
          },
          {
            le: [-0.38, 0, 0.74],
            te: [-0.46, 0, 0.71],
            thick: 0.01,
            camber: 0.0,
            tone: 1.0,
            topTone: 1.0,
            mat: MAT.emissive,
            topMat: MAT.emissive,
            u: 1.0,
          },
        ]
      : [
          {
            le: [-0.18, 0, 0.48],
            te: [-0.34, 0, 0.44],
            thick: 0.034,
            camber: 0.0,
            tone: 0.14,
            topTone: 0.24,
            mat: MAT.body,
            topMat: MAT.trim,
            u: 0.0,
            ao: 0.68,
          },
          {
            le: [-0.29, 0, 0.63],
            te: [-0.41, 0, 0.59],
            thick: 0.02,
            camber: 0.0,
            tone: 0.2,
            topTone: 0.34,
            mat: MAT.body,
            topMat: MAT.trim,
            u: 0.65,
          },
          {
            le: [-0.38, 0, 0.74],
            te: [-0.46, 0, 0.71],
            thick: 0.01,
            camber: 0.0,
            tone: 0.96,
            topTone: 1.0,
            mat: MAT.emissive,
            topMat: MAT.emissive,
            u: 1.0,
          },
        ],
    {
      part: 5,
      chordSegs: lod === 0 ? 3 : 2,
      spanSubdiv: 1,
      upHint: [0, 1, 0],
      creaseDeg: 36,
      capRoot: false,
      capTip: true,
    },
  );
  b.addAoAnchor([-0.26, 0, 0.5], 0.075, 0.38);

  b.finishSpeciesMesh(0);
}

const BUILDERS: readonly ((b: SculptMeshBuilder, lod: FaunaLodLevel) => void)[] = [
  buildGrazer,
  buildGlider,
  buildShoaler,
  buildBurrower,
  buildConstruct,
];

let cachedAtlas: FaunaMeshAtlas | null = null;

/**
 * Builds (and caches) the shared multi-LOD indexed vertex/index atlas covering all 5 ring-native
 * fauna body plans (`LOD0: 1,200–2,800 tris/species`, `LOD1: ~450`, `LOD2: ~150`) with welded
 * smooth normals, crease splits, baked vertex AO, body UVs, and anatomical material regions.
 */
export function buildAllFaunaMeshes(): FaunaMeshAtlas {
  if (cachedAtlas) return cachedAtlas;
  const builder = new SculptMeshBuilder();
  const ranges: FaunaMeshRange[] = [];
  const lodRanges: [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange][] = [];

  for (let planId = 0; planId < FAUNA_BODY_PLANS.length; planId++) {
    const fn = BUILDERS[planId];
    if (!fn) throw new Error(`missing fauna mesh builder for planId=${planId}`);

    const planLods: FaunaMeshRange[] = [];
    for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
      const startVert = builder.vertexCount;
      const firstIndex = builder.indexCount;
      fn(builder, lod as FaunaLodLevel);
      const endVert = builder.vertexCount;
      const endIndex = builder.indexCount;
      planLods.push({
        planId,
        lod: lod as FaunaLodLevel,
        firstIndex,
        indexCount: endIndex - firstIndex,
        baseVertex: 0,
        vertexCount: endVert - startVert,
      });
    }
    const tuple = planLods as [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
    lodRanges.push(tuple);
    ranges.push(tuple[0]);
  }

  cachedAtlas = {
    vertices: new Float32Array(builder.verts),
    indices: new Uint32Array(builder.indices),
    ranges,
    lodRanges,
  };
  return cachedAtlas;
}
