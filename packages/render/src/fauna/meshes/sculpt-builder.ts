// Welded smooth-normal + crease-split organic mesh builder for procedural fauna (#5228).
import { FAUNA_VERTEX_FLOATS, type FaunaMaterialId } from '../types.ts';
import {
  type AoAnchor,
  clamp01,
  cross3,
  DEG,
  dot3,
  type EllipsoidOptions,
  type FoilOptions,
  type FoilStation,
  MAT,
  normalize3,
  type RawTri,
  type RawVertex,
  type SculptPartWriter,
  smoothstep,
  type TubeOptions,
  type TubeStation,
  TWO_PI,
  type Vec3,
} from './sculpt-math.ts';
import { writeSplineTube } from './sculpt-spline.ts';

/**
 * Welded smooth-normal + crease-split organic mesh builder emitting 12-float (`48 B`) vertices
 * into a shared atlas buffer (`posTone`, `normPart`, `uvAoMat`).
 */
export class SculptMeshBuilder {
  readonly verts: number[] = [];
  readonly indices: number[] = [];

  #partVerts: RawVertex[] = [];
  #partTris: RawTri[] = [];
  readonly #partWriter: SculptPartWriter = {
    beginPart: () => this.#beginPart(),
    pushRaw: (x, y, z, tone, part, u, v, ao, mat) =>
      this.#pushRaw(x, y, z, tone, part, u, v, ao, mat),
    addRawTri: (i0, i1, i2, hint) => this.#addRawTri(i0, i1, i2, hint),
    addRawQuad: (i0, i1, i2, i3, hint) => this.#addRawQuad(i0, i1, i2, i3, hint),
    flushPart: (creaseDeg) => this.#flushPart(creaseDeg),
  };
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
  /**
   * Builds a smooth welded 3D spline tube with parallel-transport frames, asymmetric dorsal/ventral
   * cross-sections, optional rounded dome caps, and crease-aware smooth normals.
   */
  addSplineTube(control: readonly TubeStation[], opts: TubeOptions): void {
    writeSplineTube(this.#partWriter, control, opts);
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
