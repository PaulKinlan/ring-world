// Layer sanitization, sun direction, fallback previous view-proj, shadow prep, and pass uniform packing for `CloudsPass`.
import {
  absS,
  type FrameContext,
  QUALITY_LEVEL_OF,
  type Quality,
  type QualityPreset,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { viewProjection } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { skyVerticalTau } from '../sky/atmosphere.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import {
  CLOUD_SHADOW_MIN_SUN_Z,
  type CloudLayer,
  cloudHorizonRange,
  cloudShadowMatrix,
  fitCloudLayerToRadius,
  STAND_IN_LAYER,
  shellConstantM,
} from './model.ts';
import type { CloudNoise } from './noise.ts';
import {
  type CloudRuntimeState,
  PASS_UNIFORM_BYTES,
  PASS_UNIFORM_FLOATS,
  TELEPORT_RESET_M,
  TIME_JUMP_RESET_S,
} from './pass-shared.ts';
import { type CloudShadowMap, CloudShadowResources } from './shadowmap.ts';
import { DETAIL_PERIOD_M, SHAPE_PERIOD_M, weatherSeedFromRing, wrapPeriod } from './wgsl-common.ts';

function sanitizedCloudLayer(state: CloudRuntimeState, ring: RingSpec): CloudLayer {
  const out = state.layerScratch;
  const rawBaseM = Number.isFinite(state.layer.baseM) ? state.layer.baseM : STAND_IN_LAYER.baseM;
  const rawTopM = Number.isFinite(state.layer.topM) ? state.layer.topM : STAND_IN_LAYER.topM;
  fitCloudLayerToRadius(rawBaseM, rawTopM, ring.radiusM, out);
  out.coverage = Number.isFinite(state.layer.coverage)
    ? Math.min(Math.max(state.layer.coverage, 0), 1)
    : 0;
  out.density = Number.isFinite(state.layer.density) ? Math.max(0, state.layer.density) : 0;
  return out;
}

function isCloudActive(state: CloudRuntimeState, ring: RingSpec): boolean {
  const layer = sanitizedCloudLayer(state, ring);
  return (
    state.enabled &&
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isFinite(ring.atmosphere.density) &&
    ring.atmosphere.density > 0 &&
    layer.coverage > 0 &&
    layer.density > 0 &&
    layer.topM > layer.baseM
  );
}

function resolveCloudSunDir(
  state: CloudRuntimeState,
  ring: RingSpec,
  camAbsSM: number,
  camUM: number,
  timeS: number,
): [number, number, number] {
  const sunDir = state.sunDirScratch;
  if (state.sunDirOverride) {
    const ox = state.sunDirOverride[0];
    const oy = state.sunDirOverride[1];
    const oz = state.sunDirOverride[2];
    const len =
      Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(oz)
        ? Math.hypot(ox, oy, oz)
        : 0;
    if (len > 1e-9) {
      const inv = 1 / len;
      sunDir[0] = ox * inv;
      sunDir[1] = oy * inv;
      sunDir[2] = oz * inv;
    } else {
      sunDir[0] = 0;
      sunDir[1] = 0;
      sunDir[2] = 1;
    }
  } else {
    frameLightAtInto(
      ring,
      camAbsSM,
      camUM,
      Number.isFinite(timeS) ? timeS : 0,
      state.lightSample,
      state.cylinderSources,
    );
    sunDir[0] = state.lightSample.sunDirLocal[0];
    sunDir[1] = state.lightSample.sunDirLocal[1];
    sunDir[2] = state.lightSample.sunDirLocal[2];
  }
  return sunDir;
}

export function resolveCloudCpuSunActive(state: CloudRuntimeState): boolean {
  if (state.sunDirOverride !== null) {
    return Number.isFinite(state.sunDirScratch[2]) && state.sunDirScratch[2] > -0.055;
  }
  if (state.hasPreparedFrameInputs) {
    return (
      Number.isFinite(state.sunDirScratch[2]) &&
      state.sunDirScratch[2] > -0.055 &&
      state.lightSample.sunVisible > 1e-4
    );
  }
  return true;
}

export function buildCloudFallbackPrevVp(
  state: CloudRuntimeState,
  ctx: FrameContext,
  ring: RingSpec,
): { useFallback: boolean; jumped: boolean } {
  const out = state.fallbackVpOut;
  const v = ctx.view;
  const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
  const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
  const aspect = safeW / safeH;
  const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
  const viewFinite =
    Number.isFinite(v.ts0) &&
    Number.isFinite(v.s) &&
    Number.isFinite(v.u) &&
    Number.isFinite(v.h) &&
    Number.isFinite(v.yaw) &&
    Number.isFinite(v.pitch) &&
    Number.isFinite(v.fovRad);
  if (!viewFinite) {
    state.hasPrevCam = false;
    out.useFallback = false;
    out.jumped = true;
    return out;
  }
  if (!state.hasPrevCam) {
    state.prevTs0 = v.ts0;
    state.prevS = v.s;
    state.prevU = v.u;
    state.prevH = v.h;
    state.prevYaw = v.yaw;
    state.prevPitch = v.pitch;
    state.prevFov = v.fovRad;
    state.prevAspect = aspect;
    state.prevTimeS = timeS;
    state.hasPrevCam = true;
    out.useFallback = false;
    out.jumped = true;
    return out;
  }

  let dS = (v.ts0 - state.prevTs0) * 64 + (v.s - state.prevS);
  const halfC = Number.isFinite(ring.circumferenceM) ? ring.circumferenceM * 0.5 : 0;
  if (halfC > 0) {
    if (dS > halfC) dS -= ring.circumferenceM;
    else if (dS < -halfC) dS += ring.circumferenceM;
  }
  const dU = v.u - state.prevU;
  const dH = v.h - state.prevH;
  const dT = Math.abs(timeS - state.prevTimeS);
  const movedSq = dS * dS + dU * dU + dH * dH;
  const jumped =
    !Number.isFinite(movedSq) ||
    movedSq > TELEPORT_RESET_M * TELEPORT_RESET_M ||
    dT > TIME_JUMP_RESET_S;
  const camChanged =
    movedSq > 0 ||
    v.yaw !== state.prevYaw ||
    v.pitch !== state.prevPitch ||
    v.fovRad !== state.prevFov ||
    aspect !== state.prevAspect;

  const useFallback = !ctx.targets && camChanged && !jumped && state.prevFov > 0;
  if (useFallback) {
    const m = viewProjection(
      state.prevYaw,
      state.prevPitch,
      state.prevFov,
      state.prevAspect,
      state.prevVpF64,
    );
    m[12] = (m[12] ?? 0) + (m[0] ?? 0) * dS + (m[4] ?? 0) * dU + (m[8] ?? 0) * dH;
    m[13] = (m[13] ?? 0) + (m[1] ?? 0) * dS + (m[5] ?? 0) * dU + (m[9] ?? 0) * dH;
    m[14] = (m[14] ?? 0) + (m[2] ?? 0) * dS + (m[6] ?? 0) * dU + (m[10] ?? 0) * dH;
    m[15] = (m[15] ?? 0) + (m[3] ?? 0) * dS + (m[7] ?? 0) * dU + (m[11] ?? 0) * dH;
    for (let i = 0; i < 16; i++) state.uniformData[i] = m[i] ?? 0;
  }

  state.prevTs0 = v.ts0;
  state.prevS = v.s;
  state.prevU = v.u;
  state.prevH = v.h;
  state.prevYaw = v.yaw;
  state.prevPitch = v.pitch;
  state.prevFov = v.fovRad;
  state.prevAspect = aspect;
  state.prevTimeS = timeS;
  out.useFallback = useFallback;
  out.jumped = jumped;
  return out;
}

/** Populates `inputs.cloudShadow` before `FrameUniforms` upload so surface passes see current-frame shadows. */
export function prepareCloudFrameUniforms(
  state: CloudRuntimeState,
  ring: RingSpec,
  view: Readonly<ViewState>,
  timeS: number,
  quality: Quality,
  inputs: UniformInputs,
): void {
  const shadow = state.shadow;
  if (!shadow || !state.device || !isCloudActive(state, ring)) {
    inputs.cloudShadow = undefined;
    return;
  }
  const rawAbsS = absS(view);
  const camAbsSM = Number.isFinite(rawAbsS) ? rawAbsS : 0;
  const camUM = Number.isFinite(view.u) ? view.u : 0;
  const camHM = Number.isFinite(view.h) ? view.h : 0;
  const sunDir = resolveCloudSunDir(state, ring, camAbsSM, camUM, timeS);
  state.hasPreparedFrameInputs = true;
  if (!Number.isFinite(sunDir[2]) || sunDir[2] < CLOUD_SHADOW_MIN_SUN_Z) {
    inputs.cloudShadow = undefined;
    return;
  }
  const level = QUALITY_LEVEL_OF[quality];
  const size = shadow.targetSize(level);
  const texelM = shadow.extentM / size;
  const centreX = Math.round(camAbsSM / texelM) * texelM - camAbsSM;
  const centreY = Math.round(camUM / texelM) * texelM - camUM;
  cloudShadowMatrix(sunDir, -camHM, centreX, centreY, shadow.extentM, state.cloudShadowMatrix);
  inputs.cloudShadow = state.cloudShadowMatrix;
}

/** Runs weather update and top-down cloud transmittance shadow encoding ahead of opaque passes. */
export function runCloudPrepareShadowStep(
  state: CloudRuntimeState,
  ctx: FrameContext,
  device: GPUDevice,
  noise: CloudNoise,
  shadow: CloudShadowMap,
  ring: RingSpec,
): boolean {
  const level = QUALITY_LEVEL_OF[ctx.quality];
  const layer = sanitizedCloudLayer(state, ring);
  const active =
    state.enabled &&
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isFinite(ring.atmosphere.density) &&
    ring.atmosphere.density > 0 &&
    layer.coverage > 0 &&
    layer.density > 0 &&
    layer.topM > layer.baseM;
  state.preparedActive = active;
  if (!active) {
    state.shadows?.setCloudShadow(null);
    if (!state.lastShadowCleared) {
      if (shadow.view) CloudShadowResources.for(device).reset(shadow.view);
      const si = state.shadowInputScratch;
      si.noise = noise;
      si.layer = layer;
      si.level = level;
      si.sunDir = state.sunDirScratch;
      si.enabled = false;
      si.camAbsSM = 0;
      si.camUM = 0;
      si.camHM = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
      si.shapeOffsetU = 0;
      si.shapeOffsetV = 0;
      si.typeModStrength = Number.isFinite(state.typeModStrength) ? state.typeModStrength : 1;
      shadow.encode(ctx.encoder, si);
      state.lastShadowCleared = true;
    }
    return false;
  }

  state.lastShadowCleared = false;
  const rawAbsS = absS(ctx.view);
  const camAbsSM = Number.isFinite(rawAbsS) ? rawAbsS : 0;
  const camUM = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
  const camHM = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
  const rawTimeS = state.windTimeOverrideS ?? ctx.timeS;
  const finiteWindTimeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
  let windTimeS = finiteWindTimeS;
  let sunTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
  if (state.reducedMotion) {
    if (state.frozenWindTimeS === null) state.frozenWindTimeS = finiteWindTimeS;
    if (state.frozenSunTimeS === null) state.frozenSunTimeS = sunTimeS;
    windTimeS = state.frozenWindTimeS;
    sunTimeS = state.frozenSunTimeS;
  }
  const windMpsS = Number.isFinite(state.windMps[0]) ? state.windMps[0] : 0;
  const windMpsU = Number.isFinite(state.windMps[1]) ? state.windMps[1] : 0;
  const windWeatherS = windTimeS * (windMpsS * 0.6);
  const windWeatherU = windTimeS * (windMpsU * 0.6);
  const windShapeS = windTimeS * windMpsS;
  const windShapeU = windTimeS * windMpsU;
  const typeModStrength = Number.isFinite(state.typeModStrength)
    ? Math.min(Math.max(state.typeModStrength, 0), 1)
    : 1;
  const seed = weatherSeedFromRing(ring.seed);

  const horizon = cloudHorizonRange(camHM, ring.radiusM, noise.weatherExtentM);
  const wi = state.weatherInputScratch;
  wi.camAbsSM = camAbsSM;
  wi.camUM = camUM;
  wi.windOffsetSM = windWeatherS;
  wi.windOffsetUM = windWeatherU;
  wi.coverage = layer.coverage;
  wi.seed = seed;
  wi.weatherExtentM = horizon.weatherExtentM;
  noise.updateWeather(ctx.encoder, wi);

  const shapeOffsetU =
    wrapPeriod(wrapPeriod(camAbsSM, SHAPE_PERIOD_M) + windShapeS, SHAPE_PERIOD_M) / SHAPE_PERIOD_M;
  const shapeOffsetV =
    wrapPeriod(wrapPeriod(camUM, SHAPE_PERIOD_M) + windShapeU, SHAPE_PERIOD_M) / SHAPE_PERIOD_M;
  const detailOffsetU =
    wrapPeriod(wrapPeriod(camAbsSM, DETAIL_PERIOD_M) + windShapeS * 1.5, DETAIL_PERIOD_M) /
    DETAIL_PERIOD_M;
  const detailOffsetV =
    wrapPeriod(wrapPeriod(camUM, DETAIL_PERIOD_M) + windShapeU * 1.5, DETAIL_PERIOD_M) /
    DETAIL_PERIOD_M;

  const sunDir = resolveCloudSunDir(state, ring, camAbsSM, camUM, sunTimeS);
  const si = state.shadowInputScratch;
  si.noise = noise;
  si.layer = layer;
  si.level = level;
  si.sunDir = sunDir;
  si.enabled = true;
  si.camAbsSM = camAbsSM;
  si.camUM = camUM;
  si.camHM = camHM;
  si.shapeOffsetU = shapeOffsetU;
  si.shapeOffsetV = shapeOffsetV;
  si.typeModStrength = typeModStrength;
  shadow.encode(ctx.encoder, si);

  const shadowActive = sunDir[2] >= CLOUD_SHADOW_MIN_SUN_Z;
  state.shadows?.setCloudShadow(shadowActive ? (shadow.view ?? null) : null);

  state.preparedShapeOffsetU = shapeOffsetU;
  state.preparedShapeOffsetV = shapeOffsetV;
  state.preparedDetailOffsetU = detailOffsetU;
  state.preparedDetailOffsetV = detailOffsetV;
  return true;
}

/** Packs per-frame `CloudPassUniforms`, computes horizon scissor/sparse mode, and uploads when dirty. */
export function packAndUploadCloudUniforms(
  state: CloudRuntimeState,
  ctx: FrameContext,
  hifiCtx: HifiFrameContext,
  device: GPUDevice,
  noise: CloudNoise,
  uBuf: GPUBuffer,
  ring: RingSpec,
  tier: QualityPreset extends never ? never : { cloudHistoryFrames: number },
  usingHifi: boolean,
  reset: boolean,
  useFallback: boolean,
): { scissorH: number; useSparse: number; horizonDissolve: number } {
  const layer = state.layerScratch;
  const baseM = layer.baseM;
  const topM = layer.topM;
  const camHM = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
  const typeModStrength = Number.isFinite(state.typeModStrength)
    ? Math.min(Math.max(state.typeModStrength, 0), 1)
    : 1;
  const R = ring.radiusM;
  const rc = 1 - camHM / R;
  const cBaseOverR = shellConstantM(baseM, camHM, R) / R;
  const cTopOverR = shellConstantM(topM, camHM, R) / R;
  const airThicknessM = ringAirThicknessM(ring);
  const verticalTau = skyVerticalTau(ring);

  const u = state.uniformData;
  u[16] = baseM;
  u[17] = topM;
  u[18] = layer.coverage;
  u[19] = layer.density;
  u[20] = camHM;
  u[21] = R;
  u[22] = rc;
  u[23] = cBaseOverR;
  u[24] = cTopOverR;
  u[25] = verticalTau;
  u[26] = airThicknessM > 0 ? 1 / airThicknessM : 0;
  u[27] = airThicknessM;
  const horizon = cloudHorizonRange(camHM, ring.radiusM, noise.weatherExtentM);
  const activeWeatherExtentM =
    Number.isFinite(noise.activeWeatherExtentM) && noise.activeWeatherExtentM > 0
      ? noise.activeWeatherExtentM
      : noise.weatherExtentM;
  u[28] = noise.centreRelS;
  u[29] = noise.centreRelU;
  u[30] = 1 / activeWeatherExtentM;
  u[31] = typeModStrength;
  u[32] = state.preparedShapeOffsetU;
  u[33] = state.preparedShapeOffsetV;
  u[34] = state.preparedDetailOffsetU;
  u[35] = state.preparedDetailOffsetV;
  u[36] = state.fullW;
  u[37] = state.fullH;
  u[38] = state.qW;
  u[39] = state.qH;
  u[40] = 1 / state.fullW;
  u[41] = 1 / state.fullH;
  u[42] = 1 / state.qW;
  u[43] = 1 / state.qH;
  const t0 = ring.atmosphere.tintRGB[0];
  const t1 = ring.atmosphere.tintRGB[1];
  const t2 = ring.atmosphere.tintRGB[2];
  u[44] = Number.isFinite(t0) ? Math.min(Math.max(t0, 0), 4) : 1;
  u[45] = Number.isFinite(t1) ? Math.min(Math.max(t1, 0), 4) : 1;
  u[46] = Number.isFinite(t2) ? Math.min(Math.max(t2, 0), 4) : 1;
  u[47] = 1 / (2 * Math.max(1, R - camHM));
  u[48] = state.reducedMotion ? 1 : state.reprojectEnabled ? tier.cloudHistoryFrames : 1;
  u[49] = reset ? 1 : 0;
  u[50] = useFallback ? 1 : 0;
  u[51] = state.reducedMotion ? 0 : state.frameSlot;
  u[52] = state.shadowOverlay ? 1 : 0;
  u[53] = state.detailEnabled ? 1 : 0;
  u[54] = state.reducedMotion ? 0 : state.jitterEnabled ? 1 : 0;
  u[55] = Math.max(0, baseM - camHM);

  let scissorH = state.fullH;
  if (!state.shadowOverlay && camHM < baseM) {
    const fov = ctx.view.fovRad;
    const pitch = ctx.view.pitch;
    if (Number.isFinite(fov) && fov > 0.01 && fov < Math.PI - 0.01 && Number.isFinite(pitch)) {
      const halfFov = fov * 0.5;
      if (pitch < Math.PI * 0.5 - halfFov) {
        const yHorizon = (0.5 + (0.5 * Math.tan(pitch)) / Math.tan(halfFov)) * state.fullH;
        scissorH = Math.min(state.fullH, Math.max(0, Math.ceil(yHorizon) + 8));
      }
    }
  }
  const bottomClipY = Math.max(-1, Math.min(1, 1 - (2 * scissorH) / Math.max(1, state.fullH)));
  const useSparse =
    !state.shadowOverlay &&
    state.fullW <= state.qW * 6 &&
    state.fullH <= state.qH * 6 &&
    state.fullW <= 65535 * 32 &&
    state.fullH <= 65535 * 32
      ? 1
      : 0;
  u[56] = usingHifi ? 1 : 0;
  u[57] = bottomClipY;
  u[58] = scissorH;
  u[59] = useSparse;
  u[60] = horizon.maxDistM;
  u[61] = horizon.fadeStartM;
  u[62] = horizon.fadeEndM;
  u[63] = horizon.horizonDissolve;
  if (!state.reducedMotion) state.frameSlot = (state.frameSlot + 1) & 63;

  const prevU = state.lastUploadedUniforms;
  let uniformsDirty = !state.hasUploadedUniforms;
  if (!uniformsDirty) {
    for (let i = 0; i < PASS_UNIFORM_FLOATS; i++) {
      if (u[i] !== prevU[i]) {
        uniformsDirty = true;
        break;
      }
    }
  }
  if (uniformsDirty) {
    prevU.set(u);
    state.hasUploadedUniforms = true;
    device.queue.writeBuffer(uBuf, 0, u.buffer, u.byteOffset, PASS_UNIFORM_BYTES);
    state.lastUploadedBytes = PASS_UNIFORM_BYTES;
  } else {
    state.lastUploadedBytes = 0;
  }
  void hifiCtx;
  return { scissorH, useSparse, horizonDissolve: horizon.horizonDissolve };
}
