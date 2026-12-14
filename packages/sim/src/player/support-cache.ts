// Stationary grounded support cache (`#6088`): skips redundant per-tick `ground.sweepCapsule`
// probes when a grounded capsule stands still under unchanged ground, physics, water, and
// environment conditions, while invalidating on the first tick of any pose or world mutation.
import type { CapsuleHit, Ground, RingPos } from '@arcward/core';
import { isImmutableGround } from './geom.ts';

/** Structural view of `CapsuleState` fields read by the stationary support cache. */
export interface CachedSupportCapsule {
  readonly origin: RingPos;
  localS: number;
  localU: number;
  localH: number;
  velS: number;
  velU: number;
  velH: number;
  grounded: boolean;
  onSteepSlope: boolean;
  readonly groundNormal: [number, number, number];
  readonly rebaseCount: number;
}

/** Static capsule-math callbacks passed from `capsule.ts` with zero per-tick allocations. */
export interface StationaryCapsuleOps<TState extends CachedSupportCapsule> {
  readonly localToRingPos: (
    origin: Readonly<RingPos>,
    s: number,
    u: number,
    h: number,
    circumferenceM: number,
    out: RingPos,
  ) => RingPos;
  readonly ringPosToLocal: (
    origin: Readonly<RingPos>,
    pos: RingPos,
    circumferenceM: number,
    out: [number, number, number],
  ) => [number, number, number];
  readonly trySetWalkableGround: (state: TState, hit: CapsuleHit | null | undefined) => boolean;
  readonly isFiniteRingPos: (pos: RingPos | null | undefined) => boolean;
  readonly maybeRebase: (state: TState, circumferenceM: number) => void;
  readonly groundProbeM: number;
  readonly skinWidthM: number;
  readonly capsuleRadiusM: number;
  readonly capsuleHeightM: number;
}

interface GroundedSupportEntry {
  valid: boolean;
  safetyClean: boolean;
  ground: Ground | null;
  heightFn: Ground['heightAt'] | null;
  sweepFn: Ground['sweepCapsule'] | null;
  immutableGround: boolean;
  groundHeightM: number;
  circumferenceM: number;
  gravityG: number;
  spinRadiusM: number;
  spinOmegaRadS: number;
  originTs0: number;
  originS: number;
  originU: number;
  originH: number;
  localS: number;
  localU: number;
  localH: number;
  onSteepSlope: boolean;
  normalS: number;
  normalU: number;
  normalH: number;
  envWalkRecovery: unknown;
  envCustomGround: Ground | null;
  envGround: Ground | null;
  envGravityG: number;
  envOmegaRadS: number;
  envRadiusM: number;
  envSpinMps: number;
  envDtS: number;
  envWaterKind: string;
  envWaterMode: string;
  envWaterDepthM: number;
  envWaterSurfaceM: number;
  envFlagsSig: number;
}

const groundedSupportCache = new WeakMap<CachedSupportCapsule, GroundedSupportEntry>();

function sameFloat(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function safeGroundHeightAt(ground: Ground, pos: Readonly<RingPos>): number {
  try {
    return ground.heightAt(pos.ts0, pos.s, pos.u);
  } catch {
    return Number.NaN;
  }
}

function getOrCreateEntry(state: CachedSupportCapsule): GroundedSupportEntry {
  let entry = groundedSupportCache.get(state);
  if (!entry) {
    entry = {
      valid: false,
      safetyClean: false,
      ground: null,
      heightFn: null,
      sweepFn: null,
      immutableGround: false,
      groundHeightM: Number.NaN,
      circumferenceM: 0,
      gravityG: Number.NaN,
      spinRadiusM: Number.NaN,
      spinOmegaRadS: Number.NaN,
      originTs0: 0,
      originS: 0,
      originU: 0,
      originH: 0,
      localS: 0,
      localU: 0,
      localH: 0,
      onSteepSlope: false,
      normalS: 0,
      normalU: 0,
      normalH: 1,
      envWalkRecovery: null,
      envCustomGround: null,
      envGround: null,
      envGravityG: Number.NaN,
      envOmegaRadS: Number.NaN,
      envRadiusM: Number.NaN,
      envSpinMps: Number.NaN,
      envDtS: Number.NaN,
      envWaterKind: '',
      envWaterMode: '',
      envWaterDepthM: Number.NaN,
      envWaterSurfaceM: Number.NaN,
      envFlagsSig: -1,
    };
    groundedSupportCache.set(state, entry);
  }
  return entry;
}

/** Clears cached stationary grounded support and safety state for `state` without allocating. */
export function invalidateCapsuleSupportCache(
  state: CachedSupportCapsule | null | undefined,
): void {
  if (!state) return;
  const entry = groundedSupportCache.get(state);
  if (entry) {
    entry.valid = false;
    entry.safetyClean = false;
  }
}

function computeRelevantFlagsSig(flags: ReadonlySet<string> | undefined): number {
  if (!flags) return 0;
  return (
    (flags.size << 8) |
    (flags.has('digging') ? 1 : 0) |
    (flags.has('building') ? 2 : 0) |
    (flags.has('water') ? 4 : 0) |
    (flags.has('no-sim-water') ? 8 : 0) |
    (flags.has('pump-basin') ? 16 : 0) |
    (flags.has('traversal-feel') ? 32 : 0) |
    (flags.has('reduced-motion') ? 64 : 0)
  );
}

/**
 * Synchronizes world/water/environment revision keys for `state` in `player/system.ts` and
 * returns `true` when stationary support caching is permitted (`walkRecovery === null`).
 */
export function syncSystemSupportCacheEnv(
  state: CachedSupportCapsule,
  ground: Ground,
  customGround: Ground | null,
  walkRecovery: unknown,
  gravityG: number,
  spinRadiusM: number,
  spinOmegaRadS: number,
  spinMps: number,
  dtS: number,
  waterKind: string,
  waterMode: string,
  waterDepthM: number,
  waterSurfaceM: number,
  flags: ReadonlySet<string> | undefined,
): boolean {
  const allowSupportCache = walkRecovery === null;
  const flagsSig = computeRelevantFlagsSig(flags);
  const entry = getOrCreateEntry(state);
  const envChanged =
    !allowSupportCache ||
    entry.envWalkRecovery !== walkRecovery ||
    entry.envCustomGround !== customGround ||
    entry.envGround !== ground ||
    !sameFloat(entry.envGravityG, gravityG) ||
    !sameFloat(entry.envOmegaRadS, spinOmegaRadS) ||
    !sameFloat(entry.envRadiusM, spinRadiusM) ||
    !sameFloat(entry.envSpinMps, spinMps) ||
    !sameFloat(entry.envDtS, dtS) ||
    entry.envWaterKind !== waterKind ||
    entry.envWaterMode !== waterMode ||
    !sameFloat(entry.envWaterDepthM, waterDepthM) ||
    !sameFloat(entry.envWaterSurfaceM, waterSurfaceM) ||
    entry.envFlagsSig !== flagsSig;

  if (envChanged) {
    entry.valid = false;
    entry.safetyClean = false;
    entry.envWalkRecovery = walkRecovery;
    entry.envCustomGround = customGround;
    entry.envGround = ground;
    entry.envGravityG = gravityG;
    entry.envOmegaRadS = spinOmegaRadS;
    entry.envRadiusM = spinRadiusM;
    entry.envSpinMps = spinMps;
    entry.envDtS = dtS;
    entry.envWaterKind = waterKind;
    entry.envWaterMode = waterMode;
    entry.envWaterDepthM = waterDepthM;
    entry.envWaterSurfaceM = waterSurfaceM;
    entry.envFlagsSig = flagsSig;
  }
  return allowSupportCache;
}

/** True when `enforceWalkUnderTerrainSafety` can be skipped safely on an immutable cache hit. */
export function canSkipSafetyOnSupportCacheHit(
  state: CachedSupportCapsule,
  ground: Ground,
  allowSupportCache: boolean,
  customGround: Ground | null,
): boolean {
  if (!allowSupportCache || customGround !== null || !isImmutableGround(ground)) return false;
  return groundedSupportCache.get(state)?.safetyClean === true;
}

/** Updates `safetyClean` after `enforceWalkUnderTerrainSafety` runs. */
export function recordSafetyAfterSupportStep(
  state: CachedSupportCapsule,
  ground: Ground,
  allowSupportCache: boolean,
  customGround: Ground | null,
  recovered: boolean,
): void {
  const entry = getOrCreateEntry(state);
  entry.safetyClean =
    !recovered && allowSupportCache && customGround === null && isImmutableGround(ground);
}

/**
 * Resolves one stationary grounded tick (`state.grounded && !jumpPressed && wishS === 0 && wishU === 0`).
 * Returns `'hit'` when resolved from cache, `'settled'` when verified cleanly via `sweepCapsule`,
 * or `'lost'` when support vanished/steepened (caller falls through to slide/gravity).
 */
export function stepStationaryGrounded<TState extends CachedSupportCapsule>(
  state: TState,
  ground: Ground,
  circumferenceM: number,
  gravityG: number,
  spinRadiusM: number,
  spinOmegaRadS: number,
  allowSupportCache: boolean,
  scratchFrom: RingPos,
  scratchTo: RingPos,
  scratchHitLocal: [number, number, number],
  ops: StationaryCapsuleOps<TState>,
): 'hit' | 'settled' | 'lost' {
  const origin = state.origin;
  const normal = state.groundNormal;
  const entry = allowSupportCache ? groundedSupportCache.get(state) : undefined;

  if (
    entry?.valid &&
    entry.ground === ground &&
    entry.heightFn === ground.heightAt &&
    entry.sweepFn === ground.sweepCapsule &&
    entry.circumferenceM === circumferenceM &&
    sameFloat(entry.gravityG, gravityG) &&
    sameFloat(entry.spinRadiusM, spinRadiusM) &&
    sameFloat(entry.spinOmegaRadS, spinOmegaRadS) &&
    entry.originTs0 === origin.ts0 &&
    entry.originS === origin.s &&
    entry.originU === origin.u &&
    entry.originH === origin.h &&
    entry.localS === state.localS &&
    entry.localU === state.localU &&
    entry.localH === state.localH &&
    entry.onSteepSlope === state.onSteepSlope &&
    entry.normalS === normal[0] &&
    entry.normalU === normal[1] &&
    entry.normalH === normal[2]
  ) {
    if (entry.immutableGround && isImmutableGround(ground)) {
      state.velS = 0;
      state.velU = 0;
      state.velH = 0;
      return 'hit';
    }
    ops.localToRingPos(
      origin,
      state.localS,
      state.localU,
      state.localH,
      circumferenceM,
      scratchFrom,
    );
    if (sameFloat(safeGroundHeightAt(ground, scratchFrom), entry.groundHeightM)) {
      state.velS = 0;
      state.velU = 0;
      state.velH = 0;
      return 'hit';
    }
    entry.valid = false;
  } else if (!allowSupportCache) {
    invalidateCapsuleSupportCache(state);
  }

  state.velS = 0;
  state.velU = 0;
  state.velH = 0;
  const preOriginTs0 = origin.ts0;
  const preOriginS = origin.s;
  const preOriginU = origin.u;
  const preOriginH = origin.h;
  const preLocalS = state.localS;
  const preLocalU = state.localU;
  const preLocalH = state.localH;
  const preRebase = state.rebaseCount;

  ops.localToRingPos(origin, state.localS, state.localU, state.localH, circumferenceM, scratchFrom);
  ops.localToRingPos(
    origin,
    state.localS,
    state.localU,
    state.localH - ops.groundProbeM,
    circumferenceM,
    scratchTo,
  );
  const probe = ground.sweepCapsule(scratchFrom, scratchTo, ops.capsuleRadiusM, ops.capsuleHeightM);
  if (ops.trySetWalkableGround(state, probe)) {
    ops.ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
    const dh = scratchHitLocal[2] - state.localH;
    if (Math.abs(dh) > ops.skinWidthM * 2) {
      state.localH = scratchHitLocal[2] + ops.skinWidthM;
    }
    ops.maybeRebase(state, circumferenceM);
    if (
      allowSupportCache &&
      state.rebaseCount === preRebase &&
      state.localS === preLocalS &&
      state.localU === preLocalU &&
      state.localH === preLocalH &&
      origin.ts0 === preOriginTs0 &&
      origin.s === preOriginS &&
      origin.u === preOriginU &&
      origin.h === preOriginH
    ) {
      const immutable = isImmutableGround(ground);
      const target = getOrCreateEntry(state);
      target.valid = true;
      target.ground = ground;
      target.heightFn = ground.heightAt;
      target.sweepFn = ground.sweepCapsule;
      target.immutableGround = immutable;
      target.groundHeightM = immutable ? Number.NaN : safeGroundHeightAt(ground, scratchFrom);
      target.circumferenceM = circumferenceM;
      target.gravityG = gravityG;
      target.spinRadiusM = spinRadiusM;
      target.spinOmegaRadS = spinOmegaRadS;
      target.originTs0 = origin.ts0;
      target.originS = origin.s;
      target.originU = origin.u;
      target.originH = origin.h;
      target.localS = state.localS;
      target.localU = state.localU;
      target.localH = state.localH;
      target.onSteepSlope = state.onSteepSlope;
      target.normalS = normal[0];
      target.normalU = normal[1];
      target.normalH = normal[2];
    } else if (entry) {
      entry.valid = false;
    }
    return 'settled';
  }

  invalidateCapsuleSupportCache(state);
  if (probe && ops.isFiniteRingPos(probe.pos)) {
    ops.ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
    if (scratchHitLocal[2] > state.localH + ops.skinWidthM * 2) {
      state.localH = scratchHitLocal[2] + ops.skinWidthM;
    }
  }
  state.grounded = false;
  return 'lost';
}
