// Pure coordinate, elevation, day-phase, and URL transforms for in-place ring class switching (#179).
import {
  absS,
  floorMod,
  fromAbsS,
  type RingOverrides,
  type RingPos,
  type RingSpec,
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
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Projects `pos` onto `newSpec` preserving fractional ring arc `[0, 1)` and clamping cross-ring `u`
 * within `[-newSpec.widthM * 0.48, +newSpec.widthM * 0.48]`.
 */
export function projectRingSpawn(oldSpec: RingSpec, newSpec: RingSpec, pos: RingPos): RingPos {
  const oldCircumference =
    Number.isFinite(oldSpec.circumferenceM) && oldSpec.circumferenceM > 0
      ? oldSpec.circumferenceM
      : 1;
  const newCircumference =
    Number.isFinite(newSpec.circumferenceM) && newSpec.circumferenceM > 0
      ? newSpec.circumferenceM
      : 1;
  const rawPos: RingPos = {
    ts0: finiteOr(pos.ts0, 0),
    s: finiteOr(pos.s, 0),
    u: finiteOr(pos.u, 0),
    h: finiteOr(pos.h, 0),
  };
  const oldAbsS = absS(rawPos);
  const arcFraction = Number.isFinite(oldAbsS)
    ? floorMod(oldAbsS, oldCircumference) / oldCircumference
    : 0;
  const newAbsS = arcFraction * newCircumference;
  const maxU = Math.max(0, finiteOr(newSpec.widthM, 0) * 0.48);
  const clampedU = Math.min(maxU, Math.max(-maxU, rawPos.u));
  return fromAbsS(newAbsS, newCircumference, clampedU, 0);
}

/**
 * Maps current ring position, flight height above terrain, camera `[yaw, pitch]`, and
 * local solar/eclipse phase (`dayFraction`) onto `newSpec` without losing orientation or time of day.
 */
export function computeHotSwapTransform(input: HotSwapTransformInput): HotSwapTransformResult {
  const { oldSpec, newSpec, pos, look, mode } = input;
  const rawPos: RingPos = {
    ts0: finiteOr(pos.ts0, 0),
    s: finiteOr(pos.s, 0),
    u: finiteOr(pos.u, 0),
    h: finiteOr(pos.h, 0),
  };
  const spawn = projectRingSpawn(oldSpec, newSpec, rawPos);

  const safeLook: [number, number] = [finiteOr(look[0], 0), finiteOr(look[1], 0)];
  const safeTimeS = finiteOr(input.lastTimeS, 0);
  const rawFraction = tAt(oldSpec, rawPos, safeTimeS);
  const dayFraction = Number.isFinite(rawFraction) ? floorMod(rawFraction, 1) : 0;
  const rawNewTimeS = timeForT(newSpec, spawn, dayFraction);
  const timeS = Number.isFinite(rawNewTimeS) ? rawNewTimeS : 0;

  if (mode === 'fly') {
    const oldGround = finiteOr(input.oldGroundH, 0);
    const newGround = finiteOr(input.newGroundH, 0);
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
export function appendKeptQueryExtras(url: string, kept: KeptQueryParams): string {
  const extras: string[] = [];
  if (kept.telemetry === 'off' || kept.telemetry === 'on') {
    extras.push(`telemetry=${kept.telemetry}`);
  }
  if (kept.quality === 'low' || kept.quality === 'high') {
    extras.push(`q=${kept.quality}`);
  }
  if (kept.tour) {
    extras.push('tour=1');
  }
  const withExtras =
    extras.length > 0 ? `${url}${url.includes('?') ? '&' : '?'}${extras.join('&')}` : url;
  return `${withExtras}${kept.hash ?? ''}`;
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
  const params = new URLSearchParams(currentSearch);
  return appendKeptQueryExtras(formatAddr(address), {
    telemetry: params.get('telemetry'),
    quality: params.get('q'),
    tour: params.get('tour') === '1',
    hash,
  });
}
