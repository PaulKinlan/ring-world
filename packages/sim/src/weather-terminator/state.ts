// Per-world WeakMap runtime state and tick evaluation for `?flags=terminator-weather`
// (docs/tasks/terminator-microclimate.md, #1106). Zero allocations per tick; completely
// dormant (`null` state, O(1) no-op) unless `?flags=terminator-weather` is present.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type ClimateSample, climateInto, createClimateSample } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { copyPos } from '../core/world.ts';
import { EYE_HEIGHT_M, isFiniteRingPos } from '../player/capsule.ts';
import { defaultGroundForRing, isFullRingSpec } from '../player/system.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { sharedRingContext } from '../water/state.ts';
import { createTerminatorMicroclimateSample, evaluateTerminatorMicroclimateInto } from './field.ts';
import {
  DEFAULT_TERMINATOR_WEATHER_TUNING,
  TERMINATOR_WEATHER_FLAG,
  type TerminatorClimateProvider,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
  type TerminatorWeatherPhase,
} from './types.ts';

interface TerminatorWeatherRuntime {
  sample: TerminatorMicroclimateSample;
  hasSample: boolean;
  climate: ClimateSample;
  hasClimate: boolean;
  climateOrigin: RingPos;
  surfaceH: number;
  lastRing: RingSpec | null;
  lastPhase: TerminatorWeatherPhase;
  climateProvider: TerminatorClimateProvider | null;
  evalOpts: TerminatorMicroclimateOptions;
}

const runtimes = new WeakMap<World, TerminatorWeatherRuntime>();

function getOrCreateRuntime(world: World): TerminatorWeatherRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      sample: createTerminatorMicroclimateSample(),
      hasSample: false,
      climate: createClimateSample(),
      hasClimate: false,
      climateOrigin: { ts0: 0, s: 0, u: 0, h: 0 },
      surfaceH: 0,
      lastRing: null,
      lastPhase: 'none',
      climateProvider: null,
      evalOpts: {
        wetness: 0.45,
        tempC: 14,
        repairedMask: 0,
        tuning: DEFAULT_TERMINATOR_WEATHER_TUNING,
      },
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function isWithinDist2D(ds: number, du: number, limitM: number): boolean {
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(limitM) || limitM < 0) {
    return false;
  }
  const d2 = ds * ds + du * du;
  const lim2 = limitM * limitM;
  if (Number.isFinite(d2) && Number.isFinite(lim2) && (d2 > 0 || (ds === 0 && du === 0))) {
    return d2 <= lim2;
  }
  const ax = Math.abs(ds);
  const ay = Math.abs(du);
  const m = Math.max(ax, ay);
  if (m === 0) return true;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry) <= limitM;
}

function safeEmitPhaseEvent(phase: TerminatorWeatherPhase): void {
  try {
    obs.event('weather_terminator.phase', { phase });
  } catch {
    // Isolate telemetry faults from simulation ticks.
  }
}

/** True when `?flags=terminator-weather` is enabled on `world`. */
export function terminatorWeatherEnabled(
  world: { flags: ReadonlySet<string> } | null | undefined,
): boolean {
  return Boolean(
    world?.flags &&
      typeof world.flags.has === 'function' &&
      world.flags.has(TERMINATOR_WEATHER_FLAG),
  );
}

function clearRuntimeState(rt: TerminatorWeatherRuntime): void {
  rt.hasSample = false;
  rt.hasClimate = false;
  rt.lastRing = null;
  rt.lastPhase = 'none';
  rt.surfaceH = 0;
}

/**
 * Latest evaluated `TerminatorMicroclimateSample` for `world`, or `null` when
 * `?flags=terminator-weather` is absent, no ring is attached, ring switched, or no tick has run yet.
 */
export function getTerminatorWeatherState(
  world: World,
): Readonly<TerminatorMicroclimateSample> | null {
  if (!terminatorWeatherEnabled(world) || !world.ring) return null;
  const rt = runtimes.get(world);
  if (!rt?.hasSample || rt.lastRing !== world.ring) return null;
  return rt.sample;
}

/**
 * Attaches a custom climate provider for deterministic tests or lightweight tooling;
 * passing `null` restores `@arcward/worldgen` `climateInto(sharedRingContext(ring), ...)`.
 */
export function setTerminatorWeatherClimateProvider(
  world: World,
  provider: TerminatorClimateProvider | null,
): void {
  if (!world || typeof world !== 'object') return;
  const rt = getOrCreateRuntime(world);
  rt.climateProvider = provider;
  rt.hasClimate = false;
}

/**
 * Evaluates and updates the per-world terminator microclimate state for `world`.
 * O(1) zero-allocation no-op when `?flags=terminator-weather` is disabled.
 */
export function stepTerminatorWeather(world: World): void {
  if (!world || typeof world !== 'object') return;
  if (!terminatorWeatherEnabled(world)) {
    const existing = runtimes.get(world);
    if (
      existing &&
      (existing.hasSample ||
        existing.hasClimate ||
        existing.lastRing !== null ||
        existing.lastPhase !== 'none')
    ) {
      clearRuntimeState(existing);
    }
    return;
  }

  const ring = world.ring;
  if (!ring) {
    const existing = runtimes.get(world);
    if (existing) clearRuntimeState(existing);
    return;
  }

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0
  ) {
    const existing = runtimes.get(world);
    if (existing) clearRuntimeState(existing);
    return;
  }

  const rt = getOrCreateRuntime(world);
  const pos = world.view?.pos;
  const clockTimeS = world.clock?.timeS ?? Number.NaN;
  const ringChanged = rt.lastRing !== ring;
  if (ringChanged) {
    rt.lastRing = ring;
    rt.hasSample = false;
    rt.hasClimate = false;
    rt.lastPhase = 'none';
    rt.surfaceH = 0;
  }

  const rawAbsSM = pos ? pos.ts0 * TILE_BASE_M + pos.s : Number.NaN;
  if (!pos || !isFiniteRingPos(pos) || !Number.isFinite(rawAbsSM)) {
    evaluateTerminatorMicroclimateInto(
      ring,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      clockTimeS,
      undefined,
      rt.sample,
    );
    rt.hasSample = true;
    if (rt.lastPhase !== 'none') {
      safeEmitPhaseEvent('none');
      rt.lastPhase = 'none';
    }
    return;
  }

  const absSM = floorMod(rawAbsSM, C);

  const sNorm = absSM / C;
  const uNorm = Math.min(1, Math.max(-1, pos.u / (W * 0.5)));

  let needClimateRefresh = !rt.hasClimate;
  if (!needClimateRefresh) {
    const ds = deltaPosS(rt.climateOrigin, pos, C);
    const du = pos.u - rt.climateOrigin.u;
    const distM = DEFAULT_TERMINATOR_WEATHER_TUNING.climateRefreshDistM;
    if (!isWithinDist2D(ds, du, distM)) {
      needClimateRefresh = true;
    }
  }

  if (needClimateRefresh) {
    const setFallbackClimate = (): void => {
      rt.climate.rainMm = 900;
      rt.climate.tempC = 14;
      rt.climate.wetness = 0.45;
      rt.surfaceH = 0;
    };
    if (rt.climateProvider) {
      try {
        rt.climateProvider(ring, sNorm, uNorm, rt.climate);
        rt.surfaceH = 0;
      } catch {
        setFallbackClimate();
      }
    } else if (isFullRingSpec(ring)) {
      try {
        const ctx = sharedRingContext(ring);
        climateInto(ctx, sNorm, uNorm, rt.climate);
        const groundTs0 = Math.floor(absSM / TILE_BASE_M);
        const groundS = absSM - groundTs0 * TILE_BASE_M;
        const safeU = uNorm * (W * 0.5);
        const groundH = defaultGroundForRing(ring).heightAt(groundTs0, groundS, safeU);
        rt.surfaceH = Number.isFinite(groundH) ? groundH : 0;
      } catch {
        setFallbackClimate();
      }
    } else {
      setFallbackClimate();
    }
    if (!Number.isFinite(rt.climate.wetness)) rt.climate.wetness = 0.45;
    if (!Number.isFinite(rt.climate.tempC)) rt.climate.tempC = 14;
    if (!Number.isFinite(rt.climate.rainMm)) rt.climate.rainMm = 0;
    copyPos(pos, rt.climateOrigin);
    rt.hasClimate = true;
  }

  const rawSampleH = world.view?.mode === 'walk' ? pos.h - EYE_HEIGHT_M : pos.h;
  const sampleH = Number.isFinite(rawSampleH) ? rawSampleH : pos.h;
  const rawAglM = sampleH - rt.surfaceH;
  const aglM = Number.isFinite(rawAglM) ? Math.max(0, rawAglM) : 0;

  rt.evalOpts.wetness = rt.climate.wetness;
  rt.evalOpts.tempC = rt.climate.tempC;
  rt.evalOpts.repairedMask = getArtificialRepairedMask(world);
  rt.evalOpts.tuning = DEFAULT_TERMINATOR_WEATHER_TUNING;

  evaluateTerminatorMicroclimateInto(
    ring,
    absSM,
    pos.u,
    sampleH,
    aglM,
    clockTimeS,
    rt.evalOpts,
    rt.sample,
  );
  rt.hasSample = true;

  if (rt.sample.phase !== rt.lastPhase) {
    safeEmitPhaseEvent(rt.sample.phase);
    rt.lastPhase = rt.sample.phase;
  }
}
