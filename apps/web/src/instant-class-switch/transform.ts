// Pure coordinate, elevation, day-phase, and URL transforms for in-place ring class switching (#179).
import {
  floorMod,
  fromAbsS,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { addressFromView, tAt, timeForT } from '../world.ts';

export interface HotSwapTransformInput {
  readonly oldSpec: RingSpec;
  readonly newSpec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly lastTimeS: number;
  readonly mode: 'walk' | 'fly';
  readonly oldGroundH: number;
  readonly newGroundH: number;
}

export interface HotSwapTransformResult {
  readonly spawn: RingPos;
  readonly look: [number, number];
  readonly altM?: number;
  readonly timeS: number;
  readonly dayFraction: number;
}

function finiteOr(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return v === 0 ? 0 : v;
}

/**
 * Projects `pos` onto `newSpec` preserving fractional ring arc `[0, 1)` and clamping cross-ring `u`
 * within `[-newSpec.widthM * 0.48, +newSpec.widthM * 0.48]`.
 */
export function projectRingSpawn(oldSpec: RingSpec, newSpec: RingSpec, pos: RingPos): RingPos {
  const oldCircumference =
    oldSpec && Number.isFinite(oldSpec.circumferenceM) && oldSpec.circumferenceM > 0
      ? oldSpec.circumferenceM
      : 1;
  const newCircumference =
    newSpec && Number.isFinite(newSpec.circumferenceM) && newSpec.circumferenceM > 0
      ? newSpec.circumferenceM
      : 1;
  const rawPos: RingPos = {
    ts0: finiteOr(pos?.ts0, 0),
    s: finiteOr(pos?.s, 0),
    u: finiteOr(pos?.u, 0),
    h: finiteOr(pos?.h, 0),
  };
  const tilesAround = oldCircumference / TILE_BASE_M;
  let oldAbsS = 0;
  if (Number.isFinite(tilesAround) && tilesAround > 0) {
    const wrappedTs0 = floorMod(rawPos.ts0, tilesAround);
    const wrappedS = floorMod(rawPos.s, oldCircumference);
    oldAbsS = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, oldCircumference);
  }
  const arcFraction = Number.isFinite(oldAbsS) ? oldAbsS / oldCircumference : 0;
  const newAbsS = arcFraction * newCircumference;
  const maxU = Math.max(0, finiteOr(newSpec?.widthM, 0) * 0.48);
  const clampedU = Math.min(maxU, Math.max(-maxU, rawPos.u));
  return fromAbsS(newAbsS, newCircumference, clampedU, 0);
}

/**
 * Maps current ring position, flight height above terrain, camera `[yaw, pitch]`, and
 * local solar/eclipse phase (`dayFraction`) onto `newSpec` without losing orientation or time of day.
 */
export function computeHotSwapTransform(input: HotSwapTransformInput): HotSwapTransformResult {
  const safeInput =
    input && typeof input === 'object' && !Array.isArray(input)
      ? input
      : ({} as Partial<HotSwapTransformInput>);
  const { oldSpec, newSpec, pos, look, mode } = safeInput;
  const rawPos: RingPos = {
    ts0: finiteOr(pos?.ts0 as number, 0),
    s: finiteOr(pos?.s as number, 0),
    u: finiteOr(pos?.u as number, 0),
    h: finiteOr(pos?.h as number, 0),
  };
  const spawn = projectRingSpawn(oldSpec as RingSpec, newSpec as RingSpec, rawPos);

  const safeLook: [number, number] = [
    finiteOr(Array.isArray(look) ? look[0] : Number.NaN, 0),
    finiteOr(Array.isArray(look) ? look[1] : Number.NaN, 0),
  ];
  const safeTimeS = finiteOr(safeInput.lastTimeS as number, 0);
  let rawFraction = 0;
  try {
    rawFraction = tAt(oldSpec as RingSpec, rawPos, safeTimeS);
  } catch {
    rawFraction = 0;
  }
  const dayFraction = Number.isFinite(rawFraction) ? floorMod(rawFraction, 1) : 0;
  let rawNewTimeS = 0;
  try {
    rawNewTimeS = timeForT(newSpec as RingSpec, spawn, dayFraction);
  } catch {
    rawNewTimeS = 0;
  }
  const timeS = Number.isFinite(rawNewTimeS) ? rawNewTimeS : 0;

  if (mode === 'fly') {
    const oldGround = finiteOr(safeInput.oldGroundH as number, 0);
    const newGround = finiteOr(safeInput.newGroundH as number, 0);
    const clearance = Math.max(0, rawPos.h - oldGround);
    return {
      spawn,
      look: safeLook,
      altM: newGround + clearance,
      timeS,
      dayFraction,
    };
  }

  return {
    spawn,
    look: safeLook,
    timeS,
    dayFraction,
  };
}

export interface BuildHotSwapAddressInput {
  readonly spec: RingSpec;
  readonly correctedOverrides: RingOverrides;
  readonly currentAddress: WorldAddress;
  readonly spawn: RingPos;
  readonly look: [number, number];
  readonly timeS: number;
}

/** Builds the normalized post-swap `WorldAddress`, keeping `ring`, flags, and unrelated overrides. */
export function buildHotSwapAddress(input: BuildHotSwapAddressInput): WorldAddress {
  const base: WorldAddress = {
    ...input.currentAddress,
    overrides: input.correctedOverrides,
  };
  if (base.gen === input.spec.gen) delete base.gen;
  return addressFromView(input.spec, base, {
    pos: input.spawn,
    look: input.look,
    timeS: input.timeS,
  });
}

export interface KeptQueryParams {
  readonly telemetry?: string | null | undefined;
  readonly quality?: string | null | undefined;
  readonly tour?: boolean | undefined;
  readonly hash?: string | undefined;
}

/** Appends preserved query flags (`telemetry`, `q`, `tour=1`) and `hash` to a formatted ring URL. */
export function appendKeptQueryExtras(url: string, kept: KeptQueryParams = {}): string {
  const safeUrl = typeof url === 'string' ? url : '';
  const safeKept = kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
  const extras: string[] = [];
  if (safeKept.telemetry === 'off' || safeKept.telemetry === 'on') {
    extras.push(`telemetry=${safeKept.telemetry}`);
  }
  if (safeKept.quality === 'low' || safeKept.quality === 'high') {
    extras.push(`q=${safeKept.quality}`);
  }
  if (safeKept.tour) {
    extras.push('tour=1');
  }
  const hashIdx = safeUrl.indexOf('#');
  const base = hashIdx >= 0 ? safeUrl.slice(0, hashIdx) : safeUrl;
  const existingHash = hashIdx >= 0 ? safeUrl.slice(hashIdx) : '';
  const withExtras =
    extras.length > 0 ? `${base}${base.includes('?') ? '&' : '?'}${extras.join('&')}` : base;
  const rawHash =
    typeof safeKept.hash === 'string' && safeKept.hash.length > 0 ? safeKept.hash : existingHash;
  const normalizedHash = rawHash.length > 0 && !rawHash.startsWith('#') ? `#${rawHash}` : rawHash;
  return `${withExtras}${normalizedHash}`;
}

/**
 * Formats a `replaceState` relative URL for `address`, preserving active `?telemetry=`,
 * `?q=`, `?tour=1`, and hash fragment while keeping `?class=` and `?flags=` updated.
 */
export function formatHotSwapUrl(
  address: WorldAddress,
  currentSearch: string,
  hash: string,
  formatAddr: (a: WorldAddress) => string,
): string {
  const safeSearch = typeof currentSearch === 'string' ? currentSearch : '';
  const safeHash = typeof hash === 'string' ? hash : '';
  let telemetry: string | null = null;
  let quality: string | null = null;
  let tour = false;
  try {
    const params = new URLSearchParams(safeSearch);
    telemetry = params.get('telemetry');
    quality = params.get('q');
    tour = params.get('tour') === '1';
  } catch {
    telemetry = null;
    quality = null;
    tour = false;
  }
  return appendKeptQueryExtras(formatAddr(address), {
    telemetry,
    quality,
    tour,
    hash: safeHash,
  });
}
