// Pure Float64 star-centered coordinate math, O'Neill Option A/B exterior classification,
// seamless surface-to-space launch crossfade, and whole-ring parameter packer (`?flags=system-space`, #1394, M6).
// Keeps 64-bit precision across 1 AU Great Rings (`radiusM ~ 1.5e11 m`) before normalising into
// star-unit (`r = 1.0`) float32 GPU uniforms. Zero per-frame heap allocations.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  MAX_SYSTEM_GATE_BEACONS,
  SYSTEM_SPACE_UNIFORM_FLOATS,
  type SystemSpaceHabitatMode,
  type SystemSpaceSnapshot,
  type SystemSpaceTransitionState,
} from './types.ts';

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.max(lo, Math.min(hi, x));
}

function smoothstepSS(lo: number, hi: number, x: number): number {
  if (!Number.isFinite(x) || hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

function normalize3(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-12 || !Number.isFinite(len)) return [fx, fy, fz];
  const inv = 1 / len;
  return [x * inv, y * inv, z * inv];
}

function breachStrengthForCondition(condition: RingSpec['condition']): number {
  const norm = typeof condition === 'string' ? condition.trim().toLowerCase() : '';
  switch (norm) {
    case 'pristine':
      return 0.0;
    case 'weathered':
      return 0.08;
    case 'failing':
      return 0.35;
    case 'wrecked':
      return 0.72;
    default:
      return 0.0;
  }
}

function safeSeedNorm(seed: RingSpec['seed'] | number | undefined): number {
  if (typeof seed === 'bigint') {
    return (Number(BigInt.asUintN(32, seed)) >>> 0) / 4294967296;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (seed >>> 0) / 4294967296;
  }
  return 0;
}

/**
 * Overflow-safe modular `absS` wrap in `[0, circumferenceM)` reducing `ts0` modulo tiles-per-ring
 * before multiplying by `TILE_BASE_M`, preserving sub-meter orbital phase precision at huge `ts0`.
 */
export function wrapSystemSpaceAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) {
    return Number.isFinite(s) ? s : 0;
  }
  const safeS = Number.isFinite(s) ? floorMod(s, circumferenceM) : 0;
  const tilesPerWrap = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(ts0) || !(tilesPerWrap > 0) || !Number.isFinite(tilesPerWrap)) {
    return safeS;
  }
  const wrappedTiles = floorMod(ts0, tilesPerWrap);
  return floorMod(wrappedTiles * TILE_BASE_M + safeS, circumferenceM);
}

function safeThetaRad(pos: Readonly<RingPos>, radiusM: number, circumferenceM: number): number {
  const invR = 1 / radiusM;
  const circM =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 2 * Math.PI * radiusM;
  const wrappedS = wrapSystemSpaceAbsS(pos?.ts0 ?? 0, pos?.s ?? 0, circM);
  const t = wrappedS * invR;
  return Number.isFinite(t) ? t : 0;
}

/**
 * Resolves O'Neill Option B alternating `(land + window)` strip pair count, normalizing even `6`,
 * odd `3`, and defaulted `oneill-banded-v1` (omitted or non-finite `bands` -> `3` pairs) while
 * preserving explicit Option A (`bands <= 1`) and open rings at `0`.
 */
export function systemSpaceBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const bandsMissingOrNonFinite =
    rawBands === undefined ||
    rawBands === null ||
    (typeof rawBands === 'number' && !Number.isFinite(rawBands));
  const genRaw = 'generator' in ring ? ring.generator : undefined;
  const isBandedGen =
    typeof genRaw === 'string' && genRaw.trim().toLowerCase() === 'oneill-banded-v1';
  return bandsMissingOrNonFinite && isBandedGen ? 3 : 0;
}

/**
 * Classifies `ring` into its M6 exterior orbital geometry class:
 * - `'open-ring'`: classic open Ringworld band (`ends !== 'caps'`).
 * - `'oneill-option-a'`: closed solid-hull O'Neill cylinder (`ends === 'caps'`, `bands <= 1`).
 * - `'oneill-option-b'`: closed banded O'Neill cylinder with alternating Land/Window strips and
 *   deployed 45° exterior solar mirror wings (`ends === 'caps'`, `systemSpaceBandPairCount(ring) >= 1`).
 */
export function resolveSystemSpaceHabitatMode(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): SystemSpaceHabitatMode {
  if (!isCappedCylinder(ring)) return 'open-ring';
  return systemSpaceBandPairCount(ring) >= 1 ? 'oneill-option-b' : 'oneill-option-a';
}

/**
 * Computes a smooth, hysteresis-free C1 Hermite surface-to-space crossfade envelope from local altitude:
 * - Open Ringworlds: begins fading in at `0.75 * rimWallHeightM`, reaches opaque orbital reveal (`1.0`)
 *   at `1.45 * rimWallHeightM` (clamped with sensible floors for micro rings).
 * - Closed O'Neill cylinders: begins fading in above `0.85 * radiusM` (axial hub / airlock departure)
 *   and reaches opaque exterior reveal (`1.0`) at `1.25 * radiusM`.
 */
export function computeSystemSpaceTransition(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'rimWallHeightM'> | null | undefined,
  altitudeM: number,
): SystemSpaceTransitionState {
  const mode = resolveSystemSpaceHabitatMode(ring);
  if (!ring || !Number.isFinite(altitudeM) || altitudeM <= 0) {
    return { active: false, blendAlpha: 0, altitudeFrac: 0, mode };
  }
  const radiusM = Number.isFinite(ring.radiusM) ? Math.max(1_000, ring.radiusM) : 1_000;
  let startM: number;
  let fullM: number;
  if (mode === 'open-ring') {
    const rimM = Number.isFinite(ring.rimWallHeightM) ? Math.max(500, ring.rimWallHeightM) : 2_000;
    startM = rimM * 0.75;
    fullM = rimM * 1.45;
  } else {
    startM = radiusM * 0.85;
    fullM = radiusM * 1.25;
  }
  const blendAlpha = smoothstepSS(startM, fullM, altitudeM);
  const altitudeFrac = clamp(altitudeM / fullM, 0, 1);
  return {
    active: blendAlpha > 0.002,
    blendAlpha,
    altitudeFrac,
    mode,
  };
}

/**
 * Writes normalized star-centered camera basis and whole-ring / O'Neill exterior geometry parameters
 * directly into `out` (`Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS)`) using 64-bit floating-point
 * arithmetic. Zero per-frame heap allocations.
 */
export function buildSystemSpaceUniformsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  width: number,
  height: number,
  snapshot: SystemSpaceSnapshot | null,
  reducedMotion: boolean,
  out: Float32Array,
): boolean {
  if (!snapshot?.active || !ring) return false;
  const radiusM = Number.isFinite(ring.radiusM) ? Math.max(1_000, ring.radiusM) : 1_000;
  const invR = 1 / radiusM;
  const blendAlpha = clamp(snapshot.blendAlpha ?? 1, 0, 1);
  if (blendAlpha <= 0.002) return false;

  const habitatMode = resolveSystemSpaceHabitatMode(ring);
  const isOneill = habitatMode !== 'open-ring';
  const bandPairs = habitatMode === 'oneill-option-b' ? systemSpaceBandPairCount(ring) : 0;

  const pos: RingPos = snapshot.ringPos ?? view;
  const theta = safeThetaRad(pos, radiusM, ring.circumferenceM);
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  // Float64 camera position normalized into star-centered ring radius units (R_ring = 1.0).
  let cx: number;
  let cy: number;
  let cz: number;
  if (snapshot.camStarPosM) {
    const rawX = (snapshot.camStarPosM[0] ?? 0) * invR;
    const rawY = (snapshot.camStarPosM[1] ?? 0) * invR;
    const rawZ = (snapshot.camStarPosM[2] ?? 0) * invR;
    cx = Number.isFinite(rawX) ? rawX : 1;
    cy = Number.isFinite(rawY) ? rawY : 0;
    cz = Number.isFinite(rawZ) ? rawZ : 0;
  } else {
    const safeH = Number.isFinite(pos?.h) ? pos.h : 0;
    const safeU = Number.isFinite(pos?.u) ? pos.u : 0;
    const rhoR = Number.isFinite(1 - safeH * invR) ? 1 - safeH * invR : 1;
    cx = rhoR * cosT;
    cy = rhoR * sinT;
    cz = Number.isFinite(safeU * invR) ? safeU * invR : 0;
  }

  // Camera orientation: tangent spinward=+s, cross=+u, inward-up=-radial.
  let fx: number;
  let fy: number;
  let fz: number;
  let rx: number;
  let ry: number;
  let rz: number;
  let ux: number;
  let uy: number;
  let uz: number;

  if (snapshot.camForward && snapshot.camRight && snapshot.camUp) {
    [fx, fy, fz] = normalize3(
      snapshot.camForward[0] ?? 0,
      snapshot.camForward[1] ?? 1,
      snapshot.camForward[2] ?? 0,
      0,
      1,
      0,
    );
    [rx, ry, rz] = normalize3(
      snapshot.camRight[0] ?? 1,
      snapshot.camRight[1] ?? 0,
      snapshot.camRight[2] ?? 0,
      1,
      0,
      0,
    );
    [ux, uy, uz] = normalize3(
      snapshot.camUp[0] ?? 0,
      snapshot.camUp[1] ?? 0,
      snapshot.camUp[2] ?? 1,
      0,
      0,
      1,
    );
  } else {
    // Tangent frame matches `packages/render/src/frame/camera.ts`:
    // +east (spinward) = (-sinT, cosT, 0); +north (+u) = (0, 0, 1); +up (toward star) = (-cosT, -sinT, 0).
    const ex = -sinT;
    const ey = cosT;
    const ez = 0;
    const nx = 0;
    const ny = 0;
    const nz = 1;
    const upx = -cosT;
    const upy = -sinT;
    const upz = 0;

    const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
    const pitch = Number.isFinite(view.pitch) ? view.pitch : 0;
    const cyaw = Math.cos(yaw);
    const syaw = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const hfx = ex * cyaw + nx * syaw;
    const hfy = ey * cyaw + ny * syaw;
    const hfz = ez * cyaw + nz * syaw;

    fx = hfx * cp + upx * sp;
    fy = hfy * cp + upy * sp;
    fz = hfz * cp + upz * sp;
    [fx, fy, fz] = normalize3(fx, fy, fz, -sinT, cosT, 0);

    rx = -ex * syaw + nx * cyaw;
    ry = -ey * syaw + ny * cyaw;
    rz = -ez * syaw + nz * cyaw;
    [rx, ry, rz] = normalize3(rx, ry, rz, 0, 0, 1);

    ux = ry * fz - rz * fy;
    uy = rz * fx - rx * fz;
    uz = rx * fy - ry * fx;
    [ux, uy, uz] = normalize3(ux, uy, uz, -cosT, -sinT, 0);
  }

  const rawAspect =
    Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? width / height
      : 16 / 9;
  const aspect = Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : 16 / 9;
  const tanHalfFov = Math.tan(clamp(snapshot.fovRad ?? view.fovRad, 0.25, 2.4) * 0.5);

  // Preserve true elongated cigar-cylinder aspect ratio for closed O'Neill cylinders (`halfWidthR ~ 5.0` on Island Three).
  const halfWidthR = isOneill
    ? clamp((ring.widthM ?? 0) * 0.5 * invR, 0.25, 8.0)
    : clamp((ring.widthM ?? 0) * 0.5 * invR, 0.0005, 0.45);
  const rimHeightR = clamp((ring.rimWallHeightM ?? 0) * invR, 0.00005, 0.05);
  const starR = clamp(
    Math.sin(clamp(ring.star?.angularRadiusRad ?? 0.01, 0.001, 0.35)),
    0.003,
    0.25,
  );

  const plates = !isOneill && ring.light?.kind === 'squares' ? ring.light.plates : null;
  const shadowOrbitR = plates ? clamp(plates.plateRadiusM * invR, 0.08, 0.85) : 0.35;
  const shadowCount = plates && Number.isFinite(plates.count) ? Math.max(1, plates.count) : 0;
  const shadowDuty =
    plates && shadowCount > 0
      ? clamp((plates.angularLength * shadowCount) / (Math.PI * 2), 0.05, 0.9)
      : 0.5;
  const rawTimeS = Number.isFinite(view.timeS) ? view.timeS : 0;
  const timeS = reducedMotion ? 0 : rawTimeS;
  const rawShadowPhase =
    snapshot.shadowPhaseRad ??
    (plates
      ? (Number.isFinite(plates.phase) ? plates.phase : 0) +
        (timeS / (Number.isFinite(plates.periodS) ? Math.max(60, plates.periodS) : 86_400)) *
          (Math.PI * 2)
      : 0);
  const shadowPhase = Number.isFinite(rawShadowPhase) ? rawShadowPhase : 0;

  const seed32 = safeSeedNorm(ring.seed);
  const breachAmt = breachStrengthForCondition(ring.condition);
  const gates = Array.isArray(snapshot.gateAnglesRad) ? snapshot.gateAnglesRad : [0.35, 2.45, 4.55];
  const effectiveHalfW = Math.max(halfWidthR, 0.0045);
  const progress = clamp(snapshot.launchArcProgress ?? 0.65, 0, 1);

  const habitatModeCode =
    habitatMode === 'oneill-option-b' ? 2 : habitatMode === 'oneill-option-a' ? 1 : 0;
  const mirrorDeploy =
    habitatMode === 'oneill-option-b' ? clamp(snapshot.mirrorDeploy ?? 1, 0, 1) : 0;
  const coronalStreamers = clamp(snapshot.coronalStreamers ?? 1, 0, 1);

  out.fill(0, 0, SYSTEM_SPACE_UNIFORM_FLOATS);
  // 0: camPosR.xyz, blendAlpha
  out[0] = cx;
  out[1] = cy;
  out[2] = cz;
  out[3] = blendAlpha;

  // 1: camRight.xyz, tanHalfFov
  out[4] = rx;
  out[5] = ry;
  out[6] = rz;
  out[7] = tanHalfFov;

  // 2: camUp.xyz, aspect
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = aspect;

  // 3: camForward.xyz, timeS
  out[12] = fx;
  out[13] = fy;
  out[14] = fz;
  out[15] = reducedMotion ? 0 : timeS;

  // 4: starColorRGB, starR
  out[16] = clamp(ring.star?.colorRGB?.[0] ?? 1, 0.1, 4.0);
  out[17] = clamp(ring.star?.colorRGB?.[1] ?? 1, 0.1, 4.0);
  out[18] = clamp(ring.star?.colorRGB?.[2] ?? 1, 0.1, 4.0);
  out[19] = starR;

  // 5: halfWidthR, rimHeightR, breachAmt, oceanFraction
  out[20] = halfWidthR;
  out[21] = rimHeightR;
  out[22] = breachAmt;
  out[23] = clamp(ring.oceanFraction, 0, 1);

  // 6: shadowOrbitR, shadowCount, shadowDuty, shadowPhase
  out[24] = shadowOrbitR;
  out[25] = shadowCount;
  out[26] = shadowDuty;
  out[27] = shadowPhase;

  // 7: ringSeedNorm, launchArcProgress, luminositySun, motionScale
  out[28] = seed32;
  out[29] = progress;
  out[30] = clamp(ring.star?.luminositySun ?? 1, 0.05, 8.0);
  out[31] = reducedMotion ? 0 : 1;

  // 8..11: Precomputed Builders' Gate beacon world positions (x, y, z, enabled).
  for (let i = 0; i < MAX_SYSTEM_GATE_BEACONS; i++) {
    const a = gates[i];
    const base = 32 + i * 4;
    if (a !== undefined && Number.isFinite(a) && a > -8) {
      out[base + 0] = Math.cos(a) * 1.02;
      out[base + 1] = Math.sin(a) * 1.02;
      out[base + 2] = effectiveHalfW * 1.12;
      out[base + 3] = 1;
    } else {
      out[base + 3] = 0;
    }
  }

  // 12..15: Precomputed launch trajectory arc control points (x, y, z, enabled).
  const camTheta = Number.isFinite(cx) && Number.isFinite(cy) ? Math.atan2(cy, cx) : 0;
  for (let k = 0; k < 4; k++) {
    const fk = (k / 3) * progress;
    const ang = camTheta + fk * 0.55;
    const rArc = 1 + fk * fk * 0.34;
    const zArc = effectiveHalfW * (1 + fk * 1.4);
    const base = 48 + k * 4;
    out[base + 0] = Math.cos(ang) * rArc;
    out[base + 1] = Math.sin(ang) * rArc;
    out[base + 2] = zArc;
    out[base + 3] = progress > 0.01 ? 0.35 + 0.65 * (k / 3) : 0;
  }

  // 16: habitatExt: habitatModeCode (0=open-ring, 1=option-a, 2=option-b), bandPairs, mirrorDeploy, coronalStreamers
  if (out.length >= SYSTEM_SPACE_UNIFORM_FLOATS) {
    out[64] = habitatModeCode;
    out[65] = bandPairs;
    out[66] = mirrorDeploy;
    out[67] = coronalStreamers;
  }

  return true;
}
