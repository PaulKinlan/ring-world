// Shared state, uniform packing, budgets, and pure CPU reference model for `SurvivalCuesPass`
// (`docs/tasks/render-survival-cues.md`, design 75 §4 & design 30 accessibility).
import { PASS_ORDER, type Quality } from '@arcward/core';

/** Feature flag gating survival mode and screen-space survival body cues (`?flags=survival`). */
export const SURVIVAL_CUES_FLAG = 'survival';

/** Render pass identifier reported in `Renderer.stats.passes` and `gpu.survival-cues`. */
export const SURVIVAL_CUES_PASS_NAME = 'survival-cues';

/**
 * Post-tonemap overlay order (`860`): strictly after `PASS_ORDER.post` (`850` / fallback tone map)
 * so cues render crisp at output resolution without HDR exposure pumping or TAA smearing, and
 * strictly before `glass-hud` (`870`) and `PASS_ORDER.debug` (`900`) so HUD stays readable.
 */
export const SURVIVAL_CUES_PASS_ORDER = PASS_ORDER.post + 10;

/** Target GPU time ceilings matching `docs/tasks/render-survival-cues.md` and design 34. */
export const SURVIVAL_CUES_LAPTOP_BUDGET_MS = 0.15;
export const SURVIVAL_CUES_HERO_BUDGET_MS = 0.25;

/** Four active workbench intensity steps plus the zero-draw off level. */
export const SURVIVAL_CUES_WORKBENCH_LEVELS = Object.freeze([0, 0.25, 0.5, 0.75, 1] as const);

export const SURVIVAL_CUES_UNIFORM_FLOATS = 8;
export const SURVIVAL_CUES_UNIFORM_BYTES = SURVIVAL_CUES_UNIFORM_FLOATS * 4;

const IDLE_EPSILON = 0.0005;
const TIME_WRAP_S = 3600;

export type SurvivalCuesSkipReason =
  | 'ok'
  | 'disabled'
  | 'idle'
  | 'uninitialized'
  | 'zero-viewport'
  | 'no-output-target'
  | 'destroyed';

export interface SurvivalCuesInput {
  /** Edge frost intensity `0..1` when body warmth drops. */
  readonly cold?: number;
  /** Warm dry vignette intensity `0..1` when thirsty. */
  readonly thirst?: number;
  /** Cool hypoxia edge vignette intensity `0..1` in thin air. */
  readonly air?: number;
  /** Accessibility off switch (`false` disables all screen-space cues at zero GPU cost). */
  readonly enabled?: boolean;
  /** Freezes subtle frost shimmer & air breath pulse (`true` -> steady static framing). */
  readonly reducedMotion?: boolean;
}

export interface SurvivalCuesState {
  readonly cold: number;
  readonly thirst: number;
  readonly air: number;
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
}

export interface SurvivalCuesPassOptions {
  /** Initial cue values (default all `0`, zero GPU work). */
  readonly initialState?: SurvivalCuesInput;
  /** Initial quality tier (`'low'` laptop vs `'high'` hero). */
  readonly quality?: Quality;
  /** Explicit accessibility reduced-motion override. */
  readonly reducedMotion?: boolean;
  /** Explicit accessibility off switch (default `true`). */
  readonly enabled?: boolean;
  /** Global strength scale `0..1` (default `1`). */
  readonly intensityScale?: number;
}

export interface SurvivalCuesPassStats {
  lastDrawn: boolean;
  lastDrawCalls: number;
  lastSkipReason: SurvivalCuesSkipReason;
  lastUploadedBytes: number;
  lastTargetFormat: GPUTextureFormat | 'none';
  lastCold: number;
  lastThirst: number;
  lastAir: number;
  lastReducedMotion: boolean;
  lastEnabled: boolean;
  lastHeroMode: boolean;
}

export const DEFAULT_SURVIVAL_CUES_STATE: Readonly<SurvivalCuesState> = Object.freeze({
  cold: 0,
  thirst: 0,
  air: 0,
  enabled: true,
  reducedMotion: false,
});

/** Clamps a numeric cue input into `[0, 1]`, treating non-finite or negative values as `0`. */
export function clampCueUnit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** Merges partial cue inputs onto a previous state while clamping and sanitising every field. */
export function normalizeSurvivalCuesState(
  input: SurvivalCuesInput | null | undefined,
  prev: SurvivalCuesState = DEFAULT_SURVIVAL_CUES_STATE,
): SurvivalCuesState {
  if (!input || typeof input !== 'object') return prev;
  return {
    cold: input.cold !== undefined ? clampCueUnit(input.cold) : prev.cold,
    thirst: input.thirst !== undefined ? clampCueUnit(input.thirst) : prev.thirst,
    air: input.air !== undefined ? clampCueUnit(input.air) : prev.air,
    enabled: input.enabled !== undefined ? input.enabled === true : prev.enabled,
    reducedMotion:
      input.reducedMotion !== undefined ? input.reducedMotion === true : prev.reducedMotion,
  };
}

/** True when all three cues are off or disabled, enabling zero-draw GPU short-circuit. */
export function isSurvivalCuesIdle(
  state: Pick<SurvivalCuesState, 'cold' | 'thirst' | 'air' | 'enabled'>,
): boolean {
  if (!state.enabled) return true;
  return state.cold <= IDLE_EPSILON && state.thirst <= IDLE_EPSILON && state.air <= IDLE_EPSILON;
}

/** True when the target format accepts linear color values directly (`rgba16float` or `*-srgb`). */
export function isLinearTargetFormat(format: GPUTextureFormat): boolean {
  return format === 'rgba16float' || format === 'rgba32float' || format.endsWith('-srgb');
}

/**
 * Packs the 32-byte uniform block into `out` (length >= 8) with zero heap allocations:
 * - `vec4 cues`: `[cold, thirst, air, animTimeS]`
 * - `vec4 flags`: `[reducedMotion, enabled, aspectRatio, heroMode]`
 */
export function packSurvivalCuesUniformsInto(
  out: Float32Array,
  state: SurvivalCuesState,
  opts: {
    readonly width: number;
    readonly height: number;
    readonly timeS: number;
    readonly quality: Quality;
    readonly intensityScale?: number;
  },
): number {
  const scale = opts.intensityScale !== undefined ? clampCueUnit(opts.intensityScale) : 1;
  const active = state.enabled && scale > 0;
  const cold = active ? clampCueUnit(state.cold * scale) : 0;
  const thirst = active ? clampCueUnit(state.thirst * scale) : 0;
  const air = active ? clampCueUnit(state.air * scale) : 0;
  const rawTime = typeof opts.timeS === 'number' && Number.isFinite(opts.timeS) ? opts.timeS : 0;
  const animTime = state.reducedMotion ? 0 : ((rawTime % TIME_WRAP_S) + TIME_WRAP_S) % TIME_WRAP_S;
  const safeW = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : 1;
  const safeH = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : 1;
  const aspect = Math.max(0.25, Math.min(4, safeW / safeH));

  out[0] = cold;
  out[1] = thirst;
  out[2] = air;
  out[3] = animTime;
  out[4] = state.reducedMotion ? 1 : 0;
  out[5] = active ? 1 : 0;
  out[6] = aspect;
  out[7] = opts.quality === 'high' ? 1 : 0;
  return SURVIVAL_CUES_UNIFORM_FLOATS;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = Math.max(edge1 - edge0, 1e-5);
  const t = Math.max(0, Math.min(1, (x - edge0) / denom));
  return t * t * (3 - 2 * t);
}

function hash21(x: number, y: number): number {
  let p3x = x * 0.1031 - Math.floor(x * 0.1031);
  let p3y = y * 0.1031 - Math.floor(y * 0.1031);
  let p3z = p3x;
  const d = p3x * (p3y + 33.33) + p3y * (p3z + 33.33) + p3z * (p3x + 33.33);
  p3x += d;
  p3y += d;
  p3z += d;
  const v = (p3x + p3y) * p3z;
  return v - Math.floor(v);
}

function valueNoise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash21(ix, iy);
  const b = hash21(ix + 1, iy);
  const c = hash21(ix, iy + 1);
  const d = hash21(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export interface CpuSurvivalCueSample {
  readonly frostAlpha: number;
  readonly vignetteAlpha: number;
  readonly alpha: number;
  readonly linearR: number;
  readonly linearG: number;
  readonly linearB: number;
}

/**
 * Deterministic TypeScript reference evaluation mirroring `survival-cues.wgsl` edge/frost coverage
 * for pure Node verification of idle zero-alpha, monotonic edge growth, clear center framing, and
 * static behavior under `reducedMotion`.
 */
export function evalSurvivalCueMask(
  uvX: number,
  uvY: number,
  state: SurvivalCuesState,
  opts: { readonly aspect?: number; readonly timeS?: number; readonly heroMode?: boolean } = {},
): CpuSurvivalCueSample {
  if (isSurvivalCuesIdle(state)) {
    return { frostAlpha: 0, vignetteAlpha: 0, alpha: 0, linearR: 0, linearG: 0, linearB: 0 };
  }
  const aspect = Math.max(0.25, Math.min(4, opts.aspect ?? 16 / 9));
  const animTime = state.reducedMotion ? 0 : Math.max(0, opts.timeS ?? 0);
  const nx = Math.max(-1, Math.min(1, uvX * 2 - 1));
  const ny = Math.max(-1, Math.min(1, uvY * 2 - 1));
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const radial = Math.hypot(nx * 0.92, ny * 0.92);
  const boxEdge = Math.max(ax, ay);
  const rim = boxEdge * 0.62 + Math.min(1.3, radial) * 0.38;

  const cold = clampCueUnit(state.cold);
  const thirst = clampCueUnit(state.thirst);
  const air = clampCueUnit(state.air);

  let frostAlpha = 0;
  let frostR = 0;
  let frostG = 0;
  let frostB = 0;
  if (cold > 0) {
    const shimmer = state.reducedMotion ? 0 : Math.sin(animTime * 1.1) * 0.015;
    const fx = nx * aspect * 11.0;
    const fy = ny * 11.0;
    const n0 = valueNoise2(fx, fy);
    const n1 = valueNoise2(fx * 2.15 + 3.1, fy * 2.15 - 1.7);
    let n = 0.62 * n0 + 0.38 * n1;
    if (opts.heroMode) {
      const ridge = 1 - Math.abs(n0 - n1) * 2;
      n = Math.max(0, Math.min(1, n * 0.82 + ridge * 0.18));
    }
    const reach = 1.02 - cold * 0.56 + shimmer;
    const frostBand = smoothstep(reach - 0.14, reach + 0.16, rim + (n - 0.5) * 0.22);
    const edgeWeight = smoothstep(0.45, 1.05, rim);
    frostAlpha = Math.min(0.74, frostBand * edgeWeight * (0.28 + cold * 0.54));
    const crest = smoothstep(0.35, 0.92, n);
    frostR = 0.56 + 0.28 * crest;
    frostG = 0.74 + 0.2 * crest;
    frostB = 0.9 + 0.1 * crest;
  }

  let thirstAlpha = 0;
  if (thirst > 0) {
    const start = 0.88 - thirst * 0.46;
    const band = smoothstep(start, 1.06, rim);
    thirstAlpha = Math.min(0.72, band * (0.24 + thirst * 0.48));
  }

  let airAlpha = 0;
  if (air > 0) {
    // Low-frequency smooth breath modulation (0.35 Hz << 3 Hz WCAG flash limit).
    const breath = state.reducedMotion ? 0 : 0.05 * Math.sin(animTime * 2.2) * air;
    const start = 0.86 - air * 0.48 + breath;
    const band = smoothstep(start, 1.04, rim);
    airAlpha = Math.min(0.78, band * (0.26 + air * 0.52));
  }

  const vigAlpha = Math.min(0.88, 1 - (1 - thirstAlpha) * (1 - airAlpha));
  const vigDenom = Math.max(thirstAlpha + airAlpha, 1e-5);
  const vigR = (0.18 * thirstAlpha + 0.02 * airAlpha) / vigDenom;
  const vigG = (0.072 * thirstAlpha + 0.045 * airAlpha) / vigDenom;
  const vigB = (0.022 * thirstAlpha + 0.095 * airAlpha) / vigDenom;

  const totalAlpha = Math.min(0.92, 1 - (1 - vigAlpha) * (1 - frostAlpha));
  if (totalAlpha <= 1e-5) {
    return { frostAlpha: 0, vignetteAlpha: 0, alpha: 0, linearR: 0, linearG: 0, linearB: 0 };
  }
  const preR = vigR * vigAlpha * (1 - frostAlpha) + frostR * frostAlpha;
  const preG = vigG * vigAlpha * (1 - frostAlpha) + frostG * frostAlpha;
  const preB = vigB * vigAlpha * (1 - frostAlpha) + frostB * frostAlpha;
  return {
    frostAlpha,
    vignetteAlpha: vigAlpha,
    alpha: totalAlpha,
    linearR: preR,
    linearG: preG,
    linearB: preB,
  };
}
