// Pure, deterministic earned-moment acoustic detector for `?flags=audio-soundscape`
// (`docs/design/25-audio.md`: rare, earned musical stings on discoveries, dawn after a long
// night, and first high-ground view of the arch; `#1401`).

export type EarnedMomentKind = 'discovery' | 'dawn' | 'arch-reveal';

export interface EarnedMomentSample {
  /** Normalized daylight factor in `[0, 1]` (`0` deep shadow/night, `1` full noon). */
  readonly daylight: number;
  /** Height above terrain in metres (`pos.h - groundH`). */
  readonly aglM: number;
  /** Local terrain elevation in metres (`groundH`). */
  readonly groundH: number;
  /** Camera pitch angle in radians (`> 0` looking upward toward the arch). */
  readonly pitchRad: number;
  /** Monotonic wall-clock time in milliseconds. */
  readonly nowMs: number;
}

export interface EarnedMomentTracker {
  /** Accumulated continuous night/shadow duration in milliseconds. */
  nightDurationMs: number;
  /** Timestamp of the previous `evaluateEarnedMoment` call. */
  lastSampleMs: number;
  hasLastSample: boolean;
  /** Last timestamp when a `'dawn'` sting fired (`-Infinity` if never). */
  lastDawnMs: number;
  /** Last timestamp when a `'discovery'` sting fired (`-Infinity` if never). */
  lastDiscoveryMs: number;
  /** Last timestamp when a `'waypoint-lock'` beacon sting fired (`-Infinity` if never). */
  lastBeaconMs: number;
  /** Last timestamp when a transit relay repair sting fired (`-Infinity` if never). */
  lastRelayMs: number;
  /** Last timestamp when a rare M5 builder-alloy excavation strike sting fired (`-Infinity` if never). */
  lastAlloyStrikeMs: number;
  /** Station IDs whose transit relay repair sting already fired on the current ring. */
  readonly repairedStations: Set<string>;
  /** Whether `'arch-reveal'` has already fired on the current ring. */
  archRevealed: boolean;
  /** Whether the first warm M5 shelter hearth arrival sting has fired on the current ring. */
  shelterHearthEarned: boolean;
  /** Whether the first M3 deep cavern / Builders' undercroft descent sting has fired on the current ring. */
  deepCavernEarned: boolean;
  /** Whether the M6 Builders' Gate orbital approach sting has fired on the current ring. */
  systemGateEarned: boolean;
  /** World Experience siteIds whose discovery sting already fired on the current ring. */
  readonly seenExperienceSites: Set<string>;
  /** Timestamp of the last gentle World Experience harmonic breath (`-Infinity` if never). */
  lastHarmonicMs: number;
  /** SiteId of the last World Experience harmonic breath (`null` if none). */
  lastHarmonicSiteId: string | null;
}

export const EXPERIENCE_HARMONIC_COOLDOWN_MS = 22_000;
export const EXPERIENCE_HARMONIC_SWITCH_COOLDOWN_MS = 6_000;
export const EXPERIENCE_HARMONIC_PEAK_GAIN = 0.024;

export interface HarmonicStingParams {
  readonly frequencyHz: number;
  readonly overtoneHz: number;
  readonly gainScale: number;
  readonly pan: number;
}

export const NIGHT_DAYLIGHT_MAX = 0.2;
export const DAWN_DAYLIGHT_MIN = 0.62;
export const NIGHT_MIN_DURATION_MS = 12_000;
export const DAWN_COOLDOWN_MS = 180_000;
export const DISCOVERY_COOLDOWN_MS = 4_000;
export const ARCH_REVEAL_MIN_AGL_M = 120;
export const ARCH_REVEAL_SUMMIT_GROUND_M = 220;
export const ARCH_REVEAL_SUMMIT_MAX_AGL_M = 12;
export const ARCH_REVEAL_MIN_PITCH_RAD = 0.14;
export const ARCH_REVEAL_MIN_DAYLIGHT = 0.35;
export const BEACON_STING_COOLDOWN_MS = 4_000;
export const RELAY_STING_COOLDOWN_MS = 4_000;
export const SHELTER_WARMTH_MIN_ENCLOSURE = 0.55;
export const SHELTER_WARMTH_MIN_HEARTH = 0.45;
export const ALLOY_STRIKE_COOLDOWN_MS = 8_000;
export const DEEP_CAVERN_MIN_ENCLOSURE = 0.72;
export const DEEP_CAVERN_MIN_DEPTH_M = 18;
export const UNDERCROFT_MIN_ENCLOSURE = 0.45;
export const SYSTEM_GATE_MIN_APPROACH = 0.65;

export function createEarnedMomentTracker(): EarnedMomentTracker {
  return {
    nightDurationMs: 0,
    lastSampleMs: 0,
    hasLastSample: false,
    lastDawnMs: Number.NEGATIVE_INFINITY,
    lastDiscoveryMs: Number.NEGATIVE_INFINITY,
    lastBeaconMs: Number.NEGATIVE_INFINITY,
    lastRelayMs: Number.NEGATIVE_INFINITY,
    lastAlloyStrikeMs: Number.NEGATIVE_INFINITY,
    repairedStations: new Set<string>(),
    archRevealed: false,
    shelterHearthEarned: false,
    deepCavernEarned: false,
    systemGateEarned: false,
    seenExperienceSites: new Set<string>(),
    lastHarmonicMs: Number.NEGATIVE_INFINITY,
    lastHarmonicSiteId: null,
  };
}

/**
 * Evaluates live pose & lighting state and returns `'dawn'` or `'arch-reveal'` at most once
 * per earned threshold crossing, or `null` otherwise.
 */
export function evaluateEarnedMoment(
  tracker: EarnedMomentTracker,
  sample: EarnedMomentSample,
): 'dawn' | 'arch-reveal' | null {
  if (
    !tracker ||
    typeof tracker !== 'object' ||
    Array.isArray(tracker) ||
    !sample ||
    typeof sample !== 'object' ||
    Array.isArray(sample)
  ) {
    return null;
  }
  const rawNow = Number.isFinite(sample.nowMs) ? sample.nowMs : tracker.lastSampleMs;
  const now = rawNow === 0 ? 0 : rawNow;
  const dtMs =
    tracker.hasLastSample && now > tracker.lastSampleMs
      ? Math.min(now - tracker.lastSampleMs, 5_000)
      : 0;
  tracker.lastSampleMs = now;
  tracker.hasLastSample = true;

  // Rebase dawn cooldown if the wall clock ever jumps backward so stings never lock out.
  if (Number.isFinite(tracker.lastDawnMs) && now < tracker.lastDawnMs) {
    tracker.lastDawnMs = now - DAWN_COOLDOWN_MS;
  }

  const daylight = Number.isFinite(sample.daylight) ? sample.daylight : 1;
  const aglM = Number.isFinite(sample.aglM) ? sample.aglM : 0;
  const groundH = Number.isFinite(sample.groundH) ? sample.groundH : 0;
  const pitchRad = Number.isFinite(sample.pitchRad) ? sample.pitchRad : 0;

  // 1. Dawn after a sustained night/shadow crossing.
  if (daylight <= NIGHT_DAYLIGHT_MAX) {
    tracker.nightDurationMs += dtMs;
  } else if (daylight >= DAWN_DAYLIGHT_MIN) {
    const earnedNight = tracker.nightDurationMs >= NIGHT_MIN_DURATION_MS;
    tracker.nightDurationMs = 0;
    if (earnedNight && now - tracker.lastDawnMs >= DAWN_COOLDOWN_MS) {
      tracker.lastDawnMs = now;
      return 'dawn';
    }
  }

  // 2. First view of the arch from high ground (either high ascent or standing atop a high ridge)
  //    while looking upward in daylight — fires once per ring.
  if (!tracker.archRevealed && daylight >= ARCH_REVEAL_MIN_DAYLIGHT) {
    const onHighGround =
      aglM >= ARCH_REVEAL_MIN_AGL_M ||
      (groundH >= ARCH_REVEAL_SUMMIT_GROUND_M &&
        aglM >= -1 &&
        aglM <= ARCH_REVEAL_SUMMIT_MAX_AGL_M);
    if (onHighGround && pitchRad >= ARCH_REVEAL_MIN_PITCH_RAD) {
      tracker.archRevealed = true;
      return 'arch-reveal';
    }
  }

  return null;
}

/**
 * Guards `'discovery'` sting playback with a short cooldown so rapid multi-landmark spawns
 * do not stack overlapping harmonic blooms.
 */
export function claimDiscoveryMoment(tracker: EarnedMomentTracker, nowMs: number): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  const now = Number.isFinite(nowMs) ? (nowMs === 0 ? 0 : nowMs) : 0;
  if (Number.isFinite(tracker.lastDiscoveryMs) && now < tracker.lastDiscoveryMs) {
    tracker.lastDiscoveryMs = now - DISCOVERY_COOLDOWN_MS;
  }
  if (now - tracker.lastDiscoveryMs < DISCOVERY_COOLDOWN_MS) return false;
  tracker.lastDiscoveryMs = now;
  return true;
}

/**
 * Guards M5 shelter respawn beacon deployment (`arcward:gear-beacon-deployed`) `'waypoint-lock'`
 * sting playback with a 4 s cooldown and backward-clock rebase.
 */
export function claimBeaconDeployMoment(
  tracker: EarnedMomentTracker,
  active: boolean,
  nowMs: number,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker) || !active) return false;
  const now = Number.isFinite(nowMs) ? (nowMs === 0 ? 0 : nowMs) : 0;
  if (Number.isFinite(tracker.lastBeaconMs) && now < tracker.lastBeaconMs) {
    tracker.lastBeaconMs = now - BEACON_STING_COOLDOWN_MS;
  }
  if (now - tracker.lastBeaconMs < BEACON_STING_COOLDOWN_MS) return false;
  tracker.lastBeaconMs = now;
  return true;
}

/**
 * Guards M4/M5 transit relay repair completion (`arcward:transit-relay-repaired` `'online'`)
 * `'discovery'` sting playback once per station with a 4 s cooldown.
 */
export function claimRelayRepairMoment(
  tracker: EarnedMomentTracker,
  stationId: string | null | undefined,
  status: string | null | undefined,
  nowMs: number,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  if (status !== 'online') return false;
  const key = typeof stationId === 'string' && stationId.trim().length > 0 ? stationId.trim() : '';
  if (key.length > 0 && tracker.repairedStations.has(key)) return false;
  const now = Number.isFinite(nowMs) ? (nowMs === 0 ? 0 : nowMs) : 0;
  if (Number.isFinite(tracker.lastRelayMs) && now < tracker.lastRelayMs) {
    tracker.lastRelayMs = now - RELAY_STING_COOLDOWN_MS;
  }
  if (now - tracker.lastRelayMs < RELAY_STING_COOLDOWN_MS) return false;
  tracker.lastRelayMs = now;
  if (key.length > 0) tracker.repairedStations.add(key);
  return true;
}

/**
 * Claims the once-per-ring `'arch-reveal'` grand chord when M6 craft flight crosses orbital
 * handoff (`arcward:craft-flight-envelope` `orbitalHandoffReady === true`).
 */
export function claimOrbitalHandoffMoment(
  tracker: EarnedMomentTracker,
  orbitalHandoffReady: boolean,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  if (!orbitalHandoffReady || tracker.archRevealed) return false;
  tracker.archRevealed = true;
  return true;
}

/**
 * Claims the once-per-ring warm M5 shelter hearth arrival sting (`arcward:building-enclosure`).
 */
export function claimShelterWarmthMoment(
  tracker: EarnedMomentTracker,
  enclosure: number,
  hearthWarmth: number,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  if (tracker.shelterHearthEarned) return false;
  const enc = Number.isFinite(enclosure) ? enclosure : 0;
  const warmth = Number.isFinite(hearthWarmth) ? hearthWarmth : 0;
  if (enc < SHELTER_WARMTH_MIN_ENCLOSURE || warmth < SHELTER_WARMTH_MIN_HEARTH) return false;
  tracker.shelterHearthEarned = true;
  return true;
}

/**
 * Guards rare M5 builder-alloy excavation strike (`arcward:dig-salvage-yield`) `'discovery'`
 * stings with an 8 s cooldown and backward-clock rebase.
 */
export function claimBuilderAlloyDiscoveryMoment(
  tracker: EarnedMomentTracker,
  stratum: string | null | undefined,
  builderAlloyYield: number,
  nowMs: number,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  const token = typeof stratum === 'string' ? stratum.trim().toLowerCase() : '';
  const hasAlloy =
    token === 'builder-alloy' ||
    token === 'builderalloy' ||
    (Number.isFinite(builderAlloyYield) && builderAlloyYield > 0);
  if (!hasAlloy) return false;
  const now = Number.isFinite(nowMs) ? (nowMs === 0 ? 0 : nowMs) : 0;
  if (Number.isFinite(tracker.lastAlloyStrikeMs) && now < tracker.lastAlloyStrikeMs) {
    tracker.lastAlloyStrikeMs = now - ALLOY_STRIKE_COOLDOWN_MS;
  }
  if (now - tracker.lastAlloyStrikeMs < ALLOY_STRIKE_COOLDOWN_MS) return false;
  tracker.lastAlloyStrikeMs = now;
  return true;
}

/**
 * Claims the once-per-ring M3 deep subterranean cavern / Builders' undercroft descent sting
 * (`arcward:underground-cave-acoustics` / `arcward:caves-hud`).
 */
export function claimDeepCavernMoment(
  tracker: EarnedMomentTracker,
  enclosure: number,
  depthBelowM: number,
  caveKind?: string | null,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  if (tracker.deepCavernEarned) return false;
  const enc = Number.isFinite(enclosure) ? enclosure : 0;
  const depth = Number.isFinite(depthBelowM) ? depthBelowM : 0;
  const isUndercroft = caveKind === 'undercroft' && enc >= UNDERCROFT_MIN_ENCLOSURE;
  const isDeepCave = enc >= DEEP_CAVERN_MIN_ENCLOSURE && depth >= DEEP_CAVERN_MIN_DEPTH_M;
  if (!isUndercroft && !isDeepCave) return false;
  tracker.deepCavernEarned = true;
  return true;
}

/**
 * Claims the once-per-ring M6 Builders' Gate orbital approach grand chord
 * (`arcward:system-space-render` matching live `SystemSpaceRenderSnapshot`).
 */
export function claimSystemSpaceGateMoment(
  tracker: EarnedMomentTracker,
  active: boolean,
  plumeClimbPhase: string | null | undefined,
  gateApproach01: number,
  orbitalHandoffReady: boolean,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  if (!active || tracker.systemGateEarned) return false;
  const approach = Number.isFinite(gateApproach01) ? gateApproach01 : 0;
  const reachedGate =
    plumeClimbPhase === 'gate-approach' ||
    approach >= SYSTEM_GATE_MIN_APPROACH ||
    orbitalHandoffReady === true;
  if (!reachedGate) return false;
  tracker.systemGateEarned = true;
  return true;
}

/**
 * Claims at most one restrained `'discovery'` sting per unique Wave 40 World Experience site
 * on the active ring (`#6475`), honoring `DISCOVERY_COOLDOWN_MS`.
 */
export function claimWorldExperienceMoment(
  tracker: EarnedMomentTracker,
  siteId: string | null | undefined,
  nowMs: number,
): boolean {
  if (!tracker || typeof tracker !== 'object' || Array.isArray(tracker)) return false;
  const cleanId = typeof siteId === 'string' ? siteId.trim() : '';
  if (!cleanId || tracker.seenExperienceSites.has(cleanId)) return false;
  if (!claimDiscoveryMoment(tracker, nowMs)) return false;
  tracker.seenExperienceSites.add(cleanId);
  return true;
}

/**
 * Validates and rate-limits incoming `arcward:experience-harmonic` payloads into whisper-quiet
 * dual-sine breath parameters (`<= 0.024` linear gainScale, cooldown-gated, #6475).
 */
export function evaluateHarmonicStingParams(
  tracker: EarnedMomentTracker,
  rawDetail: unknown,
  nowMs: number,
): HarmonicStingParams | null {
  if (
    !tracker ||
    typeof tracker !== 'object' ||
    Array.isArray(tracker) ||
    !rawDetail ||
    typeof rawDetail !== 'object' ||
    Array.isArray(rawDetail)
  ) {
    return null;
  }
  const rec = rawDetail as Record<string, unknown>;
  if ((Object.hasOwn(rec, 'active') ? rec.active : undefined) !== true) return null;
  const rawGain = Object.hasOwn(rec, 'gain') ? rec.gain : undefined;
  const rawFreq = Object.hasOwn(rec, 'fundamentalHz') ? rec.fundamentalHz : undefined;
  const rawRatio = Object.hasOwn(rec, 'overtoneRatio') ? rec.overtoneRatio : undefined;
  const rawBearing = Object.hasOwn(rec, 'bearingRad') ? rec.bearingRad : 0;
  const rawSiteId = Object.hasOwn(rec, 'siteId') ? rec.siteId : undefined;
  if (
    typeof rawGain !== 'number' ||
    !Number.isFinite(rawGain) ||
    rawGain <= 0.08 ||
    typeof rawFreq !== 'number' ||
    !Number.isFinite(rawFreq) ||
    rawFreq < 40 ||
    rawFreq > 260 ||
    typeof rawRatio !== 'number' ||
    !Number.isFinite(rawRatio) ||
    rawRatio < 1 ||
    rawRatio > 2.5
  ) {
    return null;
  }
  const siteId = typeof rawSiteId === 'string' && rawSiteId.trim() ? rawSiteId.trim() : null;
  const now = Number.isFinite(nowMs) ? nowMs : 0;
  if (Number.isFinite(tracker.lastHarmonicMs) && now < tracker.lastHarmonicMs) {
    tracker.lastHarmonicMs = now - EXPERIENCE_HARMONIC_COOLDOWN_MS;
  }
  const minGap =
    siteId !== null && tracker.lastHarmonicSiteId === siteId
      ? EXPERIENCE_HARMONIC_COOLDOWN_MS
      : EXPERIENCE_HARMONIC_SWITCH_COOLDOWN_MS;
  if (now - tracker.lastHarmonicMs < minGap) return null;

  tracker.lastHarmonicMs = now;
  tracker.lastHarmonicSiteId = siteId;
  const gain01 = Math.max(0, Math.min(1, rawGain));
  const bearing = typeof rawBearing === 'number' && Number.isFinite(rawBearing) ? rawBearing : 0;
  const pan = Math.max(-0.8, Math.min(0.8, Math.sin(bearing)));
  return {
    frequencyHz: rawFreq,
    overtoneHz: Math.max(60, Math.min(520, rawFreq * rawRatio)),
    gainScale: EXPERIENCE_HARMONIC_PEAK_GAIN * gain01,
    pan,
  };
}
