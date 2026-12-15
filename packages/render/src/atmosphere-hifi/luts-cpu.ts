// Zero-allocation, loop-hoisted pure TypeScript implementations of the atmosphere-hifi LUT builders
// used both as the Design-70 `ALGO_TS_FIRST` reference and as the fallback when WebAssembly is blocked.
import {
  clamp,
  HIFI_INV_FOUR_PI,
  HIFI_PI,
  HIFI_TWO_PI,
  type HifiAtmosParams,
  lutSlabDistanceM,
  miePhaseCornetteShanks,
  rayleighPhase,
  smoothstep,
  transmittanceSlabDistanceM,
} from './model.ts';

const MS_DIR_COUNT = 64;
const TRANS_COS_MIN = -0.15;

function transU(cosZ: number): number {
  const c = clamp(cosZ, TRANS_COS_MIN, 1);
  if (c >= 0) return 0.5 + 0.5 * Math.sqrt(c);
  return 0.5 - 0.5 * Math.sqrt(-c / -TRANS_COS_MIN);
}

function skyViewVToEl(v: number): number {
  const vc = clamp(v, 0, 1);
  const d = vc - 0.5;
  const s = d < 0 ? -1 : 1;
  const t = 2 * Math.abs(d);
  return s * (HIFI_PI * 0.5) * t * t;
}

function bakeLutColumn(
  lutData: Float32Array,
  lutW: number,
  lutH: number,
  u: number,
  out: Float64Array,
  outOffset: number,
  outStride: number,
): void {
  if (lutW <= 0 || lutH <= 0) return;
  const fx = clamp(u, 0, 1) * (lutW - 1);
  const x0 = Math.floor(fx);
  const x1 = Math.min(lutW - 1, x0 + 1);
  const tx = fx - x0;
  const omx = 1 - tx;
  for (let y = 0; y < lutH; y++) {
    const i0 = (y * lutW + x0) * 4;
    const i1 = (y * lutW + x1) * 4;
    const dst = outOffset + y * outStride;
    out[dst] = (lutData[i0] ?? 0) * omx + (lutData[i1] ?? 0) * tx;
    out[dst + 1] = (lutData[i0 + 1] ?? 0) * omx + (lutData[i1 + 1] ?? 0) * tx;
    out[dst + 2] = (lutData[i0 + 2] ?? 0) * omx + (lutData[i1 + 2] ?? 0) * tx;
  }
}

/** Zero-alloc pure-TS transmittance LUT builder with geometric quadrature for interior rays. */
export function buildTransmittanceLutCpuTsCore(
  params: HifiAtmosParams,
  width = 128,
  height = 32,
  steps = 40,
): Float32Array {
  const len = Math.max(0, width) * Math.max(0, height) * 4;
  const data = new Float32Array(len);
  if (len === 0) return data;
  if (params.isVacuum || params.airThicknessM <= 0 || steps <= 0) {
    for (let idx = 0; idx < len; idx += 4) {
      data[idx] = 1;
      data[idx + 1] = 1;
      data[idx + 2] = 1;
      data[idx + 3] = 1;
    }
    return data;
  }

  const airM = params.airThicknessM;
  const invRayH = -1 / params.rayScaleHeightM;
  const invMieH = -1 / params.mieScaleHeightM;
  const ozC = params.ozoneCenterM;
  const invOzW = 1 / params.ozoneHalfWidthM;
  const rayB0 = params.rayleighBeta[0];
  const rayB1 = params.rayleighBeta[1];
  const rayB2 = params.rayleighBeta[2];
  const mieExt = params.mieExtinction;
  const ozE0 = params.ozoneExtinction[0];
  const ozE1 = params.ozoneExtinction[1];
  const ozE2 = params.ozoneExtinction[2];

  const cosZArr = new Float64Array(width);
  for (let i = 0; i < width; i++) {
    const u = width > 1 ? i / (width - 1) : 0;
    if (u >= 0.5) {
      const t = 2 * u - 1;
      cosZArr[i] = t * t;
    } else {
      const t = 1 - 2 * u;
      cosZArr[i] = TRANS_COS_MIN * t * t;
    }
  }

  let out = 0;
  for (let j = 0; j < height; j++) {
    const h = (height > 1 ? j / (height - 1) : 0) * airM;
    for (let i = 0; i < width; i++) {
      const cosZ = cosZArr[i] as number;
      const distM = transmittanceSlabDistanceM(h, cosZ, airM);
      if (distM <= 0) {
        data[out] = 1;
        data[out + 1] = 1;
        data[out + 2] = 1;
        data[out + 3] = 1;
        out += 4;
        continue;
      }

      const dt = distM / steps;
      const effCos = cosZ >= 0 ? cosZ : cosZ * 0.25;
      const dy = effCos * dt;
      const y0 = h + 0.5 * dy;
      const yLast = h + (steps - 0.5) * dy;
      let sumRay = 0;
      let sumMie = 0;
      let sumOz = 0;

      if (y0 >= 0 && y0 <= airM && yLast >= 0 && yLast <= airM) {
        let rayD = Math.exp(y0 * invRayH);
        const rayStep = Math.exp(dy * invRayH);
        let mieD = Math.exp(y0 * invMieH);
        const mieStep = Math.exp(dy * invMieH);
        let y = y0;
        for (let s = 0; s < steps; s++) {
          sumRay += rayD;
          sumMie += mieD;
          const oz = 1 - Math.abs(y - ozC) * invOzW;
          if (oz > 0) sumOz += oz;
          rayD *= rayStep;
          mieD *= mieStep;
          y += dy;
        }
      } else {
        for (let s = 0; s < steps; s++) {
          const rawY = h + (s + 0.5) * dy;
          const y = rawY <= 0 ? 0 : Math.min(rawY, airM);
          sumRay += Math.exp(y * invRayH);
          sumMie += Math.exp(y * invMieH);
          const oz = 1 - Math.abs(y - ozC) * invOzW;
          if (oz > 0) sumOz += oz;
        }
      }

      const mTau = sumMie * mieExt;
      data[out] = Math.exp(-(rayB0 * sumRay + mTau + ozE0 * sumOz) * dt);
      data[out + 1] = Math.exp(-(rayB1 * sumRay + mTau + ozE1 * sumOz) * dt);
      data[out + 2] = Math.exp(-(rayB2 * sumRay + mTau + ozE2 * sumOz) * dt);
      data[out + 3] = 1;
      out += 4;
    }
  }
  return data;
}

/** Zero-alloc hoisted pure-TS multiple-scattering LUT builder (`(j, d)` ray march shared across `sunCos`). */
export function buildMultiScatterLutCpuTsCore(
  params: HifiAtmosParams,
  transData: Float32Array,
  transW: number,
  transH: number,
  size = 32,
  raySteps = 20,
): Float32Array {
  const len = Math.max(0, size) * Math.max(0, size) * 4;
  const data = new Float32Array(len);
  if (len === 0 || params.isVacuum || params.airThicknessM <= 0 || raySteps <= 0) {
    return data;
  }

  const airM = params.airThicknessM;
  const invAirM = 1 / airM;
  const invRayH = -1 / params.rayScaleHeightM;
  const invMieH = -1 / params.mieScaleHeightM;
  const ozC = params.ozoneCenterM;
  const invOzW = 1 / params.ozoneHalfWidthM;
  const rayB0 = params.rayleighBeta[0];
  const rayB1 = params.rayleighBeta[1];
  const rayB2 = params.rayleighBeta[2];
  const mieScat = params.mieScattering;
  const mieExt = params.mieExtinction;
  const ozE0 = params.ozoneExtinction[0];
  const ozE1 = params.ozoneExtinction[1];
  const ozE2 = params.ozoneExtinction[2];
  const alb0 = params.groundAlbedo[0];
  const alb1 = params.groundAlbedo[1];
  const alb2 = params.groundAlbedo[2];
  const star0 = params.starRadiance[0];
  const star1 = params.starRadiance[1];
  const star2 = params.starRadiance[2];

  const rowStride = size * 3;
  const transTbl = new Float64Array(Math.max(1, transH) * rowStride);
  const sunVisStar0 = new Float64Array(size);
  const sunVisStar1 = new Float64Array(size);
  const sunVisStar2 = new Float64Array(size);
  const gMul0 = new Float64Array(size);
  const gMul1 = new Float64Array(size);
  const gMul2 = new Float64Array(size);
  let firstActive = size;
  let firstPos = size;

  for (let i = 0; i < size; i++) {
    const sunCos = (size > 1 ? i / (size - 1) : 0) * 2 - 1;
    const sunHVis = smoothstep(-0.12, 0.06, sunCos);
    if (firstActive === size && sunHVis > 0) firstActive = i;
    if (firstPos === size && sunCos >= 0) firstPos = i;
    bakeLutColumn(transData, transW, transH, transU(sunCos), transTbl, i * 3, rowStride);
    const visInv4Pi = HIFI_INV_FOUR_PI * sunHVis;
    sunVisStar0[i] = visInv4Pi * star0;
    sunVisStar1[i] = visInv4Pi * star1;
    sunVisStar2[i] = visInv4Pi * star2;
    const gScale = (Math.max(0, sunCos) * sunHVis) / HIFI_PI;
    gMul0[i] = alb0 * gScale * star0 * (transTbl[i * 3] ?? 1);
    gMul1[i] = alb1 * gScale * star1 * (transTbl[i * 3 + 1] ?? 1);
    gMul2[i] = alb2 * gScale * star2 * (transTbl[i * 3 + 2] ?? 1);
  }

  const l2 = new Float64Array(size * 3);
  const invN = 1 / MS_DIR_COUNT;

  for (let j = 0; j < size; j++) {
    const hM = (size > 1 ? j / (size - 1) : 0) * airM;
    l2.fill(0);
    let fMs0 = 0;
    let fMs1 = 0;
    let fMs2 = 0;
    let accG0 = 0;
    let accG1 = 0;
    let accG2 = 0;

    for (let d = 0; d < MS_DIR_COUNT; d++) {
      const z = 1 - (2 * (d + 0.5)) / MS_DIR_COUNT;
      const dist = lutSlabDistanceM(hM, z, airM);
      const dt = dist / raySteps;
      let acc0 = 1;
      let acc1 = 1;
      let acc2 = 1;

      for (let s = 0; s < raySteps; s++) {
        const rawY = hM + z * (s + 0.5) * dt;
        const y = rawY <= 0 ? 0 : Math.min(rawY, airM);
        const rayD = Math.exp(y * invRayH);
        const mieD = Math.exp(y * invMieH);
        const ozD = Math.max(0, 1 - Math.abs(y - ozC) * invOzW);
        const rs0 = rayB0 * rayD;
        const rs1 = rayB1 * rayD;
        const rs2 = rayB2 * rayD;
        const ms = mieScat * mieD;
        const me = mieExt * mieD;
        const scat0 = rs0 + ms;
        const scat1 = rs1 + ms;
        const scat2 = rs2 + ms;
        const ext0 = rs0 + me + ozE0 * ozD;
        const ext1 = rs1 + me + ozE1 * ozD;
        const ext2 = rs2 + me + ozE2 * ozD;

        const st0 = Math.exp(-ext0 * dt);
        const st1 = Math.exp(-ext1 * dt);
        const st2 = Math.exp(-ext2 * dt);
        const w0 = acc0 * scat0 * (ext0 > 1e-12 ? (1 - st0) / ext0 : dt);
        const w1 = acc1 * scat1 * (ext1 > 1e-12 ? (1 - st1) / ext1 : dt);
        const w2 = acc2 * scat2 * (ext2 > 1e-12 ? (1 - st2) / ext2 : dt);
        fMs0 += w0;
        fMs1 += w1;
        fMs2 += w2;

        if (firstActive < size) {
          const fy = clamp(y * invAirM, 0, 1) * (transH - 1);
          const y0 = Math.floor(fy);
          const y1 = Math.min(transH - 1, y0 + 1);
          const ty = fy - y0;
          const omty = 1 - ty;
          const p0 = y0 * rowStride;
          const p1 = y1 * rowStride;
          const aboveAir = y >= airM;

          for (let i = firstActive; i < size; i++) {
            const c = i * 3;
            let stR = 1;
            let stG = 1;
            let stB = 1;
            if (!aboveAir || i < firstPos) {
              stR = (transTbl[p0 + c] ?? 0) * omty + (transTbl[p1 + c] ?? 0) * ty;
              stG = (transTbl[p0 + c + 1] ?? 0) * omty + (transTbl[p1 + c + 1] ?? 0) * ty;
              stB = (transTbl[p0 + c + 2] ?? 0) * omty + (transTbl[p1 + c + 2] ?? 0) * ty;
            }
            l2[c] = (l2[c] ?? 0) + w0 * (sunVisStar0[i] ?? 0) * stR;
            l2[c + 1] = (l2[c + 1] ?? 0) + w1 * (sunVisStar1[i] ?? 0) * stG;
            l2[c + 2] = (l2[c + 2] ?? 0) + w2 * (sunVisStar2[i] ?? 0) * stB;
          }
        }

        acc0 *= st0;
        acc1 *= st1;
        acc2 *= st2;
      }

      if (z < 0 && -z * 450_000 > hM) {
        accG0 += acc0;
        accG1 += acc1;
        accG2 += acc2;
      }
    }

    const avgF0 = clamp((fMs0 + accG0 * alb0) * invN, 0, 0.9999);
    const avgF1 = clamp((fMs1 + accG1 * alb1) * invN, 0, 0.9999);
    const avgF2 = clamp((fMs2 + accG2 * alb2) * invN, 0, 0.9999);
    const fAvg = (avgF0 + avgF1 + avgF2) / 3;
    const invD0 = invN / Math.max(1 - avgF0, 1e-4);
    const invD1 = invN / Math.max(1 - avgF1, 1e-4);
    const invD2 = invN / Math.max(1 - avgF2, 1e-4);

    let out = j * size * 4;
    for (let i = 0; i < size; i++) {
      if (i >= firstActive) {
        const c = i * 3;
        data[out] = ((l2[c] ?? 0) + accG0 * (gMul0[i] ?? 0)) * invD0;
        data[out + 1] = ((l2[c + 1] ?? 0) + accG1 * (gMul1[i] ?? 0)) * invD1;
        data[out + 2] = ((l2[c + 2] ?? 0) + accG2 * (gMul2[i] ?? 0)) * invD2;
      }
      data[out + 3] = fAvg;
      out += 4;
    }
  }
  return data;
}

/** O(height*steps + width*height) zero-alloc pure-TS sky-view LUT builder. */
export function buildSkyViewLutCpuTsCore(
  params: HifiAtmosParams,
  transData: Float32Array,
  transW: number,
  transH: number,
  msData: Float32Array,
  msW: number,
  msH: number,
  camHMetres: number,
  sunDir: readonly [number, number, number],
  sunVis: number,
  width = 192,
  height = 96,
  steps = 24,
): Float32Array {
  const len = Math.max(0, width) * Math.max(0, height) * 4;
  const data = new Float32Array(len);
  if (len === 0) return data;
  if (params.isVacuum || params.airThicknessM <= 0) {
    for (let out = 3; out < len; out += 4) data[out] = 1;
    return data;
  }

  const airM = params.airThicknessM;
  const invAirM = 1 / airM;
  const invRayH = -1 / params.rayScaleHeightM;
  const invMieH = -1 / params.mieScaleHeightM;
  const ozC = params.ozoneCenterM;
  const invOzW = 1 / params.ozoneHalfWidthM;
  const rayB0 = params.rayleighBeta[0];
  const rayB1 = params.rayleighBeta[1];
  const rayB2 = params.rayleighBeta[2];
  const mieScat = params.mieScattering;
  const mieExt = params.mieExtinction;
  const mieG = params.mieG;
  const ozE0 = params.ozoneExtinction[0];
  const ozE1 = params.ozoneExtinction[1];
  const ozE2 = params.ozoneExtinction[2];
  const sx = sunDir[0];
  const sy = sunDir[1];
  const sz = sunDir[2];
  const szPos = sz >= 0;
  const sunHVis = smoothstep(-0.12, 0.06, sz) * clamp(sunVis, 0, 1);
  const star0 = params.starRadiance[0] * sunHVis;
  const star1 = params.starRadiance[1] * sunHVis;
  const star2 = params.starRadiance[2] * sunHVis;
  const night0 = params.tintRGB[0] * 0.004;
  const night1 = params.tintRGB[1] * 0.0055;
  const night2 = params.tintRGB[2] * 0.008;

  const trans1D = new Float64Array(Math.max(1, transH) * 3);
  const ms1D = new Float64Array(Math.max(1, msH) * 3);
  bakeLutColumn(transData, transW, transH, transU(sz), trans1D, 0, 3);
  bakeLutColumn(msData, msW, msH, clamp(sz * 0.5 + 0.5, 0, 1), ms1D, 0, 3);

  const cosAz = new Float64Array(width);
  const sinAz = new Float64Array(width);
  for (let i = 0; i < width; i++) {
    const az = (width > 1 ? i / (width - 1) : 0) * HIFI_TWO_PI;
    cosAz[i] = Math.cos(az);
    sinAz[i] = Math.sin(az);
  }

  let out = 0;
  for (let j = 0; j < height; j++) {
    const v = height > 1 ? j / (height - 1) : 0.5;
    const el = skyViewVToEl(v);
    const cosEl = Math.cos(el);
    const dz = Math.sin(el);
    const dist = lutSlabDistanceM(camHMetres, dz, airM);
    if (dist <= 0 || steps <= 0) {
      for (let i = 0; i < width; i++) {
        data[out + 3] = 1;
        out += 4;
      }
      continue;
    }

    let acc0 = 1;
    let acc1 = 1;
    let acc2 = 1;
    let vecRay0 = 0;
    let vecRay1 = 0;
    let vecRay2 = 0;
    let vecMie0 = 0;
    let vecMie1 = 0;
    let vecMie2 = 0;
    let vecOth0 = 0;
    let vecOth1 = 0;
    let vecOth2 = 0;
    let tPrev = 0;

    for (let s = 0; s < steps; s++) {
      const fMid = (s + 0.5) / steps;
      const fNext = (s + 1) / steps;
      const tMid = dist * fMid * fMid;
      const tNext = dist * fNext * fNext;
      const dt = tNext - tPrev;
      tPrev = tNext;

      const rawY = camHMetres + dz * tMid;
      const y = rawY <= 0 ? 0 : Math.min(rawY, airM);
      const rayD = Math.exp(y * invRayH);
      const mieD = Math.exp(y * invMieH);
      const ozD = Math.max(0, 1 - Math.abs(y - ozC) * invOzW);
      const rs0 = rayB0 * rayD;
      const rs1 = rayB1 * rayD;
      const rs2 = rayB2 * rayD;
      const msVal = mieScat * mieD;
      const me = mieExt * mieD;
      const scat0 = rs0 + msVal;
      const scat1 = rs1 + msVal;
      const scat2 = rs2 + msVal;
      const ext0 = rs0 + me + ozE0 * ozD;
      const ext1 = rs1 + me + ozE1 * ozD;
      const ext2 = rs2 + me + ozE2 * ozD;

      const yn = clamp(y * invAirM, 0, 1);
      let sunT0 = 1;
      let sunT1 = 1;
      let sunT2 = 1;
      if (!(y >= airM && szPos) && transH > 0) {
        const tf = yn * (transH - 1);
        const y0 = Math.floor(tf);
        const y1 = Math.min(transH - 1, y0 + 1);
        const ty = tf - y0;
        const omty = 1 - ty;
        sunT0 = (trans1D[y0 * 3] ?? 0) * omty + (trans1D[y1 * 3] ?? 0) * ty;
        sunT1 = (trans1D[y0 * 3 + 1] ?? 0) * omty + (trans1D[y1 * 3 + 1] ?? 0) * ty;
        sunT2 = (trans1D[y0 * 3 + 2] ?? 0) * omty + (trans1D[y1 * 3 + 2] ?? 0) * ty;
      }

      let msT0 = 0;
      let msT1 = 0;
      let msT2 = 0;
      if (msH > 0) {
        const mf = yn * (msH - 1);
        const m0 = Math.floor(mf);
        const m1 = Math.min(msH - 1, m0 + 1);
        const mty = mf - m0;
        const ommty = 1 - mty;
        msT0 = (ms1D[m0 * 3] ?? 0) * ommty + (ms1D[m1 * 3] ?? 0) * mty;
        msT1 = (ms1D[m0 * 3 + 1] ?? 0) * ommty + (ms1D[m1 * 3 + 1] ?? 0) * mty;
        msT2 = (ms1D[m0 * 3 + 2] ?? 0) * ommty + (ms1D[m1 * 3 + 2] ?? 0) * mty;
      }

      const st0 = Math.exp(-ext0 * dt);
      const st1 = Math.exp(-ext1 * dt);
      const st2 = Math.exp(-ext2 * dt);
      const ai0 = acc0 * (ext0 > 1e-12 ? (1 - st0) / ext0 : dt);
      const ai1 = acc1 * (ext1 > 1e-12 ? (1 - st1) / ext1 : dt);
      const ai2 = acc2 * (ext2 > 1e-12 ? (1 - st2) / ext2 : dt);
      const sl0 = star0 * sunT0;
      const sl1 = star1 * sunT1;
      const sl2 = star2 * sunT2;

      vecRay0 += ai0 * rs0 * sl0;
      vecRay1 += ai1 * rs1 * sl1;
      vecRay2 += ai2 * rs2 * sl2;
      vecMie0 += ai0 * msVal * sl0;
      vecMie1 += ai1 * msVal * sl1;
      vecMie2 += ai2 * msVal * sl2;
      vecOth0 += ai0 * (scat0 * msT0 + night0 * ext0);
      vecOth1 += ai1 * (scat1 * msT1 + night1 * ext1);
      vecOth2 += ai2 * (scat2 * msT2 + night2 * ext2);

      acc0 *= st0;
      acc1 *= st1;
      acc2 *= st2;
    }

    const transAvg = (acc0 + acc1 + acc2) / 3;
    const dzSz = dz * sz;
    for (let i = 0; i < width; i++) {
      const dx = (cosAz[i] as number) * cosEl;
      const dy = (sinAz[i] as number) * cosEl;
      const mu = clamp(dx * sx + dy * sy + dzSz, -1, 1);
      const pr = rayleighPhase(mu);
      const pm = miePhaseCornetteShanks(mu, mieG);
      data[out] = vecOth0 + vecRay0 * pr + vecMie0 * pm;
      data[out + 1] = vecOth1 + vecRay1 * pr + vecMie1 * pm;
      data[out + 2] = vecOth2 + vecRay2 * pr + vecMie2 * pm;
      data[out + 3] = transAvg;
      out += 4;
    }
  }
  return data;
}
