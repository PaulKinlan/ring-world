// Zero-allocation CPU culling and quad uniform packing for SkyDelightersPass.
import { type createCameraFrustumBasis, projectConeNdcBounds } from './bounds.ts';
import {
  MAX_QUADS,
  QUAD_FLOATS,
  QUAD_KIND_CORONA,
  QUAD_KIND_METEOR,
  QUAD_KIND_SISTER,
  QUAD_KIND_STORM,
  writeNormalizedCrossFallback,
} from './pass-shared.ts';
import type {
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
  SisterRingSpec,
} from './schedule.ts';

type CameraFrustum = ReturnType<typeof createCameraFrustumBasis>;
type MeteorPool = ReturnType<typeof createMeteorPool>;
type ArchStormPool = ReturnType<typeof createArchStormPool>;
type CoronaParams = ReturnType<typeof createCoronaParams>;

export function packDelighterQuads(
  d: Float32Array,
  frustum: CameraFrustum,
  sisters: readonly SisterRingSpec[],
  meteors: MeteorPool,
  storms: ArchStormPool,
  corona: CoronaParams,
  meteorRectTmp: Float32Array,
  inertialAngle: number,
  nightGain: number,
  activeMeteors: number,
  activeStorms: number,
  coronaStrength: number,
  segFirst: Int32Array,
  segCount: Int32Array,
): number {
  let quadCount = 0;

  // 1. Distant sister rings (pre-transformed from inertial frame into local sky frame on CPU).
  const sisterFirst = 0;
  if (nightGain > 0.001 && sisters.length > 0) {
    const ca = Math.cos(inertialAngle);
    const sa = Math.sin(inertialAngle);
    for (let i = 0; i < sisters.length && quadCount < MAX_QUADS; i++) {
      const sRing = sisters[i];
      if (!sRing || sRing.brightness <= 0.001) continue;
      // R(+inertialAngle) maps inertial `centerDir` so `dot(dir, cLocal) == dot(R(-a)*dir, centerDir)`.
      const cx = ca * sRing.centerDir[0] + sa * sRing.centerDir[2];
      const cy = sRing.centerDir[1];
      const cz = -sa * sRing.centerDir[0] + ca * sRing.centerDir[2];
      const qOff = 8 + quadCount * QUAD_FLOATS;
      const boundRad = Math.min(sRing.angularRadiusRad * 1.45 + 0.02, 1.5);
      if (!projectConeNdcBounds(frustum, cx, cy, cz, boundRad, d, qOff)) continue;

      const ax = ca * sRing.axis[0] + sa * sRing.axis[2];
      const ay = sRing.axis[1];
      const az = -sa * sRing.axis[0] + ca * sRing.axis[2];
      const dotAC = ax * cx + ay * cy + az * cz;
      let px = ax - cx * dotAC;
      let py = ay - cy * dotAC;
      let pz = az - cz * dotAC;
      const pLen = Math.hypot(px, py, pz);
      if (pLen > 1e-4) {
        px /= pLen;
        py /= pLen;
        pz /= pLen;
      } else {
        writeNormalizedCrossFallback(cx, cy, cz, 0, 1, 0, d, qOff + 8);
        px = d[qOff + 8] ?? 0;
        py = d[qOff + 9] ?? 1;
        pz = d[qOff + 10] ?? 0;
      }
      const foreshorten = Math.min(0.72, Math.max(0.16, Math.abs(dotAC)));
      const brightGain = sRing.brightness * nightGain;

      d[qOff + 4] = cx;
      d[qOff + 5] = cy;
      d[qOff + 6] = cz;
      d[qOff + 7] = sRing.angularRadiusRad;
      d[qOff + 8] = px;
      d[qOff + 9] = py;
      d[qOff + 10] = pz;
      d[qOff + 11] = 1 / foreshorten;
      d[qOff + 12] = sRing.tintRGB[0] * brightGain;
      d[qOff + 13] = sRing.tintRGB[1] * brightGain;
      d[qOff + 14] = sRing.tintRGB[2] * brightGain;
      d[qOff + 15] = sRing.sunPhase;
      d[qOff + 16] = QUAD_KIND_SISTER;
      d[qOff + 17] = Math.cos(boundRad);
      d[qOff + 18] = 0;
      d[qOff + 19] = 0;
      quadCount++;
    }
  }
  const sisterCount = quadCount - sisterFirst;

  // 2. Oblique grazing meteoroids (3-sphere capsule bound culled per slot).
  const meteorFirst = quadCount;
  if (activeMeteors > 0 && nightGain > 0.001) {
    for (let i = 0; i < meteors.length && quadCount < MAX_QUADS; i++) {
      const m = meteors[i];
      if (!m?.active || Math.max(m.r, m.g, m.b) <= 0.001) continue;
      const tailStart = Math.max(0, m.uHead - Math.max(m.tailFrac, 0.05));
      const s0 = (tailStart - 0.08) * m.arcLenRad;
      const s2 = (m.uHead + 0.08) * m.arcLenRad;
      const sMid = 0.5 * (s0 + s2);
      const halfArc = 0.5 * (s2 - s0);
      const rCap = 0.032 + 0.125 * halfArc * halfArc;

      const qOff = 8 + quadCount * QUAD_FLOATS;
      let x0 = 1;
      let y0 = 1;
      let x1 = -1;
      let y1 = -1;
      let fullFallback = false;
      for (let k = 0; k < 3; k++) {
        const ang = k === 0 ? s0 : k === 1 ? sMid : s2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        if (
          !projectConeNdcBounds(
            frustum,
            m.startX * ca + m.tanX * sa,
            m.startY * ca + m.tanY * sa,
            m.startZ * ca + m.tanZ * sa,
            rCap,
            meteorRectTmp,
            0,
          )
        ) {
          fullFallback = true;
          break;
        }
        const tx0 = meteorRectTmp[0] ?? -1;
        const ty0 = meteorRectTmp[1] ?? -1;
        const tx1 = meteorRectTmp[2] ?? 1;
        const ty1 = meteorRectTmp[3] ?? 1;
        if (tx0 === -1 && ty0 === -1 && tx1 === 1 && ty1 === 1) {
          fullFallback = true;
          break;
        }
        if (tx0 < x0) x0 = tx0;
        if (ty0 < y0) y0 = ty0;
        if (tx1 > x1) x1 = tx1;
        if (ty1 > y1) y1 = ty1;
      }
      if (!fullFallback && x0 < x1 && y0 < y1) {
        d[qOff] = x0;
        d[qOff + 1] = y0;
        d[qOff + 2] = x1;
        d[qOff + 3] = y1;
      } else {
        const cMid = Math.cos(sMid);
        const sSin = Math.sin(sMid);
        const mx = m.startX * cMid + m.tanX * sSin;
        const my = m.startY * cMid + m.tanY * sSin;
        const mz = m.startZ * cMid + m.tanZ * sSin;
        if (!projectConeNdcBounds(frustum, mx, my, mz, halfArc + 0.03, d, qOff)) continue;
      }

      const headAng = m.uHead * m.arcLenRad;
      const ch = Math.cos(headAng);
      const sh = Math.sin(headAng);
      d[qOff + 4] = m.startX;
      d[qOff + 5] = m.startY;
      d[qOff + 6] = m.startZ;
      d[qOff + 7] = m.arcLenRad;
      d[qOff + 8] = m.tanX;
      d[qOff + 9] = m.tanY;
      d[qOff + 10] = m.tanZ;
      d[qOff + 11] = m.uHead;
      d[qOff + 12] = m.r;
      d[qOff + 13] = m.g;
      d[qOff + 14] = m.b;
      d[qOff + 15] = m.tailFrac;
      d[qOff + 16] = QUAD_KIND_METEOR;
      d[qOff + 17] = m.startX * ch + m.tanX * sh;
      d[qOff + 18] = m.startY * ch + m.tanY * sh;
      d[qOff + 19] = m.startZ * ch + m.tanZ * sh;
      quadCount++;
    }
  }
  const meteorCount = quadCount - meteorFirst;

  // 3. Distant dark-arch thunderstorm glows (tight 2.66*rad cone matches shader exp(-6.91) cutoff).
  const stormFirst = quadCount;
  if (activeStorms > 0) {
    for (let i = 0; i < storms.length && quadCount < MAX_QUADS; i++) {
      const st = storms[i];
      if (!st?.active || Math.max(st.r, st.g, st.b) <= 0.001) continue;
      const rad = Math.max(st.angularRadiusRad, 0.005);
      const maxAng = Math.min(rad * 2.66, 3.0);
      const qOff = 8 + quadCount * QUAD_FLOATS;
      if (
        !projectConeNdcBounds(
          frustum,
          st.dirX,
          st.dirY,
          st.dirZ,
          Math.min(maxAng + 0.012, 1.5),
          d,
          qOff,
        )
      ) {
        continue;
      }
      d[qOff + 4] = st.dirX;
      d[qOff + 5] = st.dirY;
      d[qOff + 6] = st.dirZ;
      d[qOff + 7] = rad;
      d[qOff + 8] = st.r;
      d[qOff + 9] = st.g;
      d[qOff + 10] = st.b;
      d[qOff + 11] = Math.cos(maxAng);
      d[qOff + 12] = 1 / (rad * rad);
      d[qOff + 13] = 0;
      d[qOff + 14] = 0;
      d[qOff + 15] = 0;
      d[qOff + 16] = QUAD_KIND_STORM;
      d[qOff + 17] = 0;
      d[qOff + 18] = 0;
      d[qOff + 19] = 0;
      quadCount++;
    }
  }
  const stormCount = quadCount - stormFirst;

  // 4. Shadow-plate diamond-ring solar corona during partial occultation.
  const coronaFirst = quadCount;
  if (coronaStrength > 0.001 && quadCount < MAX_QUADS) {
    const alpha = Math.max(corona.starAlpha, 0.003);
    const maxCone =
      corona.diamondFlare > 0.005
        ? Math.min(alpha * 14.0 + 0.025, 0.65)
        : Math.min(alpha * 11.5 + 0.02, 0.55);
    const qOff = 8 + quadCount * QUAD_FLOATS;
    if (
      projectConeNdcBounds(
        frustum,
        corona.starX,
        corona.starY,
        corona.starZ,
        maxCone + 0.02,
        d,
        qOff,
      )
    ) {
      d[qOff + 4] = corona.starX;
      d[qOff + 5] = corona.starY;
      d[qOff + 6] = corona.starZ;
      d[qOff + 7] = alpha;
      d[qOff + 8] = corona.r;
      d[qOff + 9] = corona.g;
      d[qOff + 10] = corona.b;
      d[qOff + 11] = Math.cos(maxCone);
      d[qOff + 12] = corona.diamondX;
      d[qOff + 13] = corona.diamondY;
      d[qOff + 14] = corona.diamondZ;
      d[qOff + 15] = corona.diamondFlare;
      d[qOff + 16] = QUAD_KIND_CORONA;
      writeNormalizedCrossFallback(
        corona.starX,
        corona.starY,
        corona.starZ,
        corona.diamondX,
        corona.diamondY,
        corona.diamondZ,
        d,
        qOff + 17,
      );
      quadCount++;
    }
  }
  const coronaCount = quadCount - coronaFirst;

  segFirst[0] = sisterFirst;
  segCount[0] = sisterCount;
  segFirst[1] = meteorFirst;
  segCount[1] = meteorCount;
  segFirst[2] = stormFirst;
  segCount[2] = stormCount;
  segFirst[3] = coronaFirst;
  segCount[3] = coronaCount;
  return quadCount;
}

export function packDelighterHeaderAndScissor(
  d: Float32Array,
  skyCamScratch: Float32Array,
  quadCount: number,
  fbW: number,
  fbH: number,
  scissorOut: Int32Array,
): boolean {
  let minNdcX = 1;
  let minNdcY = 1;
  let maxNdcX = -1;
  let maxNdcY = -1;
  for (let i = 0; i < quadCount; i++) {
    const qOff = 8 + i * QUAD_FLOATS;
    const x0 = d[qOff] ?? -1;
    const y0 = d[qOff + 1] ?? -1;
    const x1 = d[qOff + 2] ?? 1;
    const y1 = d[qOff + 3] ?? 1;
    if (x0 < minNdcX) minNdcX = x0;
    if (y0 < minNdcY) minNdcY = y0;
    if (x1 > maxNdcX) maxNdcX = x1;
    if (y1 > maxNdcY) maxNdcY = y1;
  }

  const x0 = Math.max(0, Math.floor((minNdcX * 0.5 + 0.5) * fbW));
  const x1 = Math.min(fbW, Math.ceil((maxNdcX * 0.5 + 0.5) * fbW));
  const y0 = Math.max(0, Math.floor((0.5 - maxNdcY * 0.5) * fbH));
  const y1 = Math.min(fbH, Math.ceil((0.5 - minNdcY * 0.5) * fbH));
  const scW = x1 - x0;
  const scH = y1 - y0;
  if (scW <= 0 || scH <= 0) return false;

  scissorOut[0] = x0;
  scissorOut[1] = y0;
  scissorOut[2] = scW;
  scissorOut[3] = scH;

  // vec4 0: cam (camSNorm, eh, rc, cCyl)
  d[0] = skyCamScratch[0] ?? 0;
  d[1] = skyCamScratch[1] ?? 0;
  d[2] = skyCamScratch[2] ?? 1;
  d[3] = skyCamScratch[3] ?? 0;
  // vec4 1: band (halfWOverR, rOverHalfW, u0Norm, quadCount)
  d[4] = skyCamScratch[4] ?? 0;
  d[5] = skyCamScratch[5] ?? 0;
  d[6] = skyCamScratch[6] ?? 0;
  d[7] = quadCount;
  return true;
}
