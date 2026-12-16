// Parallel-transport 3D spline tube loft builder for procedural fauna meshes (#5228).
import {
  catmullRom,
  cross3,
  dot3,
  MAT,
  normalize3,
  type SculptPartWriter,
  type TubeOptions,
  type TubeStation,
  TWO_PI,
  type Vec3,
} from './sculpt-math.ts';

/**
 * Builds a smooth welded 3D spline tube with parallel-transport frames, asymmetric dorsal/ventral
 * cross-sections, optional rounded dome caps, and crease-aware smooth normals.
 */
export function writeSplineTube(
  writer: SculptPartWriter,
  control: readonly TubeStation[],
  opts: TubeOptions,
): void {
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
          bottomScale: (s1.bottomScale ?? 1) + ((s2.bottomScale ?? 1) - (s1.bottomScale ?? 1)) * t,
          ridgeAmp: (s1.ridgeAmp ?? 0) + ((s2.ridgeAmp ?? 0) - (s1.ridgeAmp ?? 0)) * t,
          superExp: (s1.superExp ?? 1) + ((s2.superExp ?? 1) - (s1.superExp ?? 1)) * t,
          tone: s1.tone + (s2.tone - s1.tone) * t,
          topTone:
            (s1.topTone ?? s1.tone) + ((s2.topTone ?? s2.tone) - (s1.topTone ?? s1.tone)) * t,
          bellyTone:
            (s1.bellyTone ?? s1.tone) + ((s2.bellyTone ?? s2.tone) - (s1.bellyTone ?? s1.tone)) * t,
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
  writer.beginPart();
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

      ids.push(writer.pushRaw(px, py, pz, tone, opts.part, uCoord, vCoord, stAo, mat));
      dirs.push(
        normalize3(R[0] * sinA + U[0] * cosA, R[1] * sinA + U[1] * cosA, R[2] * sinA + U[2] * cosA),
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
      writer.addRawQuad(r0[k] as number, r1[k] as number, r1[kn] as number, r0[kn] as number, hint);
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
    const poleId = writer.pushRaw(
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
      writer.addRawTri(poleId, rStart[(k + 1) % sides] as number, rStart[k] as number, hintStart);
    }
  }
  if (capEnd !== 'open') {
    const capDepth = capEnd === 'dome' ? Math.min(lastSt.rx, lastSt.ry) * 0.72 : 0;
    const polePos: Vec3 = [
      lastSt.pos[0] + lastT[0] * capDepth,
      lastSt.pos[1] + lastT[1] * capDepth,
      lastSt.pos[2] + lastT[2] * capDepth,
    ];
    const poleId = writer.pushRaw(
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
      writer.addRawTri(poleId, rEnd[k] as number, rEnd[(k + 1) % sides] as number, hintEnd);
    }
  }

  writer.flushPart(opts.creaseDeg ?? 54);
}
