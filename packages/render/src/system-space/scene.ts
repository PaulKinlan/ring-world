// Pure Float64 star-centered coordinate math and whole-ring parameter packer (`?flags=system-space`, #1394).
// Keeps 64-bit precision across 1 AU Great Rings (`radiusM ~ 1.5e11 m`) before normalising into
// star-unit (`r = 1.0`) float32 GPU uniforms. Zero per-frame heap allocations.
import { absS, type RingPos, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import {
  MAX_SYSTEM_GATE_BEACONS,
  SYSTEM_SPACE_UNIFORM_FLOATS,
  type SystemSpaceSnapshot,
} from './types.ts';

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.max(lo, Math.min(hi, x));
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
  switch (condition) {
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

function safeThetaRad(pos: Readonly<RingPos>, radiusM: number, circumferenceM: number): number {
  const invR = 1 / radiusM;
  const rawAbsS = absS(pos);
  if (Number.isFinite(rawAbsS)) {
    const t = rawAbsS * invR;
    if (Number.isFinite(t)) return t;
  }
  const circM =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 2 * Math.PI * radiusM;
  const tilesAround = circM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || tilesAround <= 0) return 0;
  const ts0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos?.s) ? pos.s : 0;
  const wrappedS = (ts0 % tilesAround) * TILE_BASE_M + (s % circM);
  const t = wrappedS * invR;
  return Number.isFinite(t) ? t : 0;
}

/**
 * Writes normalized star-centered camera basis and whole-ring geometry parameters directly into
 * `out40` (`Float32Array(40)`) using 64-bit floating-point arithmetic.
 */
export function buildSystemSpaceUniformsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  width: number,
  height: number,
  snapshot: SystemSpaceSnapshot | null,
  reducedMotion: boolean,
  out40: Float32Array,
): boolean {
  if (!snapshot?.active || !ring) return false;
  const radiusM = Number.isFinite(ring.radiusM) ? Math.max(1_000, ring.radiusM) : 1_000;
  const invR = 1 / radiusM;
  const blendAlpha = clamp(snapshot.blendAlpha ?? 1, 0, 1);
  if (blendAlpha <= 0.002) return false;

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

    // Horizon forward at yaw=0 looks along +east (spinward), yaw rotates toward +north (+u).
    const hfx = ex * cyaw + nx * syaw;
    const hfy = ey * cyaw + ny * syaw;
    const hfz = ez * cyaw + nz * syaw;

    fx = hfx * cp + upx * sp;
    fy = hfy * cp + upy * sp;
    fz = hfz * cp + upz * sp;
    [fx, fy, fz] = normalize3(fx, fy, fz, -sinT, cosT, 0);

    // Right = cross(forward, up) or horizon right (-sinYaw*east + cosYaw*north) oriented cleanly.
    //Wait: match screen right (+u when looking spinward? In arcward +east=s, +right=+u -> cross(east, up)=cross((-s,c,0),(-c,-s,0))=(0,0,s^2+c^2)=(0,0,1)=+north!).
    rx = -ex * syaw + nx * cyaw;
    ry = -ey * syaw + ny * cyaw;
    rz = -ez * syaw + nz * cyaw;
    [rx, ry, rz] = normalize3(rx, ry, rz, 0, 0, 1);

    // Orthogonalize camera up = cross(right, forward).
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

  const halfWidthR = clamp((ring.widthM ?? 0) * 0.5 * invR, 0.0005, 0.45);
  const rimHeightR = clamp((ring.rimWallHeightM ?? 0) * invR, 0.00005, 0.05);
  const starR = clamp(
    Math.sin(clamp(ring.star?.angularRadiusRad ?? 0.01, 0.001, 0.35)),
    0.003,
    0.25,
  );

  const plates = ring.light?.kind === 'squares' ? ring.light.plates : null;
  const shadowOrbitR = plates ? clamp(plates.plateRadiusM * invR, 0.08, 0.85) : 0.35;
  const shadowCount = plates && Number.isFinite(plates.count) ? Math.max(1, plates.count) : 0;
  const shadowDuty =
    plates && shadowCount > 0
      ? clamp((plates.angularLength * shadowCount) / (Math.PI * 2), 0.05, 0.9)
      : 0.5;
  const timeS = Number.isFinite(view.timeS) ? view.timeS : 0;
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

  out40.fill(0, 0, SYSTEM_SPACE_UNIFORM_FLOATS);
  // 0: camPosR.xyz, blendAlpha
  out40[0] = cx;
  out40[1] = cy;
  out40[2] = cz;
  out40[3] = blendAlpha;

  // 1: camRight.xyz, tanHalfFov
  out40[4] = rx;
  out40[5] = ry;
  out40[6] = rz;
  out40[7] = tanHalfFov;

  // 2: camUp.xyz, aspect
  out40[8] = ux;
  out40[9] = uy;
  out40[10] = uz;
  out40[11] = aspect;

  // 3: camForward.xyz, timeS
  out40[12] = fx;
  out40[13] = fy;
  out40[14] = fz;
  out40[15] = reducedMotion ? 0 : timeS;

  // 4: starColorRGB, starR
  out40[16] = clamp(ring.star?.colorRGB?.[0] ?? 1, 0.1, 4.0);
  out40[17] = clamp(ring.star?.colorRGB?.[1] ?? 1, 0.1, 4.0);
  out40[18] = clamp(ring.star?.colorRGB?.[2] ?? 1, 0.1, 4.0);
  out40[19] = starR;

  // 5: halfWidthR, rimHeightR, breachAmt, oceanFraction
  out40[20] = halfWidthR;
  out40[21] = rimHeightR;
  out40[22] = breachAmt;
  out40[23] = clamp(ring.oceanFraction, 0, 1);

  // 6: shadowOrbitR, shadowCount, shadowDuty, shadowPhase
  out40[24] = shadowOrbitR;
  out40[25] = shadowCount;
  out40[26] = shadowDuty;
  out40[27] = shadowPhase;

  // 7: ringSeedNorm, launchArcProgress, luminositySun, motionScale
  out40[28] = seed32;
  out40[29] = progress;
  out40[30] = clamp(ring.star?.luminositySun ?? 1, 0.05, 8.0);
  out40[31] = reducedMotion ? 0 : 1;

  // 8..11: Precomputed Builders' Gate beacon world positions (x, y, z, enabled).
  for (let i = 0; i < MAX_SYSTEM_GATE_BEACONS; i++) {
    const a = gates[i];
    const base = 32 + i * 4;
    if (a !== undefined && Number.isFinite(a) && a > -8) {
      out40[base + 0] = Math.cos(a) * 1.02;
      out40[base + 1] = Math.sin(a) * 1.02;
      out40[base + 2] = effectiveHalfW * 1.12;
      out40[base + 3] = 1;
    } else {
      out40[base + 3] = 0;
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
    out40[base + 0] = Math.cos(ang) * rArc;
    out40[base + 1] = Math.sin(ang) * rArc;
    out40[base + 2] = zArc;
    out40[base + 3] = progress > 0.01 ? 0.35 + 0.65 * (k / 3) : 0;
  }

  return true;
}
