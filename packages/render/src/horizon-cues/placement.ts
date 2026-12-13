// Pure, zero-allocation CPU placement & atmospheric gating for diegetic Horizon Pull cues (#5678).
// Handles wrap-safe shortest-arc ring distances across `s = 0 / C`, near-arrival dissolution
// (`< 400 m`), twilight/golden-hour windows, airless/wrecked ring suppression of biological cues,
// and closed-cylinder Option B glass window strip exclusion.
import { absS, floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  HORIZON_CUE_SHADER_KIND,
  HORIZON_CUES_INSTANCE_FLOATS,
  HORIZON_CUES_MAX_DIST_M,
  HORIZON_CUES_MAX_INSTANCES,
  HORIZON_CUES_MAX_SITES,
  HORIZON_CUES_MIN_DIST_M,
  HORIZON_CUES_MIN_SERENITY_GAIN,
  HORIZON_CUES_NEAR_FADE_END_M,
  type HorizonCueSiteInput,
  type HorizonCuesSkipReason,
  type WorldExperienceKind,
} from './types.ts';

const TWO_PI = Math.PI * 2;
/** Default Option B land+window strip pair count when `oneill-banded-v1` omits explicit `bands`. */
const DEFAULT_OPTION_B_PAIRS = 3;
/** Angular margin inside each half-band edge preventing cues from straddling glass seams. */
const OPTION_B_SEAM_MARGIN_RAD = 0.025;
/** Sine of 10 degrees: dusk/twilight elevation threshold for `biolum-bloom-valley`. */
const SIN_10_DEG = 0.17364818;

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / span);
  return t * t * (3 - 2 * t);
}

/** Deterministic unit scalar `[0, 1)` from a 32-bit seed and integer salt (zero allocations). */
function hashUnit(seed: number, salt: number): number {
  let h = ((seed >>> 0) ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Shortest signed circumferential displacement `targetAbsS - camAbsS` in `[-C/2, C/2)`. */
export function shortestArcDeltaS(
  targetAbsS: number,
  camAbsS: number,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return targetAbsS - camAbsS;
  }
  const halfC = 0.5 * circumferenceM;
  return floorMod(targetAbsS - camAbsS + halfC, circumferenceM) - halfC;
}

/** Number of Option B land/window strip pairs for closed cylinders (`0` on continuous land). */
export function horizonCueOptionBBandPairs(ring: RingSpec): number {
  const isBandedGen =
    typeof ring.generator === 'string' &&
    ring.generator.trim().toLowerCase() === 'oneill-banded-v1';
  if (ring.ends !== 'caps' && !isBandedGen) return 0;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands) && rawBands >= 2) {
    return Math.min(12, Math.floor(rawBands / 2));
  }
  return isBandedGen ? DEFAULT_OPTION_B_PAIRS : 0;
}

/** True when `absSVal` falls inside a closed-cylinder Option B transparent window bay. */
export function isHorizonCueInOneillWindow(ring: RingSpec, absSVal: number): boolean {
  const pairs = horizonCueOptionBBandPairs(ring);
  if (pairs <= 0 || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return false;
  }
  const wrapped = floorMod(absSVal, ring.circumferenceM);
  const phase = (wrapped / ring.circumferenceM) * pairs;
  const frac = phase - Math.floor(phase);
  // Land occupies `[0, 0.5)` and transparent window strip occupies `[0.5, 1.0)` per pair.
  const marginFrac = (OPTION_B_SEAM_MARGIN_RAD / TWO_PI) * pairs;
  return frac >= 0.5 - marginFrac && frac <= 1.0 - marginFrac;
}

/** Continuous daylight scalar `[0, 1]` from shared frame light (`sunVisible`, `sunDirZ`). */
export function computeHorizonCueDaylight(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : 0;
  const elevGain = smoothstep(-0.06, 0.24, elev);
  return clamp01(vis * elevGain);
}

/** Twilight/night atmospheric glow gain `[0, 1]` peaking below `10 deg` sun elevation. */
export function computeHorizonCueTwilightGain(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : 0;
  const lowSun = 1 - smoothstep(0.02, SIN_10_DEG, elev);
  const eclipsed = 1 - smoothstep(0.15, 0.65, vis);
  return clamp01(Math.max(lowSun, eclipsed * 0.92));
}

/** Golden-hour / grazing archlight gain `[0, 1]` for `tidal-mirror-basin` shimmer veils. */
export function computeHorizonCueGoldenGain(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : 0;
  const rise = smoothstep(-0.08, 0.06, elev);
  const fall = 1 - smoothstep(0.24, 0.55, elev);
  const archFloor = 0.28 * (1 - vis * 0.5);
  return clamp01(Math.max(archFloor, vis * rise * fall * 1.15));
}

/** True when a Signature World Experience depends on a breathable living biosphere. */
export function isBiologicalExperienceKind(kind: WorldExperienceKind): boolean {
  return kind === 'biolum-bloom-valley' || kind === 'migration-corridor';
}

/** Fast skip gate evaluated before packing instances. */
export function horizonCuesSkipReason(
  ring: RingSpec,
  siteCount: number,
  enabled: boolean,
  serenityGain: number,
): HorizonCuesSkipReason {
  if (!enabled) return 'inactive';
  if (!Number.isFinite(serenityGain) || serenityGain <= HORIZON_CUES_MIN_SERENITY_GAIN) {
    return 'serenity-muted';
  }
  if (siteCount <= 0) return 'no-sites';
  if (!Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) return 'unready';
  return 'none';
}

/** Pre-allocated scratch buffers for zero-allocation per-frame cue packing. */
export interface HorizonCuesScratch {
  readonly instances: Float32Array;
  readonly capacity: number;
  lastActiveSites: number;
  lastSkippedBioOnly: boolean;
}

export function createHorizonCuesScratch(
  capacity: number = HORIZON_CUES_MAX_INSTANCES,
): HorizonCuesScratch {
  const safeCap = Math.max(1, Math.min(HORIZON_CUES_MAX_INSTANCES, Math.floor(capacity)));
  return {
    instances: new Float32Array(safeCap * HORIZON_CUES_INSTANCE_FLOATS),
    capacity: safeCap,
    lastActiveSites: 0,
    lastSkippedBioOnly: false,
  };
}

function writeCueInstance(
  out: Float32Array,
  idx: number,
  relS: number,
  relU: number,
  baseH: number,
  widthM: number,
  heightM: number,
  tintR: number,
  tintG: number,
  tintB: number,
  shaderKind: number,
  phaseRad: number,
  gain: number,
  orbitParam: number,
): number {
  const o = idx * HORIZON_CUES_INSTANCE_FLOATS;
  out[o] = relS;
  out[o + 1] = relU;
  out[o + 2] = baseH;
  out[o + 3] = widthM;
  out[o + 4] = heightM;
  out[o + 5] = tintR;
  out[o + 6] = tintG;
  out[o + 7] = tintB;
  out[o + 8] = shaderKind;
  out[o + 9] = phaseRad;
  out[o + 10] = gain;
  out[o + 11] = orbitParam;
  return idx + 1;
}

function safeSiteAbsS(pos: HorizonCueSiteInput['pos']): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  return ts0 * TILE_BASE_M + s;
}

/**
 * Packs active diegetic horizon cues into `scratch.instances` with zero heap allocations.
 * Returns the number of GPU billboard instances emitted (`0..scratch.capacity`).
 */
export function packHorizonCuesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  sunVisible: number,
  sunDirZ: number,
  serenityGain: number,
  densityScale: number,
  sites: readonly HorizonCueSiteInput[],
  scratch: HorizonCuesScratch,
): number {
  scratch.lastActiveSites = 0;
  scratch.lastSkippedBioOnly = false;
  if (sites.length === 0 || serenityGain <= HORIZON_CUES_MIN_SERENITY_GAIN) {
    return 0;
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 1;
  const bioBlocked = ring.condition === 'wrecked' || airDensity < 0.05;
  const daylight = computeHorizonCueDaylight(sunVisible, sunDirZ);
  const twilightGain = computeHorizonCueTwilightGain(sunVisible, sunDirZ);
  const goldenGain = computeHorizonCueGoldenGain(sunVisible, sunDirZ);
  const safeDensity = clamp01(Number.isFinite(densityScale) ? densityScale : 1);
  const globalGain = clamp01(serenityGain) * (0.45 + 0.55 * safeDensity);
  const maxSites = Math.min(sites.length, HORIZON_CUES_MAX_SITES);
  const out = scratch.instances;
  const cap = scratch.capacity;
  let count = 0;
  let bioRejectedCount = 0;

  for (let i = 0; i < maxSites && count < cap; i++) {
    const site = sites[i];
    if (!site?.pos) continue;
    if (bioBlocked && isBiologicalExperienceKind(site.kind)) {
      bioRejectedCount++;
      continue;
    }

    const siteAbsS = safeSiteAbsS(site.pos);
    const siteU = Number.isFinite(site.pos.u) ? site.pos.u : 0;
    const siteH = Number.isFinite(site.pos.h) ? site.pos.h : 0;
    if (isHorizonCueInOneillWindow(ring, siteAbsS)) continue;

    const relS = shortestArcDeltaS(siteAbsS, camAbsS, ring.circumferenceM);
    const relU = siteU - camU;
    const dist = Math.hypot(relS, relU);
    const outerRangeM = Math.min(
      HORIZON_CUES_MAX_DIST_M,
      Math.max(
        HORIZON_CUES_NEAR_FADE_END_M + 200,
        Number.isFinite(site.cueRangeM) ? site.cueRangeM : 10_000,
      ),
    );
    if (dist <= HORIZON_CUES_MIN_DIST_M || dist >= outerRangeM) continue;

    // Smooth near-arrival dissolution (`[300 m, 400 m]`) and outer horizon fade.
    const nearFade = smoothstep(HORIZON_CUES_MIN_DIST_M, HORIZON_CUES_NEAR_FADE_END_M, dist);
    const farFade = 1 - smoothstep(outerRangeM * 0.78, outerRangeM, dist);
    const distGain = nearFade * farFade;
    if (distGain <= 0.005) continue;

    const r = clamp01(Number.isFinite(site.cueRgb?.[0]) ? site.cueRgb[0] : 0.85);
    const g = clamp01(Number.isFinite(site.cueRgb?.[1]) ? site.cueRgb[1] : 0.78);
    const b = clamp01(Number.isFinite(site.cueRgb?.[2]) ? site.cueRgb[2] : 0.58);
    const baseRadiusM = Math.max(
      24,
      Math.min(260, Number.isFinite(site.radiusM) ? site.radiusM : 80),
    );
    const seed = site.nameSeed >>> 0;
    const basePhase = hashUnit(seed, 1) * TWO_PI;

    let emittedForSite = false;

    if (site.kind === 'monolith-sanctuary') {
      const timeWeight = 0.42 + 0.58 * twilightGain;
      const gain = distGain * timeWeight * globalGain;
      if (gain > 0.008 && count < cap) {
        count = writeCueInstance(
          out,
          count,
          relS,
          relU,
          siteH,
          Math.max(28, baseRadiusM * 0.48),
          Math.min(720, Math.max(260, dist * 0.065)),
          r,
          g,
          b,
          HORIZON_CUE_SHADER_KIND.lightShaft,
          basePhase,
          gain,
          0.35,
        );
        emittedForSite = true;
      }
    } else if (site.kind === 'biolum-bloom-valley') {
      const gain = distGain * twilightGain * globalGain;
      if (gain > 0.008 && count < cap) {
        count = writeCueInstance(
          out,
          count,
          relS,
          relU,
          siteH + 14,
          Math.max(95, baseRadiusM * 1.45),
          Math.max(65, baseRadiusM * 0.72),
          r,
          g,
          b,
          HORIZON_CUE_SHADER_KIND.duskGlow,
          basePhase,
          gain,
          0.28,
        );
        emittedForSite = true;
      }
    } else if (site.kind === 'tidal-mirror-basin') {
      const gain = distGain * goldenGain * globalGain;
      if (gain > 0.008 && count < cap) {
        count = writeCueInstance(
          out,
          count,
          relS,
          relU,
          siteH + 6,
          Math.max(140, baseRadiusM * 2.1),
          Math.max(28, baseRadiusM * 0.32),
          r,
          g,
          b,
          HORIZON_CUE_SHADER_KIND.mirrorGlint,
          basePhase,
          gain,
          0.22,
        );
        emittedForSite = true;
      }
    } else if (site.kind === 'geothermal-updraft-spire') {
      const rawUpdraft =
        typeof site.updraftMps === 'number' && Number.isFinite(site.updraftMps)
          ? site.updraftMps
          : 9;
      const updraftMps = Math.max(6, Math.min(14, rawUpdraft));
      const plumeGain = distGain * (0.55 + 0.45 * daylight) * globalGain;
      if (plumeGain > 0.008 && count < cap) {
        count = writeCueInstance(
          out,
          count,
          relS,
          relU,
          siteH,
          Math.max(38, baseRadiusM * 0.6),
          Math.min(640, 220 + updraftMps * 28),
          r,
          g,
          b,
          HORIZON_CUE_SHADER_KIND.thermalPlume,
          basePhase,
          plumeGain,
          updraftMps * 0.08,
        );
        emittedForSite = true;
      }
      // Subtle circling high-altitude thermal soarers marking natural gliding lift.
      const soarerCount = safeDensity < 0.4 ? 3 : 5;
      const soarGain = distGain * (0.35 + 0.65 * daylight) * globalGain;
      if (soarGain > 0.01 && !bioBlocked) {
        const orbitR = Math.max(55, baseRadiusM * 0.95);
        for (let k = 0; k < soarerCount && count < cap; k++) {
          const frac = k / soarerCount;
          const phase = basePhase + frac * TWO_PI + hashUnit(seed, k + 11) * 0.4;
          const altOffset = 140 + frac * 170 + updraftMps * 8;
          count = writeCueInstance(
            out,
            count,
            relS,
            relU,
            siteH + altOffset,
            Math.max(9, Math.min(26, dist * 0.0032)),
            Math.max(4.5, Math.min(13, dist * 0.0016)),
            r * 0.55 + 0.15,
            g * 0.55 + 0.15,
            b * 0.55 + 0.15,
            HORIZON_CUE_SHADER_KIND.thermalSoarer,
            phase,
            soarGain,
            orbitR,
          );
          emittedForSite = true;
        }
      }
    } else if (site.kind === 'migration-corridor') {
      const ribbonGain = distGain * (0.35 + 0.65 * daylight) * globalGain;
      if (ribbonGain > 0.01) {
        const waypoints = site.corridorWaypoints;
        const memberCount = safeDensity < 0.4 ? 4 : 6;
        let dirS = Math.cos(basePhase);
        let dirU = Math.sin(basePhase);
        if (waypoints && waypoints.length >= 2) {
          const wp0 = waypoints[0];
          const wp1 = waypoints[waypoints.length - 1];
          if (wp0 && wp1) {
            const dsWp = shortestArcDeltaS(
              safeSiteAbsS(wp1),
              safeSiteAbsS(wp0),
              ring.circumferenceM,
            );
            const duWp =
              (Number.isFinite(wp1.u) ? wp1.u : 0) - (Number.isFinite(wp0.u) ? wp0.u : 0);
            const len = Math.hypot(dsWp, duWp);
            if (len > 1) {
              dirS = dsWp / len;
              dirU = duWp / len;
            }
          }
        }
        const spanM = Math.max(180, baseRadiusM * 2.4);
        for (let k = 0; k < memberCount && count < cap; k++) {
          const offsetFrac = k / Math.max(1, memberCount - 1) - 0.5;
          const jitter = (hashUnit(seed, k + 31) - 0.5) * 48;
          const memberS = relS + dirS * (offsetFrac * spanM) - dirU * jitter;
          const memberU = relU + dirU * (offsetFrac * spanM) + dirS * jitter;
          const memberH = siteH + 58 + hashUnit(seed, k + 47) * 52;
          count = writeCueInstance(
            out,
            count,
            memberS,
            memberU,
            memberH,
            Math.max(10, Math.min(28, dist * 0.0036)),
            Math.max(4.5, Math.min(13, dist * 0.0017)),
            r * 0.5 + 0.12,
            g * 0.5 + 0.12,
            b * 0.5 + 0.12,
            HORIZON_CUE_SHADER_KIND.migrationRibbon,
            basePhase + k * 0.9,
            ribbonGain,
            34 + hashUnit(seed, k + 61) * 28,
          );
          emittedForSite = true;
        }
      }
    }

    if (emittedForSite) {
      scratch.lastActiveSites++;
    }
  }

  scratch.lastSkippedBioOnly = count === 0 && bioBlocked && bioRejectedCount === maxSites;
  return count;
}
