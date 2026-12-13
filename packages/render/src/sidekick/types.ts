// Pure CPU types, quality-tier budgets, smooth flight->landing state tracking, and
// camera-relative seam placement for `?flags=sidekick` SK4 Survey Drone rendering (#4870).
import {
  absS,
  deltaPosS,
  floorMod,
  isSidekickRenderWork,
  MAX_RENDER_SIDEKICKS,
  PASS_ORDER,
  type Quality,
  type QualityPreset,
  qualityPresetFromLegacy,
  type RingPos,
  type RingSpec,
  type SidekickId,
  type SidekickRenderState,
  type SidekickRenderUpdate,
  TILE_BASE_M,
} from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

export const SIDEKICK_FLAG = 'sidekick';

/** Draw before `sceneCopy` (270) so the opaque drone & effects appear in reflections and resolve/TAA. */
export const SIDEKICK_PASS_ORDER = PASS_ORDER.trees + 15; // 235

export const SIDEKICK_MAX_DRONES = MAX_RENDER_SIDEKICKS;
export const SIDEKICK_MODEL_SUBMESHES = 3;
export const SIDEKICK_MAX_MODEL_INSTANCES = SIDEKICK_MAX_DRONES * SIDEKICK_MODEL_SUBMESHES;

export const SIDEKICK_EFFECT_MAX_SPARKS = 32;
export const SIDEKICK_EFFECT_MAX_DUST = 24;
/** 1 agent badge + 1 thruster/beacon + 1 work collar + 32 sparks + 24 dust = 59 (aligned 60). */
export const SIDEKICK_EFFECT_MAX_PER_DRONE = 60;
export const SIDEKICK_EFFECT_MAX_INSTANCES = SIDEKICK_MAX_DRONES * SIDEKICK_EFFECT_MAX_PER_DRONE;

export const SIDEKICK_EFFECT_UNIFORM_FLOATS = 16; // 4 x vec4<f32> = 64 B
export const SIDEKICK_EFFECT_UNIFORM_BYTES = SIDEKICK_EFFECT_UNIFORM_FLOATS * 4;
export const SIDEKICK_EFFECT_INSTANCE_FLOATS = 12; // 3 x vec4<f32> = 48 B
export const SIDEKICK_EFFECT_STORAGE_FLOATS =
  SIDEKICK_EFFECT_MAX_INSTANCES * SIDEKICK_EFFECT_INSTANCE_FLOATS;
export const SIDEKICK_EFFECT_STORAGE_BYTES = SIDEKICK_EFFECT_STORAGE_FLOATS * 4;

/** Hue-preserving HDR ceiling for sparks, thrusters, and AI Agent Holo-Badge. */
export const SIDEKICK_HDR_CAP = 2.4;

/** Accessible pulse rate for beacon/badge oscillation (WCAG 2.2 SC 2.3.1: <= 0.35 Hz). */
export const SIDEKICK_PULSE_HZ = 0.3;

/** O'Neill Option B glass-bay seam safety margin (fraction of circumference). */
export const SIDEKICK_ONEILL_SEAM_MARGIN = 0.015;

export const SIDEKICK_EFFECT_KIND = {
  agentBadge: 0,
  thruster: 1,
  workCollar: 2,
  spark: 3,
  dust: 4,
  surveyWave: 5,
} as const;

export interface SidekickTierBudget {
  readonly maxSparksPerDrone: number;
  readonly maxDustPerDrone: number;
  readonly allowScanPulse: boolean;
  readonly allowShadows: boolean;
  readonly maxDistM: number;
  readonly fadeStartM: number;
}

export const SIDEKICK_TIER_BUDGETS: Readonly<Record<QualityPreset, SidekickTierBudget>> = {
  low: {
    maxSparksPerDrone: 6,
    maxDustPerDrone: 4,
    allowScanPulse: false,
    allowShadows: false,
    maxDistM: 180,
    fadeStartM: 135,
  },
  medium: {
    maxSparksPerDrone: 14,
    maxDustPerDrone: 10,
    allowScanPulse: true,
    allowShadows: true,
    maxDistM: 280,
    fadeStartM: 220,
  },
  high: {
    maxSparksPerDrone: 24,
    maxDustPerDrone: 16,
    allowScanPulse: true,
    allowShadows: true,
    maxDistM: 360,
    fadeStartM: 280,
  },
  ultra: {
    maxSparksPerDrone: 32,
    maxDustPerDrone: 24,
    allowScanPulse: true,
    allowShadows: true,
    maxDistM: 420,
    fadeStartM: 340,
  },
};

export function resolveSidekickQualityPreset(
  quality: Quality | QualityPreset | undefined,
): QualityPreset {
  if (quality === 'low' || quality === 'medium' || quality === 'high' || quality === 'ultra') {
    return quality;
  }
  return qualityPresetFromLegacy(quality === 'low' ? 'low' : 'high');
}

export function getSidekickTierBudget(quality: Quality | QualityPreset): SidekickTierBudget {
  return SIDEKICK_TIER_BUDGETS[resolveSidekickQualityPreset(quality)];
}

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;
const TWO_PI = Math.PI * 2;

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : Math.min(v, 1);
}

export function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

export function hash01(seed: number): number {
  let x = (seed | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function wrapAngleRad(a: number): number {
  if (!Number.isFinite(a)) return 0;
  const wrapped = floorMod(a + Math.PI, TWO_PI) - Math.PI;
  return wrapped === -Math.PI ? Math.PI : wrapped;
}

/** Smooth angular step along the shortest arc around `[-pi, pi]`. */
function lerpAngleRad(from: number, to: number, alpha: number): number {
  const diff = wrapAngleRad(to - from);
  return wrapAngleRad(from + diff * clamp01(alpha));
}

/** Shortest signed circumferential delta `to - from` across the `s = 0` ring seam. */
export function safeSidekickDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!from || !to || !Number.isFinite(circM) || circM <= 0) return 0;
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const tilesPerRing = circM / TILE_BASE_M;
  const wrapS = (p: Readonly<RingPos>): number => {
    const ts0 = Number.isFinite(p.ts0) ? Math.trunc(p.ts0) : 0;
    const tilePart = Number.isInteger(tilesPerRing)
      ? floorMod(ts0, tilesPerRing) * TILE_BASE_M
      : floorMod(ts0, circM) * TILE_BASE_M;
    const rawS = Number.isFinite(p.s) ? floorMod(p.s, circM) : 0;
    return floorMod(tilePart + rawS, circM);
  };
  let d = floorMod(wrapS(to) - wrapS(from), circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

/** `true` when `pos` falls inside an O'Neill Option B glass window strip. */
export function isSidekickPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
): boolean {
  if (!ring || typeof ring !== 'object') return false;
  const explicitPairs = windowBandPairCount(ring);
  const pairs =
    explicitPairs > 0
      ? explicitPairs
      : ring.ends === 'caps' &&
          ring.generator === 'oneill-banded-v1' &&
          (ring.bands === undefined || !Number.isFinite(ring.bands))
        ? 3
        : 0;
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const rawS = absS(pos);
  if (!Number.isFinite(rawS)) return false;
  const effectiveRing = explicitPairs > 0 ? ring : DEFAULT_BANDED_STRIP;
  const uNorm = floorMod(rawS, circ) / circ;
  return (
    isOneillWindowStrip(effectiveRing, uNorm) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm - SIDEKICK_ONEILL_SEAM_MARGIN, 1)) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm + SIDEKICK_ONEILL_SEAM_MARGIN, 1))
  );
}

export interface SidekickTrack {
  state: SidekickRenderState;
  readonly seed01: number;
  readonly seedU32: number;
  yawRad: number;
  /** `0` = flying (`mode: 'fly'`), `1` = landed (`mode: 'walk'`). */
  landBlend: number;
  /** Elapsed time since last landing touchdown for suspension dip (s). */
  touchdownTimerS: number;
  /** Active work fade in `[0, 1]` for dig sparks/dust or survey sweep. */
  workRamp: number;
  /** Last non-idle work kind used during fade-out tail. */
  lastActiveWork: 'none' | 'dig' | 'survey';
}

export interface SidekickPackResult {
  readonly droneCount: number;
  readonly modelInstances: number;
  readonly effectInstances: number;
  readonly sparkCount: number;
  readonly dustCount: number;
  readonly badgeCount: number;
}

function isValidPose(pose: SidekickRenderState['pose'] | undefined): boolean {
  if (!pose?.pos || !pose.look) return false;
  return (
    Number.isFinite(pose.pos.ts0) &&
    Number.isFinite(pose.pos.s) &&
    Number.isFinite(pose.pos.u) &&
    Number.isFinite(pose.pos.h) &&
    Number.isFinite(pose.look.yaw)
  );
}

/** Applies an additive `SidekickRenderUpdate` cleanly to a bounded `Map<SidekickId, SidekickTrack>`. */
export function applySidekickTrackUpdate(
  tracks: Map<SidekickId, SidekickTrack>,
  update: SidekickRenderUpdate,
): void {
  if (update.state === null) {
    if (update.sidekick !== undefined) {
      tracks.delete(update.sidekick);
    } else {
      tracks.clear();
    }
    return;
  }
  const s = update.state;
  if (!s.sidekick || !isValidPose(s.pose)) return;
  const work = isSidekickRenderWork(s.work) ? s.work : 'idle';
  const normalized: SidekickRenderState = {
    sidekick: s.sidekick,
    pose: s.pose,
    mode: s.mode === 'walk' ? 'walk' : 'fly',
    work,
    status: s.status,
    workPos: s.workPos,
    reducedMotion: s.reducedMotion,
  };
  const existing = tracks.get(normalized.sidekick);
  if (existing) {
    if (existing.state.mode === 'fly' && normalized.mode === 'walk') {
      existing.touchdownTimerS = 0;
    }
    existing.state = normalized;
    return;
  }
  if (tracks.size >= SIDEKICK_MAX_DRONES) {
    const oldestKey = tracks.keys().next().value;
    if (oldestKey !== undefined) tracks.delete(oldestKey);
  }
  const seedU32 = hashId(normalized.sidekick);
  tracks.set(normalized.sidekick, {
    state: normalized,
    seed01: ((seedU32 & 0xffff) / 0xffff) * 0.99,
    seedU32,
    yawRad: wrapAngleRad(normalized.pose.look.yaw),
    landBlend: normalized.mode === 'walk' ? 1 : 0,
    touchdownTimerS: normalized.mode === 'walk' ? 1 : 0,
    workRamp: normalized.work === 'dig' || normalized.work === 'survey' ? 1 : 0,
    lastActiveWork:
      normalized.work === 'dig' ? 'dig' : normalized.work === 'survey' ? 'survey' : 'none',
  });
}

/** Advances flight<->landing blend, touchdown spring, and work effect ramps in-place (0 alloc). */
export function stepSidekickTracks(
  tracks: Map<SidekickId, SidekickTrack>,
  dtS: number,
  globalReducedMotion: boolean,
): void {
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 0.25) : 0;
  for (const track of tracks.values()) {
    const { state } = track;
    const reduced = globalReducedMotion || state.reducedMotion === true;
    const targetLand = state.mode === 'walk' ? 1 : 0;
    const targetYaw = wrapAngleRad(state.pose.look.yaw);
    const activeWork =
      state.work === 'dig' ? 'dig' : state.work === 'survey' ? 'survey' : ('none' as const);
    if (activeWork !== 'none') track.lastActiveWork = activeWork;
    const targetWork = activeWork === 'none' ? 0 : 1;

    if (reduced || safeDt === 0) {
      track.landBlend = targetLand;
      track.yawRad = targetYaw;
      track.touchdownTimerS = 1;
      track.workRamp = targetWork;
      if (activeWork === 'none') track.lastActiveWork = 'none';
      continue;
    }

    const landRate = safeDt / 0.32;
    if (track.landBlend < targetLand) {
      track.landBlend = Math.min(targetLand, track.landBlend + landRate);
    } else if (track.landBlend > targetLand) {
      track.landBlend = Math.max(targetLand, track.landBlend - landRate);
    }
    if (state.mode === 'walk') {
      track.touchdownTimerS = Math.min(2, track.touchdownTimerS + safeDt);
    } else {
      track.touchdownTimerS = 0;
    }

    track.yawRad = lerpAngleRad(track.yawRad, targetYaw, 1 - Math.exp(-safeDt * 10));

    const rampStep = targetWork > track.workRamp ? safeDt / 0.16 : -(safeDt / 0.24);
    track.workRamp = clamp01(track.workRamp + rampStep);
    if (track.workRamp <= 0.001 && activeWork === 'none') {
      track.lastActiveWork = 'none';
    }
  }
}
