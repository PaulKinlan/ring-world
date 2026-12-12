// Season channels (#4949): the season inputs the passes have today, wrapped so the preview
// can hold them at a keyframe and give them back afterwards.
//
// The passes take their season state through a setter the web bridges call (`EcologyPass.
// setEcologyState`, `WeatherPass.setWeatherSample`) and have no getter. So a channel wraps the
// setter on that one pass object: it remembers the last normal value, and while the preview is
// up it keeps normal values back and passes preview values on. `restore()` hands the pass the
// latest normal value. Nothing in the pass changes, and other passes are untouched.
import { createSeasonLook, type SeasonLook, sanitizeSeasonLook } from '@arcward/core';
import type { EcologyFieldState } from '../ecology/types.ts';
import type { PrecipKind, WeatherRenderSample } from '../weather/types.ts';
import type { SeasonChannel, SeasonSlot } from './types.ts';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface SetterChannelOptions<S> {
  readonly name: string;
  /** The pass (or any object) whose setter takes the season state, or `null` for "none". */
  readonly target: object;
  /** Name of that setter. */
  readonly method: string;
  /**
   * The state on a day of the year. `null`: there is none that day. `undefined`: not known
   * yet (still being worked out elsewhere); the keyframe stays pending and is asked again.
   */
  readonly sample: (dayOfYear: number) => S | null | undefined;
  /** Writes the blend of `a` and `b` into `out` and returns it. `mix` is strictly between 0 and 1. */
  readonly blend: (a: S, b: S, mix: number, out: S) => S;
  /** Makes the holder the blend is written into. */
  readonly create: () => S;
  /** The pass's state when the channel is made, if a bridge already pushed one. Default `null`. */
  readonly initial?: S | null;
}

export interface SetterChannel<S> extends SeasonChannel<S> {
  /** True while normal values are held back. */
  readonly holding: boolean;
  /**
   * The latest normal value anyone gave the setter (or `initial`). A `sample` function may
   * read it to build a day's state on top of what does not depend on the season.
   */
  readonly normal: S | null;
  dispose(): void;
}

/** Wraps `target[method]` as a season channel. See the note at the top of this file. */
export function createSetterChannel<S>(opts: SetterChannelOptions<S>): SetterChannel<S> {
  const target = opts.target as Record<string, unknown>;
  const method = opts.method;
  const original = target[method];
  if (typeof original !== 'function') {
    throw new TypeError(`season channel ${opts.name}: target has no method ${method}`);
  }
  const hadOwn = Object.hasOwn(target, method);
  const call = (v: S | null): void => {
    (original as (this: unknown, v: S | null) => void).call(target, v);
  };

  let normal: S | null = opts.initial ?? null;
  let holding = false;
  let disposed = false;
  const scratch = opts.create();

  const wrapper = (v: S | null): void => {
    normal = v ?? null;
    if (!holding) call(normal);
  };
  target[method] = wrapper;

  return {
    name: opts.name,
    get holding(): boolean {
      return holding;
    },
    get normal(): S | null {
      return normal;
    },
    prepare(dayOfYear: number, slot: SeasonSlot<S>): boolean {
      const s = opts.sample(dayOfYear);
      if (s === undefined) return false;
      slot.state = s;
      return true;
    },
    show(a: S | null, b: S | null, mix: number): void {
      if (disposed) return;
      holding = true;
      // At either end the pass gets the keyframe itself, so nothing is recomputed: showing
      // today's keyframe at mix 0 is the normal frame to the last bit.
      if (!(mix > 0)) call(a);
      else if (mix >= 1) call(b);
      else if (a === null || b === null) call(mix < 0.5 ? a : b);
      else call(opts.blend(a, b, mix, scratch));
    },
    restore(): void {
      if (!holding) return;
      holding = false;
      if (!disposed) call(normal);
    },
    dispose(): void {
      if (disposed) return;
      if (holding) {
        holding = false;
        call(normal);
      }
      disposed = true;
      if (target[method] === wrapper) {
        if (hadOwn) target[method] = original;
        else delete target[method];
      }
    },
  };
}

function fin(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function lerp(a: number, b: number, t: number): number {
  const x = fin(a, fin(b, 0));
  const y = fin(b, x);
  return x + (y - x) * t;
}

/** Fades round a circle of length `period` the short way. */
function lerpWrapped(a: number, b: number, t: number, period: number): number {
  const x = fin(a, fin(b, 0));
  const y = fin(b, x);
  let d = (y - x) % period;
  if (d > period / 2) d -= period;
  else if (d < -period / 2) d += period;
  const r = (x + d * t) % period;
  return r < 0 ? r + period : r;
}

function safeMix(mix: number): number {
  return Number.isFinite(mix) ? Math.max(0, Math.min(1, mix)) : 0;
}

const ECOLOGY_LINEAR_KEYS = [
  'totalProducer',
  'totalConsumer',
  'damage',
  'growthScale',
  'wetnessScale',
] as const;

/** Fades one ecology state into another. A field only one side has comes from the nearer side. */
export function blendEcologySeasonState(
  a: EcologyFieldState,
  b: EcologyFieldState,
  mix: number,
  out: EcologyFieldState,
): EcologyFieldState {
  const t = safeMix(mix);
  const o = out as Mutable<EcologyFieldState>;
  for (let i = 0; i < ECOLOGY_LINEAR_KEYS.length; i++) {
    const k = ECOLOGY_LINEAR_KEYS[i] as (typeof ECOLOGY_LINEAR_KEYS)[number];
    const x = a[k];
    const y = b[k];
    if (x !== undefined && y !== undefined) o[k] = lerp(x, y, t);
    else o[k] = t < 0.5 ? x : y;
  }
  const pa = a.seasonPhaseDeg;
  const pb = b.seasonPhaseDeg;
  if (pa !== undefined && pb !== undefined) o.seasonPhaseDeg = lerpWrapped(pa, pb, t, 360);
  else o.seasonPhaseDeg = t < 0.5 ? pa : pb;
  return out;
}

/**
 * Fades one weather sample into another. Rain cannot be half snow, so when the kinds differ
 * the first eases to nothing by the midpoint and the second eases in after it: the amount
 * falling is continuous and the kind changes while nothing is falling.
 */
export function blendWeatherSeasonSample(
  a: WeatherRenderSample,
  b: WeatherRenderSample,
  mix: number,
  out: WeatherRenderSample,
): WeatherRenderSample {
  const t = safeMix(mix);
  const o = out as Mutable<WeatherRenderSample>;
  const rateA = Math.max(0, fin(a.precipRate, 0));
  const rateB = Math.max(0, fin(b.precipRate, 0));
  const kindA: PrecipKind = rateA > 0 ? a.precipKind : 'none';
  const kindB: PrecipKind = rateB > 0 ? b.precipKind : 'none';
  if (kindA === kindB) {
    o.precipKind = kindA;
    o.precipRate = lerp(rateA, rateB, t);
  } else if (kindA === 'none') {
    o.precipKind = kindB;
    o.precipRate = rateB * t;
  } else if (kindB === 'none') {
    o.precipKind = kindA;
    o.precipRate = rateA * (1 - t);
  } else if (t < 0.5) {
    o.precipKind = kindA;
    o.precipRate = rateA * (1 - 2 * t);
  } else {
    o.precipKind = kindB;
    o.precipRate = rateB * (2 * t - 1);
  }
  o.windS_mps = lerp(a.windS_mps, b.windS_mps, t);
  o.windU_mps = lerp(a.windU_mps, b.windU_mps, t);
  o.cloudCover = lerp(a.cloudCover, b.cloudCover, t);
  o.visibilityM = lerp(a.visibilityM, b.visibilityM, t);
  o.stormCellDistM = lerp(a.stormCellDistM, b.stormCellDistM, t);
  o.seasonPhase = lerpWrapped(a.seasonPhase, b.seasonPhase, t, 1);
  o.tempC = lerp(a.tempC, b.tempC, t);
  o.airDensity = lerp(a.airDensity, b.airDensity, t);
  const azA = a.stormAzRad;
  const azB = b.stormAzRad;
  if (azA !== undefined && azB !== undefined) {
    o.stormAzRad = lerpWrapped(azA, azB, t, 2 * Math.PI);
  } else o.stormAzRad = t < 0.5 ? azA : azB;
  const cA = a.coupledStrength;
  const cB = b.coupledStrength;
  if (cA !== undefined && cB !== undefined) o.coupledStrength = lerp(cA, cB, t);
  else o.coupledStrength = t < 0.5 ? cA : cB;
  return out;
}

/** The part of `EcologyPass` the channel needs. */
export interface EcologySeasonTarget {
  setEcologyState(state: EcologyFieldState | null): void;
}

/** The part of `WeatherPass` the channel needs. */
export interface WeatherSeasonTarget {
  setWeatherSample(sample: WeatherRenderSample | null): void;
}

/** The ecology state (season phase, growth, wetness) as a season channel. */
export function ecologySeasonChannel(
  pass: EcologySeasonTarget,
  sample: (dayOfYear: number) => EcologyFieldState | null | undefined,
  initial: EcologyFieldState | null = null,
): SetterChannel<EcologyFieldState> {
  return createSetterChannel<EcologyFieldState>({
    name: 'ecology',
    target: pass,
    method: 'setEcologyState',
    sample,
    blend: blendEcologySeasonState,
    create: () => ({}),
    initial,
  });
}

/** The weather sample (rain or snow, temperature, cloud) as a season channel. */
export function weatherSeasonChannel(
  pass: WeatherSeasonTarget,
  sample: (dayOfYear: number) => WeatherRenderSample | null | undefined,
  initial: WeatherRenderSample | null = null,
): SetterChannel<WeatherRenderSample> {
  return createSetterChannel<WeatherRenderSample>({
    name: 'weather',
    target: pass,
    method: 'setWeatherSample',
    sample,
    blend: blendWeatherSeasonSample,
    create: () => ({
      precipKind: 'none',
      precipRate: 0,
      windS_mps: 0,
      windU_mps: 0,
      cloudCover: 0,
      visibilityM: 0,
      stormCellDistM: 0,
      seasonPhase: 0,
      tempC: 0,
      airDensity: 0,
    }),
    initial,
  });
}

const SEASON_LOOK_LINEAR_KEYS = ['leaf', 'turn', 'snow', 'dry', 'bloom', 'snowLineShiftM'] as const;

/**
 * Fades one season look into another (62). The numbers fade straight; the phase turns round
 * the circle the short way, so a fade across the turn of the year does not pass through
 * summer. Writes a sanitised look into `out` and returns it.
 */
export function blendSeasonLook(
  a: Readonly<SeasonLook>,
  b: Readonly<SeasonLook>,
  mix: number,
  out: SeasonLook,
): SeasonLook {
  const t = safeMix(mix);
  for (let i = 0; i < SEASON_LOOK_LINEAR_KEYS.length; i++) {
    const k = SEASON_LOOK_LINEAR_KEYS[i] as (typeof SEASON_LOOK_LINEAR_KEYS)[number];
    out[k] = lerp(a[k], b[k], t);
  }
  const angA = Math.atan2(fin(a.phaseSin, 0), fin(a.phaseCos, 1));
  const angB = Math.atan2(fin(b.phaseSin, 0), fin(b.phaseCos, 1));
  const ang = lerpWrapped(angA, angB, t, 2 * Math.PI);
  out.phaseSin = Math.sin(ang);
  out.phaseCos = Math.cos(ang);
  return sanitizeSeasonLook(out, out);
}

/** The part of `Renderer` the season look channel needs. */
export interface SeasonLookTarget {
  setSeasonLook(look: Readonly<SeasonLook> | null): void;
}

/**
 * The season look (leaf, colour, snow, dryness, bloom, phase, snow line) as one season
 * channel over the renderer's setter: the whole land joins the preview through it.
 */
export function seasonLookChannel(
  renderer: SeasonLookTarget,
  sample: (dayOfYear: number) => SeasonLook | null | undefined,
  initial: SeasonLook | null = null,
): SetterChannel<SeasonLook> {
  return createSetterChannel<SeasonLook>({
    name: 'season-look',
    target: renderer,
    method: 'setSeasonLook',
    sample,
    blend: blendSeasonLook,
    create: createSeasonLook,
    initial,
  });
}
