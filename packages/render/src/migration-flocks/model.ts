// Zero-allocation deterministic placement & seasonal corridor coupling for
// M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks.
import { floorMod, type RingSpec } from '@arcward/core';
import {
  isMigrationFlockInOneillWindow,
  isMigrationFlocksVacuum,
  MIGRATION_FLOCKS_INSTANCE_FLOATS,
  MIGRATION_FLOCKS_MAX_CAM_H_M,
  MIGRATION_FLOCKS_MAX_DIST_M,
  MIGRATION_FLOCKS_MAX_INSTANCES,
  MIGRATION_FLOCKS_MIN_ALT_M,
  MIGRATION_FLOCKS_MIN_CAM_H_M,
  type MigrationFlocksPackOptions,
  type MigrationFlocksPackResult,
  type MigrationFlocksScratch,
  type MigrationFlocksState,
  migrationFlocksOneillBandPairCount,
  resolveMigrationFlocksAltitudeCeiling,
} from './types.ts';
import { packMigrationFlocksWasm } from './wasm/runtime.ts';

const TAU = Math.PI * 2;
const SECTOR_SIZE_M = 360;
const SECTOR_GRID_RADIUS = 2; // 5x5 sector grid around camera -> ~1.8 km span

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 21n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x6a2f_c819;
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
export function fillMigrationCameraBasisInto(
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

/** Deterministic fallback corridor heading derived from ring seed when no live state overrides it. */
export function defaultCorridorHeadingRad(ring: RingSpec): number {
  const h = hash01(seedLowBits(ring.seed), 7, 13, 0x3b17);
  // Primarily spinward corridor (+s) with gentle seasonal diagonal slant (-0.38..+0.38 rad).
  return (h - 0.5) * 0.76;
}

/**
 * Packs deterministic high-altitude V-formation migratory skeins & swirling thermal flock kettles
 * into `outInstances` (`12 floats` per bird) with zero per-frame allocations.
 *
 * Instance layout (`3 x vec4<f32>` = 48 bytes):
 * - `[0..3]`: `(deltaS, deltaU, altH, wingSpanM)`
 * - `[4..7]`: `(headingRad, bankRad, flapRateHz, phase01)`
 * - `[8..11]`: `(kindId, seasonNorm, seed01, distFade)`
 *   where `kindId = 0` is V-formation skein bird, `1` is swirling thermal glider.
 */
export function packMigrationFlocksInto(
  outInstances: Float32Array,
  scratch: MigrationFlocksScratch,
  outResult: MigrationFlocksPackResult,
  ring: RingSpec,
  camS: number,
  camU: number,
  camH: number,
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  animTimeS: number,
  state: MigrationFlocksState | null | undefined,
  active: boolean,
  options: MigrationFlocksPackOptions = {},
): MigrationFlocksPackResult {
  outResult.visibleCount = 0;
  outResult.skeinCount = 0;
  outResult.thermalCount = 0;
  outResult.frustumCulledClusters = 0;
  outResult.excludedOptionBThermals = 0;

  const altCeil = resolveMigrationFlocksAltitudeCeiling(ring);
  outResult.altitudeCeilingM = altCeil;

  if (!active) {
    outResult.skipReason = 'disabled';
    return outResult;
  }
  if (ring.condition === 'wrecked') {
    outResult.skipReason = 'wrecked';
    return outResult;
  }
  if (isMigrationFlocksVacuum(ring, options.airDensityOverride)) {
    outResult.skipReason = 'vacuum';
    return outResult;
  }
  if (!Number.isFinite(camH) || camH > MIGRATION_FLOCKS_MAX_CAM_H_M) {
    outResult.skipReason = 'space';
    return outResult;
  }
  if (camH < MIGRATION_FLOCKS_MIN_CAM_H_M) {
    outResult.skipReason = 'underground';
    return outResult;
  }
  if (!Number.isFinite(camS) || !Number.isFinite(camU)) {
    outResult.skipReason = 'zero-intensity';
    return outResult;
  }

  const intensity =
    state?.intensity !== undefined && Number.isFinite(state.intensity)
      ? clamp(state.intensity, 0, 1)
      : 0.85;
  if (intensity <= 0.02) {
    outResult.skipReason = 'zero-intensity';
    return outResult;
  }

  const maxInstances = Math.min(
    MIGRATION_FLOCKS_MAX_INSTANCES,
    Math.floor(outInstances.length / MIGRATION_FLOCKS_INSTANCE_FLOATS),
    options.maxInstances ?? MIGRATION_FLOCKS_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    outResult.skipReason = 'zero-intensity';
    return outResult;
  }

  const maxDistM =
    options.maxDistM !== undefined && Number.isFinite(options.maxDistM) && options.maxDistM > 0
      ? options.maxDistM
      : MIGRATION_FLOCKS_MAX_DIST_M;
  const maxDistSq = maxDistM * maxDistM;

  const corridorHeading =
    state?.headingRad !== undefined && Number.isFinite(state.headingRad)
      ? state.headingRad
      : defaultCorridorHeadingRad(ring);
  const seasonQuarter =
    state?.seasonQuarter !== undefined && Number.isFinite(state.seasonQuarter)
      ? floorMod(Math.floor(state.seasonQuarter), 4)
      : 0;
  const seasonNorm = seasonQuarter / 3;

  fillMigrationCameraBasisInto(yaw, pitch, scratch.basis);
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
  const tanHalfY = Math.tan(safeFov * 0.5) * 1.28;
  const tanHalfX = tanHalfY * safeAspect;

  const safeTime = Number.isFinite(animTimeS) ? animTimeS : 0;
  const seedLo = seedLowBits(ring.seed);
  const circM = ring.circumferenceM;
  const halfWidth = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.46 : 1e6;

  // Drift corridor sectors slowly along the seasonal heading (strictly frozen when safeTime === 0).
  const cruiseSpeedMps = 22.0;
  const hasCirc = Number.isFinite(circM) && circM > 0;
  const windowPairs = migrationFlocksOneillBandPairCount(ring);
  if (
    packMigrationFlocksWasm(
      outInstances,
      outResult,
      camS,
      camU,
      camH,
      fx,
      fy,
      fz,
      rx,
      ry,
      rz,
      ux,
      uy,
      uz,
      tanHalfX,
      tanHalfY,
      safeTime,
      seedLowBits(ring.seed),
      circM,
      hasCirc,
      halfWidth,
      windowPairs,
      intensity,
      seasonNorm,
      corridorHeading,
      maxInstances,
      maxDistM,
      altCeil,
    )
  ) {
    if (outResult.visibleCount > 0) {
      outResult.skipReason = 'ok';
    } else if (outResult.frustumCulledClusters > 0) {
      outResult.skipReason = 'frustum-culled';
    } else {
      outResult.skipReason = 'zero-intensity';
    }
    return outResult;
  }

  const driftS = Math.cos(corridorHeading) * cruiseSpeedMps * safeTime;
  const driftU = Math.sin(corridorHeading) * cruiseSpeedMps * safeTime;

  const refS = camS - driftS;
  const refU = camU - driftU;
  const baseCellS = Math.floor(refS / SECTOR_SIZE_M);
  const baseCellU = Math.floor(refU / SECTOR_SIZE_M);

  // Target flock altitude tracks the viewer's flight layer inside [80 m, altCeil] so both
  // ground explorers looking up and soaring flyers at 1,500 m encounter nearby formations.
  const bandCenterH = clamp(
    Math.max(camH + 95, 160),
    MIGRATION_FLOCKS_MIN_ALT_M + 40,
    altCeil - 40,
  );

  let written = 0;

  for (
    let dsCell = -SECTOR_GRID_RADIUS;
    dsCell <= SECTOR_GRID_RADIUS && written < maxInstances;
    dsCell++
  ) {
    for (
      let duCell = -SECTOR_GRID_RADIUS;
      duCell <= SECTOR_GRID_RADIUS && written < maxInstances;
      duCell++
    ) {
      const cx = baseCellS + dsCell;
      const cy = baseCellU + duCell;

      const spawnRoll = hash01(seedLo, cx, cy, 0x1a2b);
      if (spawnRoll > 0.42 + 0.48 * intensity) {
        continue;
      }

      const jS = (hash01(seedLo, cx, cy, 0x2c3d) - 0.5) * (SECTOR_SIZE_M * 0.72);
      const jU = (hash01(seedLo, cx, cy, 0x3e4f) - 0.5) * (SECTOR_SIZE_M * 0.72);
      const clusterAbsS = (cx + 0.5) * SECTOR_SIZE_M + jS + driftS;
      const clusterAbsU = (cy + 0.5) * SECTOR_SIZE_M + jU + driftU;
      if (Math.abs(clusterAbsU) > halfWidth) {
        continue;
      }

      const deltaS = clusterAbsS - camS;
      const deltaU = clusterAbsU - camU;
      const horizSq = deltaS * deltaS + deltaU * deltaU;
      if (horizSq > maxDistSq) {
        outResult.frustumCulledClusters++;
        continue;
      }

      // 65% crisp seasonal V-formation skeins, 35% swirling thermal kettles.
      const isThermal = hash01(seedLo, cx, cy, 0x4f5a) > 0.65;

      // Thermal updraft kettles require warm land below -> skip over O'Neill Option B glass strips!
      const wrappedAbsS =
        Number.isFinite(circM) && circM > 0 ? floorMod(clusterAbsS, circM) : clusterAbsS;
      if (isThermal && isMigrationFlockInOneillWindow(ring, wrappedAbsS, 85)) {
        outResult.excludedOptionBThermals++;
        continue;
      }

      const altJitter = (hash01(seedLo, cx, cy, 0x5b6c) - 0.5) * 180;
      const clusterH = clamp(bandCenterH + altJitter, MIGRATION_FLOCKS_MIN_ALT_M, altCeil);
      const relZ = clusterH - camH;

      // Cluster-level frustum cull with generous 110 m formation radius margin.
      const boundR = 115;
      const fwd = deltaS * fx + deltaU * fy + relZ * fz;
      if (fwd < -boundR) {
        outResult.frustumCulledClusters++;
        continue;
      }
      const depthPos = Math.max(0.1, fwd);
      const side = Math.abs(deltaS * rx + deltaU * ry + relZ * rz);
      const vert = Math.abs(deltaS * ux + deltaU * uy + relZ * uz);
      if (side > depthPos * tanHalfX + boundR || vert > depthPos * tanHalfY + boundR) {
        outResult.frustumCulledClusters++;
        continue;
      }

      const dist = Math.sqrt(horizSq);
      const nearFade = clamp((dist - 16) / 36, 0, 1);
      const farFade = 1 - clamp((dist - maxDistM * 0.68) / (maxDistM * 0.32), 0, 1);
      const distFade = nearFade * farFade;
      if (distFade <= 0.01) {
        continue;
      }

      const birdCount = Math.min(
        maxInstances - written,
        Math.max(7, Math.round((isThermal ? 11 : 13) * (0.65 + 0.35 * intensity))),
      );

      if (isThermal) {
        outResult.thermalCount++;
        const orbitDir = hash01(seedLo, cx, cy, 0x6d7e) > 0.5 ? 1 : -1;
        const baseOrbitR = 32 + hash01(seedLo, cx, cy, 0x7e8f) * 44;
        const angVel = orbitDir * (0.24 + hash01(seedLo, cx, cy, 0x8f90) * 0.14);

        for (let b = 0; b < birdCount; b++) {
          const bSeed = hash01(seedLo, cx * 31 + b, cy * 17 + b, 0x91a2);
          const radius = baseOrbitR * (0.58 + 0.52 * bSeed);
          const theta = (b / birdCount) * TAU + bSeed * 0.8 + safeTime * angVel;
          const bS = deltaS + Math.cos(theta) * radius;
          const bU = deltaU + Math.sin(theta) * radius;
          const bH = clamp(
            clusterH + (b - birdCount * 0.5) * 4.5 + Math.sin(theta * 2) * 3.5,
            MIGRATION_FLOCKS_MIN_ALT_M,
            altCeil,
          );
          const heading = theta + orbitDir * (Math.PI * 0.5);
          const bankRad = orbitDir * (0.3 + 0.14 * bSeed);
          const wingSpanM = 3.2 + 1.6 * bSeed;
          const flapRateHz = 0.55 + 0.4 * bSeed; // slow majestic soaring glide beats

          const base = written * MIGRATION_FLOCKS_INSTANCE_FLOATS;
          outInstances[base] = bS;
          outInstances[base + 1] = bU;
          outInstances[base + 2] = bH;
          outInstances[base + 3] = wingSpanM;
          outInstances[base + 4] = heading;
          outInstances[base + 5] = bankRad;
          outInstances[base + 6] = flapRateHz;
          outInstances[base + 7] = bSeed;
          outInstances[base + 8] = 1; // thermal glider
          outInstances[base + 9] = seasonNorm;
          outInstances[base + 10] = bSeed;
          outInstances[base + 11] = distFade;
          written++;
        }
      } else {
        outResult.skeinCount++;
        const skeinHeading = corridorHeading + (hash01(seedLo, cx, cy, 0xa1b2) - 0.5) * 0.18;
        const hCos = Math.cos(skeinHeading);
        const hSin = Math.sin(skeinHeading);
        // Right perpendicular in (s, u) plane
        const pCos = -hSin;
        const pSin = hCos;
        const spacingM = 11.5 + hash01(seedLo, cx, cy, 0xb2c3) * 5.0;

        for (let b = 0; b < birdCount; b++) {
          const bSeed = hash01(seedLo, cx * 29 + b, cy * 19 + b, 0xc3d4);
          // Rank 0 = leader; odd ranks -> left arm, even ranks -> right arm of crisp V-chevron.
          const rank = b === 0 ? 0 : Math.ceil(b * 0.5);
          const armSign = b === 0 ? 0 : b % 2 === 1 ? -1 : 1;
          const along = -rank * spacingM * 0.92 + (bSeed - 0.5) * 2.4;
          const across = armSign * rank * spacingM * 0.78 + (bSeed - 0.5) * 2.0;
          const bS = deltaS + hCos * along + pCos * across;
          const bU = deltaU + hSin * along + pSin * across;
          const bH = clamp(
            clusterH + rank * 0.9 + (bSeed - 0.5) * 2.5,
            MIGRATION_FLOCKS_MIN_ALT_M,
            altCeil,
          );
          const wingSpanM = 3.0 + 1.4 * bSeed;
          const flapRateHz = 1.65 + 0.55 * bSeed;
          const phase01 = floorMod(bSeed + rank * 0.11, 1);

          const base = written * MIGRATION_FLOCKS_INSTANCE_FLOATS;
          outInstances[base] = bS;
          outInstances[base + 1] = bU;
          outInstances[base + 2] = bH;
          outInstances[base + 3] = wingSpanM;
          outInstances[base + 4] = skeinHeading;
          outInstances[base + 5] = armSign * 0.06;
          outInstances[base + 6] = flapRateHz;
          outInstances[base + 7] = phase01;
          outInstances[base + 8] = 0; // V-formation skein bird
          outInstances[base + 9] = seasonNorm;
          outInstances[base + 10] = bSeed;
          outInstances[base + 11] = distFade;
          written++;
        }
      }
    }
  }

  outResult.visibleCount = written;
  if (written > 0) {
    outResult.skipReason = 'ok';
  } else if (outResult.frustumCulledClusters > 0) {
    outResult.skipReason = 'frustum-culled';
  } else {
    outResult.skipReason = 'zero-intensity';
  }
  return outResult;
}
