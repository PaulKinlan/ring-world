// Per-frame zero-allocation CPU sky/lighting/atmosphere uniform packing and dirty deduplication.
import { absS, type FrameContext, floorMod } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { skyVerticalTau } from './atmosphere.ts';
import {
  type CylinderSourcesMode,
  createCylinderSkyLight,
  cylinderSkyLightAt,
  cylinderSourcesModeFor,
  packCylinderSourceUniforms,
  reportCylinderSourcesOverCap,
} from './cylinder-sources.ts';
import { clampSkyBasinHeightM, writeSkyCameraUniforms } from './geometry.ts';
import { packSkyLightBlock } from './light-compat.ts';
import {
  CONDITION_SCORE,
  clamp,
  finiteNonNeg,
  finiteOr,
  SKY_CYL_SOURCES_OFFSET,
  SKY_UNIFORM_FLOATS,
  type SkyLightKindIndex,
  skyArtSegHealthCpu,
  smoothstep,
  TWO_PI,
} from './pass-shared.ts';

interface SkyUniformState {
  readonly uniformData: Float32Array<ArrayBuffer>;
  readonly fallbackLight: Float32Array<ArrayBuffer>;
  readonly lastUploadedUniforms: Float32Array<ArrayBuffer>;
  readonly localLight: ReturnType<typeof createLightSample>;
  readonly cylLight: ReturnType<typeof createCylinderSkyLight>;
  hasUploadedUniforms: boolean;
  lastUploadedCylMode: CylinderSourcesMode;
  lastUploadedBytes: number;
}

export function createSkyUniformState(): SkyUniformState {
  return {
    uniformData: new Float32Array(SKY_UNIFORM_FLOATS),
    fallbackLight: new Float32Array(16),
    lastUploadedUniforms: new Float32Array(SKY_UNIFORM_FLOATS),
    localLight: createLightSample(),
    cylLight: createCylinderSkyLight(),
    hasUploadedUniforms: false,
    lastUploadedCylMode: 0,
    lastUploadedBytes: 0,
  };
}

export function resetSkyUniformState(uniforms: SkyUniformState): void {
  uniforms.hasUploadedUniforms = false;
  uniforms.lastUploadedBytes = 0;
}

export function packAndUploadSkyUniforms(
  uniforms: SkyUniformState,
  device: GPUDevice,
  paramsBuffer: GPUBuffer,
  ctx: FrameContext,
  timeS: number,
  reducedMotion: boolean,
  cylinderSourcesEnabled: boolean,
  overviewWidth: number,
  overviewHeight: number,
  overviewMaxMip: number,
  passName: string,
): {
  readonly kindIdx: SkyLightKindIndex;
  readonly cylMode: CylinderSourcesMode;
  readonly camInside: boolean;
  readonly isCapped: boolean;
  readonly baseHasWall: boolean;
  readonly hasAtmos: boolean;
  readonly baseHasPlates: boolean;
  readonly rc: number;
  readonly cCyl: number;
  readonly u0Norm: number;
  readonly u0OverR: number;
  readonly halfWOverR: number;
  readonly wallOverR: number;
  readonly platePOverR: number;
  readonly starAlpha: number;
} {
  const ring = ctx.ring;
  // Precision rule 5: compute all dimensionless camera ratios in float64 on CPU (zero allocations).
  // Clamp below-datum basin cameras (valleys, ocean floors, wading) just above datum so the
  // analytic cylinder does not treat them as outside the ring's exterior hull (#793).
  const skyH = clampSkyBasinHeightM(ring, ctx.view.u, ctx.view.h);
  const verticalTau = skyVerticalTau(ring);
  const d = uniforms.uniformData;
  writeSkyCameraUniforms(
    ring,
    ctx.view.ts0,
    ctx.view.s,
    ctx.view.u,
    skyH,
    timeS,
    verticalTau,
    d,
    0,
  );
  d[16] = overviewWidth;
  d[17] = overviewHeight;
  d[18] = overviewMaxMip;
  d[19] = Object.hasOwn(CONDITION_SCORE, ring.condition) ? CONDITION_SCORE[ring.condition] : 1;

  const inertialAngleRad = finiteOr(d[15], 0);
  d[20] = Math.cos(inertialAngleRad);
  d[21] = Math.sin(inertialAngleRad);
  d[22] = 1 / Math.max(overviewWidth, 1);
  d[23] = 1 / Math.max(overviewHeight, 1);

  const fb = uniforms.fallbackLight;
  packSkyLightBlock(ring, timeS, fb);

  // Hoist camera-local illumination, star vectors, warmth, and glare constants onto CPU once per frame.
  const halfW = 0.5 * ring.widthM;
  const camUClamped = clamp(ctx.view.u, -halfW, halfW);
  const localLight = uniforms.localLight;
  lightAtInto(ring, absS(ctx.view), camUClamped, timeS, localLight);

  // Closed cylinders under ?flags=cylinder-light-sources: surface and sky light from the sources.
  const cylMode = cylinderSourcesModeFor(cylinderSourcesEnabled, ring, ctx.quality);
  const cylSources = cylMode !== 0 ? ring.lightSources : undefined;
  const cylLight =
    cylSources !== undefined
      ? cylinderSkyLightAt(
          cylSources,
          ring.radiusM,
          floorMod(absS(ctx.view) / ring.circumferenceM, 1),
          timeS,
          uniforms.cylLight,
        )
      : undefined;

  const lightKind = finiteOr(fb[0], 0);
  const rawAlpha = finiteNonNeg(fb[1], 0);
  const fallbackAlpha = finiteNonNeg(ring.star.angularRadiusRad, 0.00465);
  const starAlpha = Math.max(rawAlpha > 0 ? rawAlpha : fallbackAlpha, 1e-5);
  const rawCol = ring.star.colorRGB;
  const cR = finiteNonNeg(rawCol[0], 0);
  const cG = finiteNonNeg(rawCol[1], 0);
  const cB = finiteNonNeg(rawCol[2], 0);
  const colMag = Math.hypot(cR, cG, cB);
  const validStarCol = Number.isFinite(colMag) && colMag > 1e-3 && colMag < 1e12;
  const starR = validStarCol ? cR : 1.0;
  const starG = validStarCol ? cG : 0.92;
  const starB = validStarCol ? cB : 0.85;

  const camSNorm = finiteOr(d[0], 0);
  const rc = finiteOr(d[2], 1);
  const u0OverR = finiteOr(d[7], 0);
  const sunVis = clamp(finiteOr(localLight.sunVisible, 0), 0, 1);
  const skyLight = finiteNonNeg(localLight.skyLight, 0);
  const sunDirX = finiteOr(localLight.sunDirLocal[0], 0);
  const sunDirY = finiteOr(localLight.sunDirLocal[1], 0);
  const sunDirZ = finiteOr(localLight.sunDirLocal[2], 1);

  let starAxisX = 0;
  let starAxisY = 0;
  let starAxisZ = 1;
  let starDist = 1;
  let effAlpha = starAlpha;
  let coneEdge = 0.08;
  let warmth = 0;
  let auxY = 0;
  let auxZ = 0;
  let auxW = 0;

  if (lightKind < 0.5) {
    const sy = -u0OverR;
    const sz = rc;
    starDist = Math.hypot(sy, sz);
    const invD = 1 / Math.max(starDist, 1e-5);
    starAxisY = sy * invD;
    starAxisZ = sz * invD;
    effAlpha = clamp(starAlpha / Math.max(starDist, 0.05), 1e-5, 0.45);
    coneEdge = Math.max(effAlpha * 130, 0.08);
    const eclipseAmt = 1 - sunVis;
    const penumbra = 4 * sunVis * eclipseAmt;
    auxY = eclipseAmt;
    auxZ = penumbra;
    warmth = penumbra * 0.75;
  } else if (lightKind < 1.5) {
    const invD = 1 / Math.max(Math.hypot(sunDirX, sunDirY, sunDirZ), 1e-5);
    starAxisX = sunDirX * invD;
    starAxisY = sunDirY * invD;
    starAxisZ = sunDirZ * invD;
    const sunUp = smoothstep(-0.04, 0.06, starAxisZ);
    const lowWarm = 1 - smoothstep(0, 0.3, starAxisZ);
    warmth = lowWarm * smoothstep(-0.18, 0.04, starAxisZ);
    coneEdge = Math.max(starAlpha * 18, 0.08);
    auxY = sunUp;
    auxZ = Math.max(sunVis, 0.18 * sunUp);
    auxW = lowWarm;
  } else {
    const artKind = finiteOr(fb[4], 0);
    const dayPhase = finiteOr(fb[5], 0);
    const q = finiteNonNeg(fb[7], 0);
    const globalFlicker = finiteOr(fb[8], 1);
    const segCountF = Math.max(finiteOr(fb[9], 1), 1);
    const deadMaskF = finiteNonNeg(fb[10], 0);
    const dimMaskF = finiteNonNeg(fb[11], 0);
    const dimGain = finiteOr(fb[12], 1);
    if (artKind < 0.5) {
      const cycle = smoothstep(-0.35, 0.45, -Math.cos(TWO_PI * dayPhase));
      const masterBright = clamp(cycle * globalFlicker, 0, 1);
      const duskFrac = 4 * cycle * (1 - cycle);
      warmth = duskFrac * 0.55 * smoothstep(0, 0.05, masterBright);
      auxZ = masterBright;
      auxW = duskFrac;
    } else {
      const rawFrac = dayPhase - camSNorm;
      const localFrac = rawFrac - Math.floor(rawFrac);
      const delta = (localFrac - 0.5) * TWO_PI;
      const tx = q * Math.sin(delta);
      const ty = -u0OverR;
      const tz = rc - q * Math.cos(delta);
      starDist = Math.hypot(tx, ty, tz);
      const invD = 1 / Math.max(starDist, 1e-5);
      starAxisX = tx * invD;
      starAxisY = ty * invD;
      starAxisZ = tz * invD;
      const beam = smoothstep(-0.15, 0.65, Math.cos(delta));
      const sunSNorm = dayPhase + 0.5;
      const rawRailHealth = skyArtSegHealthCpu(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
      const railHealth = 0.08 + 0.92 * rawRailHealth;
      const sunPower = clamp(beam * railHealth * globalFlicker, 0, 1);
      const lowAngle = 1 - smoothstep(0.15, 0.75, Math.max(starAxisZ, 0));
      warmth = clamp(
        (lowAngle * 0.5 + (1 - rawRailHealth) * 0.45) * smoothstep(0, 0.25, sunPower),
        0,
        0.85,
      );
      effAlpha = clamp((starAlpha * 1.6) / Math.max(starDist, 0.08), 0.0045, 0.11);
      coneEdge = Math.max(effAlpha * 18, 0.08);
      auxZ = sunPower;
      auxW = rawRailHealth;
    }
  }

  // The star's position, disc and glare stay on the ring's scheme; the light it casts on the
  // camera's surroundings comes from the cylinder sources when they are on.
  const surfaceSkyLight = cylLight ? cylLight.skyLight : skyLight;
  const surfaceWarmth = cylLight ? cylLight.warmth : warmth;
  d[24] = cylLight ? cylLight.sunDirLocal[0] : sunDirX;
  d[25] = cylLight ? cylLight.sunDirLocal[1] : sunDirY;
  d[26] = cylLight ? cylLight.sunDirLocal[2] : sunDirZ;
  d[27] = cylLight ? cylLight.sunVisible : sunVis;
  d[28] = surfaceSkyLight;
  d[29] = clamp(surfaceWarmth, 0, 1);
  d[30] = reducedMotion ? -1 : lightKind;
  d[31] = starAlpha;
  d[32] = finiteOr(starAxisX, 0);
  d[33] = finiteOr(starAxisY, 0);
  d[34] = finiteOr(starAxisZ, 1);
  d[35] = finiteOr(starDist, 1);
  d[36] = starR;
  d[37] = starG;
  d[38] = starB;
  d[39] = finiteOr(coneEdge, 0.08);
  d[40] = finiteOr(effAlpha, starAlpha);
  d[41] = finiteOr(auxY, 0);
  d[42] = finiteOr(auxZ, 0);
  d[43] = finiteOr(auxW, 0);

  for (let i = 0; i < 16; i++) d[44 + i] = finiteOr(fb[i], 0);

  // Precomputed per-frame atmosphere & glare constants matching SKY_ATMOS_WGSL (zero per-pixel work).
  const tintR = finiteNonNeg(ring.atmosphere.tintRGB[0], 0);
  const tintG = finiteNonNeg(ring.atmosphere.tintRGB[1], 0);
  const tintB = finiteNonNeg(ring.atmosphere.tintRGB[2], 0);
  const zenR = tintR * 0.78;
  const zenG = tintG * 0.86;
  const zenB = tintB * 0.94;
  const horR = 0.72 * 0.75 + tintR * 0.25;
  const horG = 0.82 * 0.75 + tintG * 0.25;
  const horB = 0.96 * 0.75 + tintB * 0.25;
  const airOverR = finiteNonNeg(d[9], 0);
  const effVerticalTau = finiteNonNeg(d[11], 0);
  const tauPerR = airOverR > 0 && effVerticalTau > 0 ? effVerticalTau / airOverR : 0;
  const clampedWarmth = clamp(surfaceWarmth, 0, 1);
  const skyLightScale = surfaceSkyLight * 1.45;
  const cosConeEdge = Math.cos(Math.min(Math.PI, coneEdge + 0.06));
  const coreAlpha = lightKind < 0.5 ? effAlpha : lightKind < 1.5 ? starAlpha : effAlpha;
  const coreCoeff = lightKind < 0.5 ? 24 : lightKind < 1.5 ? 28 : 24;
  const invStarCoreDenom = 1 / Math.max(coreAlpha * coreAlpha * coreCoeff, 1e-12);

  d[60] = zenR;
  d[61] = zenG;
  d[62] = zenB;
  d[63] = finiteNonNeg(tauPerR, 0);
  d[64] = horR - zenR;
  d[65] = horG - zenG;
  d[66] = horB - zenB;
  d[67] = clampedWarmth * 0.82;
  d[68] = starR * skyLightScale;
  d[69] = starG * skyLightScale;
  d[70] = starB * skyLightScale;
  d[71] = cosConeEdge;
  d[72] = tintR * 0.008;
  d[73] = tintG * 0.011;
  d[74] = tintB * 0.016;
  d[75] = finiteNonNeg(invStarCoreDenom, 1);
  if (cylSources !== undefined) {
    const dropped = packCylinderSourceUniforms(
      cylSources,
      ring.radiusM,
      timeS,
      d,
      SKY_CYL_SOURCES_OFFSET,
    );
    reportCylinderSourcesOverCap(ring, dropped, passName);
  }

  // Scheme-lit pipelines never read the cylinder rows, so they upload exactly the 304 bytes they
  // always did; a change of mode re-uploads.
  const uploadFloats = cylMode !== 0 ? SKY_UNIFORM_FLOATS : SKY_CYL_SOURCES_OFFSET;
  const prevU = uniforms.lastUploadedUniforms;
  let uniformsDirty = !uniforms.hasUploadedUniforms || cylMode !== uniforms.lastUploadedCylMode;
  if (!uniformsDirty) {
    for (let i = 0; i < uploadFloats; i++) {
      if (d[i] !== prevU[i]) {
        uniformsDirty = true;
        break;
      }
    }
  }
  if (uniformsDirty) {
    prevU.set(d);
    uniforms.hasUploadedUniforms = true;
    uniforms.lastUploadedCylMode = cylMode;
    device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, uploadFloats * 4);
    uniforms.lastUploadedBytes = uploadFloats * 4;
  } else {
    uniforms.lastUploadedBytes = 0;
  }

  const kindIdx: SkyLightKindIndex = lightKind < 0.5 ? 0 : lightKind < 1.5 ? 1 : 2;
  const eh = finiteOr(d[1], 0);
  const cCyl = finiteOr(d[3], 0);
  const halfWOverR = finiteNonNeg(d[4], 0);
  const u0Norm = finiteOr(d[6], 0);
  const wallOverR = finiteOr(d[8], 0);
  const isCapped = wallOverR < -0.5;
  const baseHasWall = wallOverR > 0 || isCapped;
  const hasAtmos = finiteNonNeg(d[63], 0) > 0;
  const platePOverR = finiteNonNeg(d[49], 0);
  const baseHasPlates = kindIdx === 0 && finiteNonNeg(d[48], 0) > 0 && platePOverR > 0;
  const camInside = cCyl > 0 && Math.abs(u0Norm) <= 1 && (!hasAtmos || (eh >= 0 && eh < airOverR));

  return {
    kindIdx,
    cylMode,
    camInside,
    isCapped,
    baseHasWall,
    hasAtmos,
    baseHasPlates,
    rc,
    cCyl,
    u0Norm,
    u0OverR,
    halfWOverR,
    wallOverR,
    platePOverR,
    starAlpha,
  };
}
