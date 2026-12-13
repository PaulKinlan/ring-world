import type {
  BeaconChimeCategory,
  BeaconChimeParams,
  BeaconChimeSourceInput,
} from '@arcward/audio';
import { absS, deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { isPoseInOptionBWindow, isWorldSInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import {
  BEACON_CHIMES_MAX_DISTANCE_M,
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_VACUUM_DENSITY,
} from './thresholds.ts';

/** Default base gain for `beacon-chimes` (spatial landmark, portal, cairn & axial-dock resonance). */
export const AUDIO_DIRECTOR_BEACON_BASE_GAIN = 0.22;

/** Nominal wrap-aligned cell spacing (metres) for deterministic nearby beacon landmarks. */
export const AUDIO_DIRECTOR_BEACON_CELL_M = 600;

/** Live status snapshot for the `beacon-chimes` AudioWorklet bridge. */
export interface AudioDirectorBeaconStatus {
  readonly active: boolean;
  readonly activeSources: number;
  readonly nearestDistanceM: number | null;
  readonly nearestCategory: BeaconChimeCategory | null;
  readonly airDensity: number;
  readonly baseRootHz: number;
}

/** World-space spatial landmark / cairn / portal / axial-dock candidate for `beacon-chimes`. */
export interface BeaconLandmarkCandidate {
  readonly id: number;
  readonly category: BeaconChimeCategory;
  /** Ring-space position (`ts0`, `s`, `u`, `h`). */
  readonly pos: RingPos;
  /** Optional deterministic seed for pentatonic note selection. */
  readonly seed?: number;
  /** Optional presence weight in `[0, 1]` (default `1`). */
  readonly strength?: number;
  /** True for elevated zero-G axial-hub docks (exempt from surface Option B strip masking). */
  readonly isAxialDock?: boolean;
}

export interface BuildBeaconChimeParamsInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly listenerYawRad: number;
  readonly velS?: number;
  readonly velU?: number;
  readonly velH?: number;
  readonly gain: number;
  readonly baseRootHz?: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
  /** Optional explicit candidates (e.g. injected landmarks/cairns/portals); defaults to deterministic ring grid. */
  readonly candidates?: readonly BeaconLandmarkCandidate[] | null;
}

function hashBeaconCell(seed: number, cs: number, cu: number): number {
  let h = (seed ^ Math.imul(cs | 0, 0x27d4_eb2d) ^ Math.imul(cu | 0, 0x1656_67b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function pickDeterministicBeaconCategory(
  hash: number,
  isEnclosedCylinder: boolean,
): BeaconChimeCategory {
  const bucket = hash % 16;
  if (isEnclosedCylinder) {
    if (bucket < 6) return 'station';
    if (bucket < 10) return 'ruin';
    if (bucket < 14) return 'cairn';
    return 'portal';
  }
  if (bucket < 6) return 'ruin';
  if (bucket < 11) return 'cairn';
  if (bucket < 14) return 'station';
  return 'portal';
}

/**
 * Generates deterministic wrap-safe nearby landmarks, cairns, portals, and O'Neill axial-hub
 * docks around `pos`, automatically excluding surface landmarks on Option B glass window strips.
 */
export function generateDeterministicBeaconCandidates(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): BeaconLandmarkCandidate[] {
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s) || !Number.isFinite(pos.u)) {
    return [];
  }
  const seed = ringSpecSeedUint32(spec, 0x517c_c1b7);
  const rawCirc =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM >= AUDIO_DIRECTOR_BEACON_CELL_M
      ? spec.circumferenceM
      : 0;
  const cellsAround =
    rawCirc > 0 ? Math.max(2, Math.round(rawCirc / AUDIO_DIRECTOR_BEACON_CELL_M)) : 0;
  const cellM = cellsAround > 0 ? rawCirc / cellsAround : AUDIO_DIRECTOR_BEACON_CELL_M;
  const halfW =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM * 0.45
      : 100_000;
  const isCaps = spec?.ends === 'caps';
  const radiusM =
    typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : 0;

  const rawCurS = absS(pos);
  const curS = rawCirc > 0 ? ((rawCurS % rawCirc) + rawCirc) % rawCirc : rawCurS;
  const curU = pos.u;
  const curH = Number.isFinite(pos.h) ? pos.h : 0;

  const baseCs = Math.floor(curS / cellM);
  const baseCu = Math.floor(curU / cellM);
  const out: BeaconLandmarkCandidate[] = [];

  for (let dsCell = -1; dsCell <= 1; dsCell++) {
    for (let duCell = -1; duCell <= 1; duCell++) {
      const csRaw = baseCs + dsCell;
      const cs = cellsAround > 0 ? ((csRaw % cellsAround) + cellsAround) % cellsAround : csRaw;
      const cu = baseCu + duCell;
      const h0 = hashBeaconCell(seed, cs, cu);
      if ((h0 & 3) === 0) continue;
      const h1 = hashBeaconCell(seed ^ 0x9e37_79b9, cs, cu);
      const h2 = hashBeaconCell(seed ^ 0x85eb_ca6b, cs, cu);
      const candWorldS = (cs + 0.15 + (h1 / 0xffff_ffff) * 0.7) * cellM;
      const candU = Math.max(
        -halfW,
        Math.min(halfW, (cu + 0.15 + (h2 / 0xffff_ffff) * 0.7) * cellM),
      );
      if (isWorldSInOptionBWindow(spec, candWorldS)) continue;

      const ts0 = Math.floor(candWorldS / 64);
      const localS = candWorldS - ts0 * 64;
      const category = pickDeterministicBeaconCategory(h0 >>> 2, isCaps);
      const strength = category === 'portal' ? 0.95 : category === 'station' ? 0.85 : 0.75;
      out.push({
        id: h0 & 0x7fff_ffff || 1,
        category,
        pos: { ts0, s: localS, u: candU, h: 12 },
        seed: h1 || 1,
        strength,
      });
    }
  }

  // O'Neill closed cylinders: zero-G spin-axis docking spine stations near `h ≈ radiusM`.
  if (isCaps && radiusM >= 400 && curH >= radiusM * 0.45) {
    const axialSpacing = 900;
    const baseAx = Math.floor(curU / axialSpacing);
    for (let da = -1; da <= 1; da++) {
      const idx = baseAx + da;
      const dockU = idx * axialSpacing;
      if (Math.abs(dockU) > halfW) continue;
      const hAx = hashBeaconCell(seed ^ 0xa5a5_5a5a, idx, 0);
      const ts0 = Math.floor(curS / 64);
      const localS = curS - ts0 * 64;
      out.push({
        id: ((hAx & 0x3fff_ffff) | 0x4000_0000) >>> 0,
        category: 'station',
        pos: { ts0, s: localS, u: dockU, h: radiusM },
        seed: hAx || 1,
        strength: 0.9,
        isAxialDock: true,
      });
    }
  }

  return out;
}

/**
 * Resolves up to `BEACON_CHIMES_MAX_SOURCES` (`4`) nearest audible landmark/cairn/portal/axial-dock
 * voices around `pos` with wrap-safe `deltaPosS` distance, camera-relative stereo azimuth, and
 * gentle flyby Doppler radial velocity (`< 0` approaching, `> 0` receding).
 */
export function resolveNearbyBeaconChimeSources(
  input: Pick<
    BuildBeaconChimeParamsInput,
    'spec' | 'pos' | 'listenerYawRad' | 'velS' | 'velU' | 'velH' | 'candidates'
  >,
): BeaconChimeSourceInput[] {
  const spec = input.spec;
  const pos = input.pos;
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s) || !Number.isFinite(pos.u)) {
    return [];
  }
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  if (airDensity <= BEACON_CHIMES_VACUUM_DENSITY) {
    return [];
  }

  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const yaw = Number.isFinite(input.listenerYawRad) ? input.listenerYawRad : 0;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const velS = Number.isFinite(input.velS) ? (input.velS as number) : 0;
  const velU = Number.isFinite(input.velU) ? (input.velU as number) : 0;
  const velH = Number.isFinite(input.velH) ? (input.velH as number) : 0;
  const curH = Number.isFinite(pos.h) ? pos.h : 0;

  const candidates =
    input.candidates !== undefined && input.candidates !== null
      ? input.candidates
      : generateDeterministicBeaconCandidates(spec, pos);

  const resolved: BeaconChimeSourceInput[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!cand?.pos) continue;
    if (!cand.isAxialDock && isPoseInOptionBWindow(spec, cand.pos)) continue;

    const ds =
      circ > 0
        ? deltaPosS(pos, cand.pos, circ)
        : (cand.pos.ts0 - pos.ts0) * 64 + (cand.pos.s - pos.s);
    const du = cand.pos.u - pos.u;
    const dh = (Number.isFinite(cand.pos.h) ? cand.pos.h : curH) - curH;
    const distanceM = Math.hypot(ds, du, dh);
    if (!Number.isFinite(distanceM) || distanceM >= BEACON_CHIMES_MAX_DISTANCE_M) continue;

    // Camera-relative azimuth matching `acousticCueToCaptionDetail`:
    // forward = (cos(yaw), sin(yaw)), right = (-sin(yaw), cos(yaw)).
    const fwd = cosYaw * ds + sinYaw * du;
    const right = -sinYaw * ds + cosYaw * du;
    const azimuthRad = Math.hypot(fwd, right) > 1e-4 ? Math.atan2(right, fwd) : 0;

    // Rate of change of distance: negative when approaching (Doppler pitch rises).
    let radialVelocityMps = 0;
    if (distanceM > 1e-3) {
      const rawRadial = -(velS * ds + velU * du + velH * dh) / distanceM;
      if (Number.isFinite(rawRadial)) {
        radialVelocityMps =
          Math.abs(rawRadial) < 1e-6 ? 0 : Math.max(-120, Math.min(120, rawRadial));
      }
    }

    resolved.push({
      id: cand.id,
      category: cand.category,
      distanceM,
      azimuthRad,
      radialVelocityMps,
      seed: cand.seed,
      strength: cand.strength ?? 1,
    });
  }

  resolved.sort((a, b) => a.distanceM - b.distanceM || (a.id ?? 0) - (b.id ?? 0));
  return resolved.slice(0, BEACON_CHIMES_MAX_SOURCES);
}

/** Maps live RingSpec, pose, velocity, harmonic key & a11y mix into `BeaconChimeParams`. */
export function buildBeaconChimeParams(input: BuildBeaconChimeParamsInput): BeaconChimeParams {
  const spec = input.spec;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= BEACON_CHIMES_VACUUM_DENSITY ? 0 : airDensity;
  const rawRoot = input.baseRootHz;
  const baseRootHz =
    typeof rawRoot === 'number' && Number.isFinite(rawRoot)
      ? Math.max(110, Math.min(440, rawRoot))
      : 220;
  const sources = safeAirDensity <= 0 ? [] : resolveNearbyBeaconChimeSources(input);

  return {
    airDensity: safeAirDensity,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    baseRootHz,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x9e37_79b9),
    sources,
  };
}

/** Resolves live `AudioDirectorBeaconStatus` from `BeaconChimeParams` and active flag. */
export function resolveAudioDirectorBeaconStatus(
  active: boolean,
  params: Readonly<BeaconChimeParams>,
): AudioDirectorBeaconStatus {
  const nearest = params.sources[0];
  return {
    active,
    activeSources: params.airDensity <= BEACON_CHIMES_VACUUM_DENSITY ? 0 : params.sources.length,
    nearestDistanceM:
      params.airDensity > BEACON_CHIMES_VACUUM_DENSITY && nearest
        ? Math.round(nearest.distanceM * 10) / 10
        : null,
    nearestCategory:
      params.airDensity > BEACON_CHIMES_VACUUM_DENSITY && nearest ? nearest.category : null,
    airDensity: params.airDensity,
    baseRootHz: params.baseRootHz,
  };
}
