// Zero-allocation placement, Option B exclusion, vacuum honesty & CPU frustum culling
// for M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow.
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  isShelterHearthInOneillWindow,
  isShelterHearthVacuum,
  SHELTER_HEARTH_DEFAULT_PLUME_HEIGHT_M,
  SHELTER_HEARTH_DEFAULT_RADIUS_M,
  SHELTER_HEARTH_INSTANCE_FLOATS,
  SHELTER_HEARTH_MAX_AGL_M,
  SHELTER_HEARTH_MAX_DIST_M,
  SHELTER_HEARTH_MAX_INSTANCES,
  type ShelterHearthHeightSampler,
  type ShelterHearthPackOptions,
  type ShelterHearthPackResult,
  type ShelterHearthScratch,
  type ShelterHearthSource,
  wrapShelterDeltaS,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 17n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x5c3e_9b41;
}

function hash01(seedLo: number, ix: number, iy: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Default wrap-safe terrain height sampler for standalone preview hearths. */
export function defaultShelterHearthHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

/**
 * Computes camera local basis `(forward, right, up)` matching `packages/render/src/frame/camera.ts`
 * into `outBasis[0..8]` with zero allocations.
 */
export function fillCameraBasisInto(yaw: number, pitch: number, outBasis: Float64Array): void {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);
  // Forward
  outBasis[0] = cp * cy;
  outBasis[1] = cp * sy;
  outBasis[2] = sp;
  // Right
  outBasis[3] = -sy;
  outBasis[4] = cy;
  outBasis[5] = 0;
  // Up
  outBasis[6] = -sp * cy;
  outBasis[7] = -sp * sy;
  outBasis[8] = cp;
}

/**
 * Generates up to 3 deterministic ring-seeded standalone preview shelter hearths ahead of the
 * viewer on safe non-Option-B-window ground, writing `[s, u, h, phase]` triples into
 * `scratch.fallbackBuf` with zero allocations.
 */
function populateFallbackHearthsInto(
  scratch: ShelterHearthScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  heightSampler: ShelterHearthHeightSampler,
): number {
  const seedLo = seedLowBits(ring.seed);
  const circM = ring.circumferenceM;
  const halfWidth = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.45 : 1e6;
  const buf = scratch.fallbackBuf;

  // Three deterministic camp offsets along +s (primary welcoming hearth + 2 distant trail beacons).
  let count = 0;
  for (let idx = 0; idx < 3; idx++) {
    const jS = (hash01(seedLo, idx, 11, 0x1357) - 0.5) * (idx === 0 ? 6 : 24);
    const jU = (hash01(seedLo, idx, 29, 0x2468) - 0.5) * (idx === 0 ? 8 : 34);
    const baseDist = idx === 0 ? 36 : idx === 1 ? 115 : 220;
    const rawS = camS + baseDist + jS;
    const s = Number.isFinite(circM) && circM > 0 ? floorMod(rawS, circM) : rawS;
    const u = clamp(camU + (idx === 0 ? 0 : idx === 1 ? -18 : 22) + jU, -halfWidth, halfWidth);
    if (isShelterHearthInOneillWindow(ring, s, SHELTER_HEARTH_DEFAULT_RADIUS_M)) {
      continue;
    }
    const groundH = heightSampler(ring, s, u);
    if (!Number.isFinite(groundH) || groundH < -0.5) {
      continue;
    }
    const base = count * 4;
    buf[base] = s;
    buf[base + 1] = u;
    buf[base + 2] = groundH;
    buf[base + 3] = hash01(seedLo, idx, 73, 0x9e37);
    count++;
  }
  return count;
}

/**
 * Packs visible M5 shelter hearths & night beacons into `outInstances` (`12 floats` per instance)
 * with zero per-frame allocations, Option B even-6/odd-3 glass exclusion, strict vacuum honesty,
 * and CPU frustum + distance culling.
 *
 * Instance layout (`3 x vec4<f32>` = 48 bytes):
 * - `[0..3]`: `(deltaS, deltaU, baseH, radiusM)`
 * - `[4..7]`: `(plumeHeightM, warmth, beaconIntensity, smokeDensity)`
 * - `[8..11]`: `(phase01, vacuumMode, seed01, distFade)`
 */
export function packShelterHearthsInto(
  outInstances: Float32Array,
  scratch: ShelterHearthScratch,
  outResult: ShelterHearthPackResult,
  ring: RingSpec,
  camS: number,
  camU: number,
  camH: number,
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  hearths: readonly ShelterHearthSource[] | null,
  heightSampler: ShelterHearthHeightSampler,
  active: boolean,
  options: ShelterHearthPackOptions = {},
): ShelterHearthPackResult {
  outResult.visibleCount = 0;
  outResult.excludedOptionB = 0;
  outResult.frustumCulled = 0;
  outResult.usedFallback = false;

  const vacuumMode = isShelterHearthVacuum(ring, options.airDensityOverride);
  outResult.vacuumMode = vacuumMode;

  if (!active) {
    outResult.skipReason = 'disabled';
    return outResult;
  }
  if (ring.condition === 'wrecked') {
    outResult.skipReason = 'wrecked';
    return outResult;
  }

  const groundAtCam = heightSampler(ring, camS, camU);
  const camAGL = Number.isFinite(groundAtCam) ? camH - groundAtCam : camH;
  if (camAGL > SHELTER_HEARTH_MAX_AGL_M) {
    outResult.skipReason = 'high-altitude';
    return outResult;
  }

  const maxInstances = Math.min(
    SHELTER_HEARTH_MAX_INSTANCES,
    Math.floor(outInstances.length / SHELTER_HEARTH_INSTANCE_FLOATS),
    options.maxInstances ?? SHELTER_HEARTH_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    outResult.skipReason = 'no-hearths';
    return outResult;
  }

  const maxDistM =
    options.maxDistM !== undefined && Number.isFinite(options.maxDistM) && options.maxDistM > 0
      ? options.maxDistM
      : SHELTER_HEARTH_MAX_DIST_M;
  const maxDistSq = maxDistM * maxDistM;

  // Build camera frustum basis with generous margin so tall rising plumes never pop at screen edges.
  fillCameraBasisInto(yaw, pitch, scratch.basis);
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
  const tanHalfY = Math.tan(safeFov * 0.5) * 1.25;
  const tanHalfX = tanHalfY * safeAspect;

  const circM = ring.circumferenceM;
  const seedLo = seedLowBits(ring.seed);
  const fallbackEnabled = options.fallbackEnabled !== false;

  let written = 0;
  let totalCandidates = 0;

  if (hearths !== null) {
    totalCandidates = hearths.length;
    for (let i = 0; i < hearths.length && written < maxInstances; i++) {
      const src = hearths[i];
      if (!src || !Number.isFinite(src.s) || !Number.isFinite(src.u) || !Number.isFinite(src.h)) {
        continue;
      }
      const radiusM =
        src.radiusM !== undefined && Number.isFinite(src.radiusM) && src.radiusM > 0.5
          ? clamp(src.radiusM, 1.0, 24.0)
          : SHELTER_HEARTH_DEFAULT_RADIUS_M;
      const plumeHeightM =
        src.plumeHeightM !== undefined &&
        Number.isFinite(src.plumeHeightM) &&
        src.plumeHeightM > 1.0
          ? clamp(src.plumeHeightM, 4.0, 72.0)
          : SHELTER_HEARTH_DEFAULT_PLUME_HEIGHT_M;

      if (isShelterHearthInOneillWindow(ring, src.s, radiusM)) {
        outResult.excludedOptionB++;
        continue;
      }

      const rawWarmth =
        src.warmth !== undefined && Number.isFinite(src.warmth) ? clamp(src.warmth, 0, 1) : 0.85;
      const beaconLit = src.beaconLit !== false;
      const beaconIntensity = beaconLit
        ? src.beaconIntensity !== undefined && Number.isFinite(src.beaconIntensity)
          ? clamp(src.beaconIntensity, 0, 1)
          : 0.9
        : 0;
      // Strict vacuum honesty: zero combustion smoke/sparks when airDensity <= 0.02.
      const combustionWarmth = vacuumMode ? 0 : rawWarmth;
      const smokeDensity = vacuumMode
        ? 0
        : src.smokeDensity !== undefined && Number.isFinite(src.smokeDensity)
          ? clamp(src.smokeDensity, 0, 1)
          : 0.8 * rawWarmth;

      // In vacuum with no electric beacon lit (pure woodfire), skip cleanly with 0 contribution.
      if (combustionWarmth <= 0.01 && beaconIntensity <= 0.01 && smokeDensity <= 0.01) {
        continue;
      }

      const deltaS = wrapShelterDeltaS(src.s, camS, circM);
      const deltaU = src.u - camU;
      const horizSq = deltaS * deltaS + deltaU * deltaU;
      if (horizSq > maxDistSq) {
        outResult.frustumCulled++;
        continue;
      }

      // Bounding sphere centered mid-column for frustum culling.
      const midZ = src.h + plumeHeightM * 0.45 - camH;
      const boundR = Math.max(radiusM * 1.4, plumeHeightM * 0.65);
      const fwd = deltaS * fx + deltaU * fy + midZ * fz;
      if (fwd < -boundR) {
        outResult.frustumCulled++;
        continue;
      }
      const depthPos = Math.max(0.1, fwd);
      const side = Math.abs(deltaS * rx + deltaU * ry + midZ * rz);
      const vert = Math.abs(deltaS * ux + deltaU * uy + midZ * uz);
      if (side > depthPos * tanHalfX + boundR || vert > depthPos * tanHalfY + boundR) {
        outResult.frustumCulled++;
        continue;
      }

      const dist = Math.sqrt(horizSq);
      const distFade = 1 - clamp((dist - maxDistM * 0.68) / (maxDistM * 0.32), 0, 1);
      const phase01 =
        src.phase01 !== undefined && Number.isFinite(src.phase01)
          ? floorMod(src.phase01, 1)
          : hash01(seedLo, Math.round(src.s), Math.round(src.u), 0x4b1d);
      const seed01 = hash01(seedLo, Math.round(src.s * 0.25), Math.round(src.u * 0.25), 0x7f3a);

      const base = written * SHELTER_HEARTH_INSTANCE_FLOATS;
      outInstances[base] = deltaS;
      outInstances[base + 1] = deltaU;
      outInstances[base + 2] = src.h;
      outInstances[base + 3] = radiusM;
      outInstances[base + 4] = plumeHeightM;
      outInstances[base + 5] = combustionWarmth;
      outInstances[base + 6] = beaconIntensity;
      outInstances[base + 7] = smokeDensity;
      outInstances[base + 8] = phase01;
      outInstances[base + 9] = vacuumMode ? 1 : 0;
      outInstances[base + 10] = seed01;
      outInstances[base + 11] = distFade;
      written++;
    }
  } else if (fallbackEnabled) {
    const fbCount = populateFallbackHearthsInto(scratch, ring, camS, camU, heightSampler);
    outResult.usedFallback = true;
    totalCandidates = fbCount;
    const buf = scratch.fallbackBuf;
    for (let i = 0; i < fbCount && written < maxInstances; i++) {
      const fBase = i * 4;
      const s = buf[fBase] ?? 0;
      const u = buf[fBase + 1] ?? 0;
      const h = buf[fBase + 2] ?? 0;
      const phase01 = buf[fBase + 3] ?? 0;
      const radiusM = SHELTER_HEARTH_DEFAULT_RADIUS_M;
      const plumeHeightM = SHELTER_HEARTH_DEFAULT_PLUME_HEIGHT_M;

      const deltaS = wrapShelterDeltaS(s, camS, circM);
      const deltaU = u - camU;
      const horizSq = deltaS * deltaS + deltaU * deltaU;
      if (horizSq > maxDistSq) {
        outResult.frustumCulled++;
        continue;
      }

      const midZ = h + plumeHeightM * 0.45 - camH;
      const boundR = Math.max(radiusM * 1.4, plumeHeightM * 0.65);
      const fwd = deltaS * fx + deltaU * fy + midZ * fz;
      if (fwd < -boundR) {
        outResult.frustumCulled++;
        continue;
      }
      const depthPos = Math.max(0.1, fwd);
      const side = Math.abs(deltaS * rx + deltaU * ry + midZ * rz);
      const vert = Math.abs(deltaS * ux + deltaU * uy + midZ * uz);
      if (side > depthPos * tanHalfX + boundR || vert > depthPos * tanHalfY + boundR) {
        outResult.frustumCulled++;
        continue;
      }

      const dist = Math.sqrt(horizSq);
      const distFade = 1 - clamp((dist - maxDistM * 0.68) / (maxDistM * 0.32), 0, 1);
      const base = written * SHELTER_HEARTH_INSTANCE_FLOATS;
      outInstances[base] = deltaS;
      outInstances[base + 1] = deltaU;
      outInstances[base + 2] = h;
      outInstances[base + 3] = radiusM;
      outInstances[base + 4] = plumeHeightM;
      outInstances[base + 5] = vacuumMode ? 0 : 0.9;
      outInstances[base + 6] = 0.92;
      outInstances[base + 7] = vacuumMode ? 0 : 0.78;
      outInstances[base + 8] = phase01;
      outInstances[base + 9] = vacuumMode ? 1 : 0;
      outInstances[base + 10] = hash01(seedLo, i + 17, 43, 0x62a9);
      outInstances[base + 11] = distFade;
      written++;
    }
  }

  outResult.visibleCount = written;
  if (written > 0) {
    outResult.skipReason = 'ok';
  } else if (totalCandidates > 0 && outResult.frustumCulled > 0) {
    outResult.skipReason = 'frustum-culled';
  } else {
    outResult.skipReason = 'no-hearths';
  }
  return outResult;
}
