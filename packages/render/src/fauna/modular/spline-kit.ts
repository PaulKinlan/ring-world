// Parametric Catmull-Rom spline tube and cambered airfoil loft builders (`#5675`).
// Re-exports `SplineMeshBuilder` and sculpted primitives for `parts-{body,limbs,head}.ts`.
import { FAUNA_MATERIAL_ID, type FaunaMaterialId } from '../types.ts';
import {
  catmullRom,
  clamp,
  clamp01,
  cross3,
  dot3,
  lerp,
  normalize3,
  type SplineMeshBuilder,
  superPow,
  type Vec3,
} from './mesh-builder.ts';
import { connectRingPair } from './primitives.ts';

export {
  catmullRom,
  clamp,
  clamp01,
  cross3,
  dot3,
  lerp,
  normalize3,
  rotatePoint,
  SplineMeshBuilder,
  smoothstep,
  superPow,
  type Vec3,
} from './mesh-builder.ts';
export {
  addEllipsoid,
  addPlate,
  addRing,
  type EllipsoidOptions,
  type PlateOptions,
  type RingOptions,
} from './primitives.ts';

const TWO_PI = Math.PI * 2;
const MAT = FAUNA_MATERIAL_ID;

export interface TubeStation {
  readonly pos: Vec3;
  readonly rx: number;
  readonly ry: number;
  readonly topScale?: number;
  readonly bottomScale?: number;
  readonly ridgeAmp?: number;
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

export interface TubeOptions {
  readonly part: number;
  readonly sides: number;
  readonly subdiv?: number;
  readonly upHint?: Vec3;
  readonly capStart?: 'dome' | 'flat' | 'open';
  readonly capEnd?: 'dome' | 'flat' | 'open';
  readonly domeRings?: number;
  readonly creaseDeg?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly bellyMat?: FaunaMaterialId;
  readonly dorsalCut?: number;
  readonly bellyCut?: number;
}

export interface AirfoilStation {
  readonly le: Vec3;
  readonly te: Vec3;
  readonly thick: number;
  readonly camber?: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly u: number;
  readonly ao?: number;
}

export interface AirfoilOptions {
  readonly part: number;
  readonly chordSegs: number;
  readonly spanSubdiv?: number;
  readonly upHint?: Vec3;
  readonly creaseDeg?: number;
  readonly capRoot?: boolean;
  readonly capTip?: boolean;
}

/** Smooth welded Catmull-Rom spline tube with superellipse cross-sections and dome/flat caps. */
export function addSplineTube(
  b: SplineMeshBuilder,
  control: readonly TubeStation[],
  opts: TubeOptions,
): void {
  if (control.length < 2 || opts.sides < 3) return;
  const subdiv = Math.max(1, Math.floor(opts.subdiv ?? 1));
  const sides = Math.max(3, Math.floor(opts.sides));
  const defaultMat = opts.mat ?? MAT.body;
  const dorsalCut = opts.dorsalCut ?? 0.72;
  const bellyCut = opts.bellyCut ?? -0.42;

  const stations: TubeStation[] = [];
  const nCtrl = control.length;
  for (let i = 0; i < nCtrl - 1; i++) {
    const s0 = control[Math.max(0, i - 1)] as TubeStation;
    const s1 = control[i] as TubeStation;
    const s2 = control[i + 1] as TubeStation;
    const s3 = control[Math.min(nCtrl - 1, i + 2)] as TubeStation;
    for (let k = 0; k < subdiv; k++) {
      if (k === 0) {
        stations.push(s1);
        continue;
      }
      const t = k / subdiv;
      const u1 = s1.u ?? i / Math.max(1, nCtrl - 1);
      const u2 = s2.u ?? (i + 1) / Math.max(1, nCtrl - 1);
      const src = t < 0.5 ? s1 : s2;
      stations.push({
        pos: [
          catmullRom(s0.pos[0], s1.pos[0], s2.pos[0], s3.pos[0], t),
          catmullRom(s0.pos[1], s1.pos[1], s2.pos[1], s3.pos[1], t),
          catmullRom(s0.pos[2], s1.pos[2], s2.pos[2], s3.pos[2], t),
        ],
        rx: Math.max(0.002, catmullRom(s0.rx, s1.rx, s2.rx, s3.rx, t)),
        ry: Math.max(0.002, catmullRom(s0.ry, s1.ry, s2.ry, s3.ry, t)),
        topScale: clamp(
          catmullRom(s0.topScale ?? 1, s1.topScale ?? 1, s2.topScale ?? 1, s3.topScale ?? 1, t),
          0.25,
          2.5,
        ),
        bottomScale: clamp(
          catmullRom(
            s0.bottomScale ?? 1,
            s1.bottomScale ?? 1,
            s2.bottomScale ?? 1,
            s3.bottomScale ?? 1,
            t,
          ),
          0.25,
          2.5,
        ),
        ridgeAmp: Math.max(
          0,
          catmullRom(s0.ridgeAmp ?? 0, s1.ridgeAmp ?? 0, s2.ridgeAmp ?? 0, s3.ridgeAmp ?? 0, t),
        ),
        superExp: clamp(
          catmullRom(s0.superExp ?? 1, s1.superExp ?? 1, s2.superExp ?? 1, s3.superExp ?? 1, t),
          0.4,
          2.5,
        ),
        tone: lerp(s1.tone, s2.tone, t),
        topTone: lerp(s1.topTone ?? s1.tone, s2.topTone ?? s2.tone, t),
        bellyTone: lerp(s1.bellyTone ?? s1.tone, s2.bellyTone ?? s2.tone, t),
        mat: src.mat,
        topMat: src.topMat,
        bellyMat: src.bellyMat,
        u: lerp(u1, u2, t),
        ao: lerp(s1.ao ?? 1, s2.ao ?? 1, t),
      });
    }
  }
  stations.push(control[nCtrl - 1] as TubeStation);

  const nSt = stations.length;
  const tangents: Vec3[] = [];
  const rights: Vec3[] = [];
  const ups: Vec3[] = [];
  const initUp = opts.upHint ?? [0, 0, 1];
  for (let i = 0; i < nSt; i++) {
    const prev = (stations[Math.max(0, i - 1)] as TubeStation).pos;
    const next = (stations[Math.min(nSt - 1, i + 1)] as TubeStation).pos;
    const T = normalize3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]);
    tangents.push(T);
    let refUp = i === 0 ? initUp : (ups[i - 1] as Vec3);
    let d = dot3(refUp, T);
    if (Math.abs(d) > 0.98) {
      refUp = Math.abs(T[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      d = dot3(refUp, T);
    }
    const U = normalize3(refUp[0] - T[0] * d, refUp[1] - T[1] * d, refUp[2] - T[2] * d);
    const R = normalize3(...cross3(T, U));
    rights.push(R);
    ups.push(normalize3(...cross3(R, T)));
  }

  const capStart = opts.capStart ?? 'dome';
  const capEnd = opts.capEnd ?? 'dome';
  const domeRings = Math.max(1, Math.floor(opts.domeRings ?? (sides >= 10 ? 2 : 1)));
  const all: { st: TubeStation; T: Vec3; R: Vec3; U: Vec3 }[] = [];

  const pushCap = (baseIdx: number, dir: -1 | 1): void => {
    const st = stations[baseIdx] as TubeStation;
    const T = tangents[baseIdx] as Vec3;
    const R = rights[baseIdx] as Vec3;
    const U = ups[baseIdx] as Vec3;
    const depth = Math.min(st.rx, st.ry) * 0.68;
    for (let k = 1; k <= domeRings; k++) {
      const d = dir < 0 ? domeRings - k + 1 : k;
      const ang = (d / (domeRings + 1)) * (Math.PI * 0.5);
      const sc = Math.cos(ang);
      const off = Math.sin(ang) * depth * dir;
      all.push({
        st: {
          ...st,
          pos: [st.pos[0] + T[0] * off, st.pos[1] + T[1] * off, st.pos[2] + T[2] * off],
          rx: Math.max(0.0015, st.rx * sc),
          ry: Math.max(0.0015, st.ry * sc),
        },
        T,
        R,
        U,
      });
    }
  };

  if (capStart === 'dome') pushCap(0, -1);
  for (let i = 0; i < nSt; i++) {
    all.push({
      st: stations[i] as TubeStation,
      T: tangents[i] as Vec3,
      R: rights[i] as Vec3,
      U: ups[i] as Vec3,
    });
  }
  if (capEnd === 'dome') pushCap(nSt - 1, 1);

  b.beginPart();
  const cosTable = new Float64Array(sides);
  const sinTable = new Float64Array(sides);
  for (let s = 0; s < sides; s++) {
    const ang = (s / sides) * TWO_PI;
    cosTable[s] = Math.cos(ang);
    sinTable[s] = Math.sin(ang);
  }
  const rings: number[][] = [];
  for (let r = 0; r < all.length; r++) {
    const { st, R, U } = all[r] as { st: TubeStation; T: Vec3; R: Vec3; U: Vec3 };
    const uCoord = st.u ?? r / Math.max(1, all.length - 1);
    const exp = st.superExp ?? 1;
    const topSc = st.topScale ?? 1;
    const botSc = st.bottomScale ?? 1;
    const ridge = st.ridgeAmp ?? 0;
    const ring: number[] = [];
    for (let s = 0; s < sides; s++) {
      const ca = cosTable[s] as number;
      const sa = sinTable[s] as number;
      const localR = superPow(sa, exp) * st.rx;
      let localU = superPow(ca, exp) * st.ry * (ca >= 0 ? topSc : botSc);
      if (ca > 0 && ridge > 0) localU += ridge * ca * ca * ca;
      const isTop = ca > dorsalCut;
      const isBelly = ca < bellyCut;
      const mat = isTop
        ? (st.topMat ?? opts.topMat ?? st.mat ?? defaultMat)
        : isBelly
          ? (st.bellyMat ?? opts.bellyMat ?? st.mat ?? defaultMat)
          : (st.mat ?? defaultMat);
      const tone = isTop ? (st.topTone ?? st.tone) : isBelly ? (st.bellyTone ?? st.tone) : st.tone;
      ring.push(
        b.pushRaw(
          st.pos[0] + R[0] * localR + U[0] * localU,
          st.pos[1] + R[1] * localR + U[1] * localU,
          st.pos[2] + R[2] * localR + U[2] * localU,
          tone,
          opts.part,
          uCoord,
          clamp01(0.5 + 0.5 * ca),
          st.ao ?? 1,
          mat,
        ),
      );
    }
    rings.push(ring);
  }

  for (let r = 0; r < rings.length - 1; r++) {
    connectRingPair(
      b,
      rings[r] as number[],
      rings[r + 1] as number[],
      (all[r] as { st: TubeStation }).st.pos,
      (all[r + 1] as { st: TubeStation }).st.pos,
    );
  }

  const closeCap = (ringIdx: number, dir: -1 | 1, isDome: boolean): void => {
    const ring = rings[ringIdx] as number[];
    const { st, T } = all[ringIdx] as { st: TubeStation; T: Vec3 };
    const depth = isDome ? Math.min(st.rx, st.ry) * 0.25 : 0;
    const apex = b.pushRaw(
      st.pos[0] + T[0] * depth * dir,
      st.pos[1] + T[1] * depth * dir,
      st.pos[2] + T[2] * depth * dir,
      st.tone,
      opts.part,
      st.u ?? (dir < 0 ? 0 : 1),
      0.5,
      st.ao ?? 1,
      st.mat ?? defaultMat,
    );
    const hint: Vec3 = [T[0] * dir, T[1] * dir, T[2] * dir];
    for (let s = 0; s < sides; s++) {
      b.addTri(apex, ring[s] as number, ring[(s + 1) % sides] as number, hint);
    }
  };
  if (capStart !== 'open') closeCap(0, -1, capStart === 'dome');
  if (capEnd !== 'open') closeCap(rings.length - 1, 1, capEnd === 'dome');
  b.flushPart(opts.creaseDeg ?? 55);
}

/** Cambered aerodynamic airfoil loft for wings, sails, pectoral foils, and tail flukes. */
export function addAirfoil(
  b: SplineMeshBuilder,
  control: readonly AirfoilStation[],
  opts: AirfoilOptions,
): void {
  if (control.length < 2) return;
  const chordSegs = Math.max(2, Math.floor(opts.chordSegs));
  const subdiv = Math.max(1, Math.floor(opts.spanSubdiv ?? 1));
  const upHint = opts.upHint ?? [0, 0, 1];

  const stations: AirfoilStation[] = [];
  const nCtrl = control.length;
  for (let i = 0; i < nCtrl - 1; i++) {
    const a0 = control[Math.max(0, i - 1)] as AirfoilStation;
    const a = control[i] as AirfoilStation;
    const c = control[i + 1] as AirfoilStation;
    const c1 = control[Math.min(nCtrl - 1, i + 2)] as AirfoilStation;
    for (let k = 0; k < subdiv; k++) {
      if (k === 0) {
        stations.push(a);
        continue;
      }
      const t = k / subdiv;
      stations.push({
        le: [
          catmullRom(a0.le[0], a.le[0], c.le[0], c1.le[0], t),
          catmullRom(a0.le[1], a.le[1], c.le[1], c1.le[1], t),
          catmullRom(a0.le[2], a.le[2], c.le[2], c1.le[2], t),
        ],
        te: [
          catmullRom(a0.te[0], a.te[0], c.te[0], c1.te[0], t),
          catmullRom(a0.te[1], a.te[1], c.te[1], c1.te[1], t),
          catmullRom(a0.te[2], a.te[2], c.te[2], c1.te[2], t),
        ],
        thick: Math.max(0.002, catmullRom(a0.thick, a.thick, c.thick, c1.thick, t)),
        camber: clamp(
          catmullRom(a0.camber ?? 0.06, a.camber ?? 0.06, c.camber ?? 0.06, c1.camber ?? 0.06, t),
          -0.25,
          0.25,
        ),
        tone: lerp(a.tone, c.tone, t),
        topTone: lerp(a.topTone ?? a.tone, c.topTone ?? c.tone, t),
        mat: t < 0.5 ? a.mat : c.mat,
        topMat: t < 0.5 ? a.topMat : c.topMat,
        u: lerp(a.u, c.u, t),
        ao: lerp(a.ao ?? 1, c.ao ?? 1, t),
      });
    }
  }
  stations.push(control[nCtrl - 1] as AirfoilStation);

  b.beginPart();
  const nChord = chordSegs * 2;
  const rings: number[][] = [];
  const centers: Vec3[] = [];
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i] as AirfoilStation;
    const cx = st.te[0] - st.le[0];
    const cy = st.te[1] - st.le[1];
    const cz = st.te[2] - st.le[2];
    const chordLen = Math.max(1e-4, Math.hypot(cx, cy, cz));
    const prevSt = stations[Math.max(0, i - 1)] as AirfoilStation;
    const nextSt = stations[Math.min(stations.length - 1, i + 1)] as AirfoilStation;
    const spanVec = normalize3(
      nextSt.le[0] - prevSt.le[0],
      nextSt.le[1] - prevSt.le[1],
      nextSt.le[2] - prevSt.le[2],
    );
    const chordDir: Vec3 = [cx / chordLen, cy / chordLen, cz / chordLen];
    let normal = normalize3(...cross3(chordDir, spanVec));
    if (dot3(normal, upHint) < 0) normal = [-normal[0], -normal[1], -normal[2]];

    centers.push([
      (st.le[0] + st.te[0]) * 0.5,
      (st.le[1] + st.te[1]) * 0.5,
      (st.le[2] + st.te[2]) * 0.5,
    ]);
    const ring: number[] = [];
    const camb = st.camber ?? 0.06;
    for (let k = 0; k < nChord; k++) {
      const isUpper = k <= chordSegs;
      const s = isUpper ? k / chordSegs : (nChord - k) / chordSegs;
      const halfT = st.thick * 0.5 * (Math.sqrt(Math.max(0, s)) * (1 - 0.88 * s) * 2.55 + 0.04);
      const zOff = camb * chordLen * 4 * s * (1 - s) + (isUpper ? halfT : -halfT);
      const mat = isUpper ? (st.topMat ?? st.mat ?? MAT.membrane) : (st.mat ?? MAT.membrane);
      ring.push(
        b.pushRaw(
          st.le[0] + cx * s + normal[0] * zOff,
          st.le[1] + cy * s + normal[1] * zOff,
          st.le[2] + cz * s + normal[2] * zOff,
          isUpper ? (st.topTone ?? st.tone) : st.tone,
          opts.part,
          st.u,
          isUpper ? 0.5 + 0.5 * s : 0.5 - 0.5 * s,
          st.ao ?? 1,
          mat,
        ),
      );
    }
    rings.push(ring);
  }

  for (let r = 0; r < rings.length - 1; r++) {
    connectRingPair(
      b,
      rings[r] as number[],
      rings[r + 1] as number[],
      centers[r] as Vec3,
      centers[r + 1] as Vec3,
    );
  }

  const capEnd = (idx: number, dir: -1 | 1): void => {
    const ring = rings[idx] as number[];
    const c = centers[idx] as Vec3;
    const nb = centers[clamp(idx + dir, 0, centers.length - 1)] as Vec3;
    const dx = c[0] - nb[0];
    const dy = c[1] - nb[1];
    const dz = c[2] - nb[2];
    const spanStep = Math.hypot(dx, dy, dz);
    const hint = normalize3(dx, dy, dz);
    const st = stations[idx] as AirfoilStation;
    const cx = st.te[0] - st.le[0];
    const cy = st.te[1] - st.le[1];
    const cz = st.te[2] - st.le[2];
    const chordLen = Math.hypot(cx, cy, cz);
    const tipExt = dir < 0 ? Math.min(chordLen * 0.18, spanStep * 0.35) : 0;
    const sweepShift = dir < 0 && chordLen > 1e-4 ? 0.08 : 0;
    const apex = b.pushRaw(
      c[0] + hint[0] * tipExt + cx * sweepShift,
      c[1] + hint[1] * tipExt + cy * sweepShift,
      c[2] + hint[2] * tipExt + cz * sweepShift,
      st.tone,
      opts.part,
      st.u,
      0.5,
      st.ao ?? 1,
      st.mat ?? MAT.membrane,
    );
    for (let k = 0; k < nChord; k++) {
      b.addTri(apex, ring[k] as number, ring[(k + 1) % nChord] as number, hint);
    }
  };
  if (opts.capRoot !== false) capEnd(0, 1);
  if (opts.capTip !== false) capEnd(rings.length - 1, -1);
  b.flushPart(opts.creaseDeg ?? 48);
}
