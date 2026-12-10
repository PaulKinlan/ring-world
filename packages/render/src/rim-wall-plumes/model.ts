// Zero-allocation placement, Option B Land-Strip condensation gating, vacuum honesty &
// CPU frustum culling for M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades.
import { floorMod, type RingSpec } from '@arcward/core';
import {
  isRimWallPlumeInOneillWindow,
  isRimWallPlumesVacuum,
  RIM_WALL_PLUMES_INSTANCE_FLOATS,
  RIM_WALL_PLUMES_MAX_CAM_H_M,
  RIM_WALL_PLUMES_MAX_INSTANCES,
  RIM_WALL_PLUMES_MIN_CAM_H_M,
  RIM_WALL_PLUMES_ONEILL_CEIL_FRAC,
  type RimWallPlumesPackOptions,
  type RimWallPlumesPackResult,
  type RimWallPlumesScratch,
  resolveRimWallPlumesHabitatMode,
  rimWallPlumesBandPairCount,
} from './types.ts';
import { packRimWallPlumesWasm } from './wasm/runtime.ts';

const wasmMetaScratch = {
  written: 0,
  excludedOptionB: 0,
  frustumCulled: 0,
  totalCandidates: 0,
  maxPlumeTopM: 0,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 23n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x4d8b_1f73;
}

function hash01(seedLo: number, ix: number, iy: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Computes camera local basis `(forward, right, up)` matching `packages/render/src/frame/camera.ts`
 * into `outBasis[0..8]` with zero allocations.
 */
export function fillRimPlumesCameraBasisInto(
  yaw: number,
  pitch: number,
  outBasis: Float64Array,
): void {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);
  outBasis[0] = cp * cy;
  outBasis[1] = cp * sy;
  outBasis[2] = sp;
  outBasis[3] = -sy;
  outBasis[4] = cy;
  outBasis[5] = 0;
  outBasis[6] = -sp * cy;
  outBasis[7] = -sp * sy;
  outBasis[8] = cp;
}

/**
 * Packs deterministic rim-wall orographic mist curtains (on open Ringworlds) and lower end-cap
 * shoulder vapor cascades (on atmospheric O'Neill Cylinders, respecting Option B even 6 / odd 3
 * Land-Strip condensation zones) into `outInstances` (`12 floats` per curtain) with zero
 * per-frame allocations.
 *
 * Instance layout (`3 x vec4<f32>` = 48 bytes):
 * - `[0..3]`: `(deltaS, deltaU, baseH, halfSpanSM)`
 * - `[4..7]`: `(heightM, rollDepthM, wallSign, opacity)`
 * - `[8..11]`: `(phase01, isEndCap, seed01, distFade)`
 */
export function packRimWallPlumesInto(
  outInstances: Float32Array,
  scratch: RimWallPlumesScratch,
  outResult: RimWallPlumesPackResult,
  ring: RingSpec,
  camS: number,
  camU: number,
  camH: number,
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  active: boolean,
  options: RimWallPlumesPackOptions = {},
): RimWallPlumesPackResult {
  const habitatMode = resolveRimWallPlumesHabitatMode(ring);
  outResult.habitatMode = habitatMode;
  outResult.visibleCount = 0;
  outResult.excludedOptionB = 0;
  outResult.frustumCulled = 0;
  outResult.maxPlumeTopM = 0;

  if (!active) {
    outResult.skipReason = 'disabled';
    return outResult;
  }
  const condRaw = (ring as RingSpec & { condition?: unknown }).condition;
  if (typeof condRaw === 'string' && condRaw.trim().toLowerCase() === 'wrecked') {
    outResult.skipReason = 'wrecked';
    return outResult;
  }
  if (isRimWallPlumesVacuum(ring, options.airDensityOverride)) {
    outResult.skipReason = 'vacuum';
    return outResult;
  }
  if (camH < RIM_WALL_PLUMES_MIN_CAM_H_M) {
    outResult.skipReason = 'underground';
    return outResult;
  }
  if (camH > RIM_WALL_PLUMES_MAX_CAM_H_M) {
    outResult.skipReason = 'space';
    return outResult;
  }

  const maxInstances = Math.min(
    RIM_WALL_PLUMES_MAX_INSTANCES,
    Math.floor(outInstances.length / RIM_WALL_PLUMES_INSTANCE_FLOATS),
    options.maxInstances ?? RIM_WALL_PLUMES_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    outResult.skipReason = 'disabled';
    return outResult;
  }

  const halfWidthM = Number.isFinite(ring.widthM) && ring.widthM > 200 ? ring.widthM * 0.5 : 20_000;
  const isEndCap = habitatMode !== 'open-ring';
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 200 ? ring.radiusM : 3200;
  const circM = ring.circumferenceM;

  // Visibility cross-ring reach: scales smoothly with ring width so rim curtains greet pilots
  // approaching either wall on Ringworlds and from anywhere inside atmospheric O'Neill habitats.
  const defaultMaxWallDist = isEndCap
    ? Math.max(24_000, halfWidthM * 2.2)
    : Math.max(28_000, Math.min(halfWidthM * 1.35, 160_000));
  const maxWallDistM =
    options.maxWallDistM !== undefined &&
    Number.isFinite(options.maxWallDistM) &&
    options.maxWallDistM > 500
      ? options.maxWallDistM
      : defaultMaxWallDist;

  const distNegWall = Math.abs(camU - -halfWidthM);
  const distPosWall = Math.abs(camU - halfWidthM);
  if (distNegWall > maxWallDistM && distPosWall > maxWallDistM) {
    outResult.skipReason = 'far-from-rim';
    return outResult;
  }

  fillRimPlumesCameraBasisInto(yaw, pitch, scratch.basis);
  const fx = scratch.basis[0] ?? 1;
  const fy = scratch.basis[1] ?? 0;
  const fz = scratch.basis[2] ?? 0;
  const rx = scratch.basis[3] ?? 0;
  const ry = scratch.basis[4] ?? 1;
  const rz = scratch.basis[5] ?? 0;
  const ux = scratch.basis[6] ?? 0;
  const uy = scratch.basis[7] ?? 0;
  const uz = scratch.basis[8] ?? 1;

  const safeFov = Number.isFinite(fovRad) && fovRad > 0.05 && fovRad < Math.PI ? fovRad : 1.15;
  const safeAspect = Number.isFinite(aspect) && aspect > 0.1 ? aspect : 16 / 9;
  const tanHalfY = Math.tan(safeFov * 0.5) * 1.32;
  const tanHalfX = tanHalfY * safeAspect;

  const seedLo = seedLowBits(ring.seed);
  // Curtain circumferential spacing & scale tailored to habitat geometry.
  const cellSpanS = isEndCap ? clamp(circM / 28, 360, 1400) : 1400;
  const alongRadiusCells = 12;
  const baseCellS = Math.floor(camS / cellSpanS);
  const maxAlongDistM = cellSpanS * (alongRadiusCells + 1);

  // Height ceiling: towering orographic walls on open rings; <= 0.85 * R shoulder cascades on O'Neill caps.
  const heightCeilingM = isEndCap
    ? Math.max(220, Math.min(2600, radiusM * RIM_WALL_PLUMES_ONEILL_CEIL_FRAC))
    : 5200;

  const pairs = habitatMode === 'oneill-option-b' ? rimWallPlumesBandPairCount(ring) : 0;
  const safeCircWasm = Number.isFinite(circM) && circM > 0 ? circM : 0;
  if (
    Number.isFinite(baseCellS) &&
    Number.isFinite(camS) &&
    Number.isFinite(camU) &&
    Number.isFinite(camH) &&
    Number.isFinite(cellSpanS) &&
    cellSpanS > 0 &&
    packRimWallPlumesWasm(
      outInstances,
      seedLo,
      maxInstances,
      isEndCap,
      pairs,
      baseCellS,
      camS,
      camU,
      camH,
      halfWidthM,
      safeCircWasm,
      maxWallDistM,
      cellSpanS,
      maxAlongDistM,
      heightCeilingM,
      tanHalfX,
      tanHalfY,
      fx,
      fy,
      fz,
      rx,
      ry,
      rz,
      ux,
      uy,
      uz,
      wasmMetaScratch,
    )
  ) {
    outResult.visibleCount = wasmMetaScratch.written;
    outResult.excludedOptionB = wasmMetaScratch.excludedOptionB;
    outResult.frustumCulled = wasmMetaScratch.frustumCulled;
    outResult.maxPlumeTopM = wasmMetaScratch.maxPlumeTopM;
    if (wasmMetaScratch.written > 0) {
      outResult.skipReason = 'ok';
    } else if (wasmMetaScratch.totalCandidates > 0 && wasmMetaScratch.frustumCulled > 0) {
      outResult.skipReason = 'frustum-culled';
    } else {
      outResult.skipReason = 'far-from-rim';
    }
    return outResult;
  }

  let written = 0;
  let totalCandidates = 0;

  for (let sideIdx = 0; sideIdx < 2 && written < maxInstances; sideIdx++) {
    const wallSign = sideIdx === 0 ? -1 : 1;
    const wallU = wallSign * halfWidthM;
    const crossDist = Math.abs(camU - wallU);
    if (crossDist > maxWallDistM) {
      continue;
    }

    const wallFade = 1 - clamp((crossDist - maxWallDistM * 0.68) / (maxWallDistM * 0.32), 0, 1);
    const insetM = isEndCap ? 90 : 220;
    const plumeU = wallU - wallSign * insetM;

    for (let ds = -alongRadiusCells; ds <= alongRadiusCells && written < maxInstances; ds++) {
      const cellIdx = baseCellS + ds;
      const jitterS = (hash01(seedLo, cellIdx, sideIdx, 0x11a5) - 0.5) * cellSpanS * 0.42;
      const absS = (cellIdx + 0.5) * cellSpanS + jitterS;
      const halfSpanSM = cellSpanS * (0.62 + 0.36 * hash01(seedLo, cellIdx, sideIdx, 0x22b6));

      totalCandidates++;
      // Enforce O'Neill Option B even 6 / odd 3 Land-Strip condensation zones!
      if (
        habitatMode === 'oneill-option-b' &&
        isRimWallPlumeInOneillWindow(ring, absS, halfSpanSM * 0.5)
      ) {
        outResult.excludedOptionB++;
        continue;
      }

      const deltaS = absS - camS;
      const deltaU = plumeU - camU;
      const alongDist = Math.abs(deltaS);
      if (alongDist > maxAlongDistM) {
        continue;
      }

      const baseH = isEndCap
        ? 40 + hash01(seedLo, cellIdx, sideIdx, 0x33c7) * Math.min(240, heightCeilingM * 0.16)
        : 140 + hash01(seedLo, cellIdx, sideIdx, 0x33c7) * 520;
      const rawHeightM = isEndCap
        ? heightCeilingM * (0.36 + 0.42 * hash01(seedLo, cellIdx, sideIdx, 0x44d8))
        : 1600 + hash01(seedLo, cellIdx, sideIdx, 0x44d8) * 2600;
      const heightM = Math.max(120, Math.min(rawHeightM, heightCeilingM - baseH));
      const topH = baseH + heightM;

      // Bounding-sphere CPU frustum cull centered on curtain midpoint.
      const midZ = baseH + heightM * 0.5 - camH;
      const boundR = Math.hypot(halfSpanSM, heightM * 0.55) + 180;
      const fwd = deltaS * fx + deltaU * fy + midZ * fz;
      if (fwd < -boundR) {
        outResult.frustumCulled++;
        continue;
      }
      const depthPos = Math.max(0.1, fwd);
      const sideProj = Math.abs(deltaS * rx + deltaU * ry + midZ * rz);
      const vertProj = Math.abs(deltaS * ux + deltaU * uy + midZ * uz);
      if (sideProj > depthPos * tanHalfX + boundR || vertProj > depthPos * tanHalfY + boundR) {
        outResult.frustumCulled++;
        continue;
      }

      const alongFade =
        1 - clamp((alongDist - maxAlongDistM * 0.65) / (maxAlongDistM * 0.35), 0, 1);
      const distFade = wallFade * alongFade;
      if (distFade <= 0.01) {
        continue;
      }

      const rollDepthM = isEndCap
        ? 110 + hash01(seedLo, cellIdx, sideIdx, 0x55e9) * 180
        : 280 + hash01(seedLo, cellIdx, sideIdx, 0x55e9) * 520;
      const opacity = 0.52 + 0.32 * hash01(seedLo, cellIdx, sideIdx, 0x66fa);
      const phase01 = hash01(seedLo, cellIdx, sideIdx, 0x770b);
      const seed01 = hash01(seedLo, cellIdx, sideIdx, 0x881c);

      // Wrap deltaS cleanly if small cylinder circumference causes cellIdx to straddle seam.
      const safeDeltaS =
        Number.isFinite(circM) && circM > 0 && Math.abs(deltaS) > circM * 0.5
          ? floorMod(deltaS + circM * 0.5, circM) - circM * 0.5
          : deltaS;

      const base = written * RIM_WALL_PLUMES_INSTANCE_FLOATS;
      outInstances[base] = safeDeltaS;
      outInstances[base + 1] = deltaU;
      outInstances[base + 2] = baseH;
      outInstances[base + 3] = halfSpanSM;
      outInstances[base + 4] = heightM;
      outInstances[base + 5] = rollDepthM;
      outInstances[base + 6] = wallSign;
      outInstances[base + 7] = opacity;
      outInstances[base + 8] = phase01;
      outInstances[base + 9] = isEndCap ? 1 : 0;
      outInstances[base + 10] = seed01;
      outInstances[base + 11] = distFade;

      if (topH > outResult.maxPlumeTopM) {
        outResult.maxPlumeTopM = topH;
      }
      written++;
    }
  }

  outResult.visibleCount = written;
  if (written > 0) {
    outResult.skipReason = 'ok';
  } else if (totalCandidates > 0 && outResult.frustumCulled > 0) {
    outResult.skipReason = 'frustum-culled';
  } else {
    outResult.skipReason = 'far-from-rim';
  }
  return outResult;
}
