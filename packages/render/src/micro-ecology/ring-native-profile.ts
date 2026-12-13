// Per-ring micro-ecology profile derivation (`TreeOfLife`-aligned star/gravity/strangeness
// palettes, silhouette morphs, dusk bioluminescence, and physics kinematics) plus zero-allocation
// Serenity Director pass gating (#5676, Design 72 §5.3).
// Layer 6 `@arcward/render` module: pure deterministic math over `RingSpec` + optional structural
// biosphere hints without importing `@arcward/worldgen`.
import type { LightScheme, Rgb, RingKey, RingSpec, StarSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';

export type DuskResponse = 'sharp' | 'gradual' | 'erratic';

export const MICRO_ECOLOGY_NICHE_IDS = [
  'aquaticFlora',
  'aquaticShoal',
  'duskLantern',
  'pollinator',
  'littoralSkimmer',
  'cliffDart',
  'skyFlock',
  'thermalSoarer',
] as const;

export type MicroEcologyNicheId = (typeof MICRO_ECOLOGY_NICHE_IDS)[number];

/** Linear RGB palette triplet for one ring-native micro-ecology niche, grounded in `[0.02, 0.72]`. */
export interface NichePalette {
  readonly primaryRgb: Rgb;
  readonly secondaryRgb: Rgb;
  readonly accentRgb: Rgb;
}

/** Optional duck-typed pass hook invoked by `MicroEcologySerenityDirector` (#5672). */
export interface MicroEcologyPassControl {
  setSerenityGain?(gain: number, densityScale: number): void;
}

/** Structural subset of `@arcward/worldgen`'s `Biosphere` accepted without a layer violation. */
export interface BiosphereHint {
  readonly strangeness?: number;
  readonly primaryLeafRgb?: Rgb;
  readonly secondaryLeafRgb?: Rgb;
  readonly barkBaseRgb?: Rgb;
  readonly duskResponse?: DuskResponse;
}

export interface DeriveMicroEcologyOptions {
  readonly strangenessOverride?: number;
  readonly biosphere?: BiosphereHint;
}

export interface RingMicroEcologyProfile {
  readonly ringKey: RingKey;
  readonly strangeness: number;
  readonly duskResponse: DuskResponse;
  readonly heightScale: number;
  readonly palettes: Readonly<Record<MicroEcologyNicheId, NichePalette>>;
  readonly biolumRgb: Rgb;
  readonly biolumGain: number;
  readonly wingAspectMul: number;
  readonly frondWidthMul: number;
  readonly tailForkFactor: number;
  readonly splitWingFactor: number;
  readonly biolumPulseHz: number;
  readonly flapRateMul: number;
  readonly soarSpanMul: number;
  readonly soarRadiusMul: number;
  readonly kelpSwayStiffness: number;
}

/** Serenity gain threshold at or below which a pass executes its exact `0`-draw early skip. */
export const SERENITY_SKIP_GAIN = 0.005;

export interface SerenityPassGate {
  readonly active: boolean;
  readonly maxInstances: number;
  readonly alpha: number;
}

/** Pre-allocated mutable per-pass serenity state (`0` per-frame heap allocations). */
export interface SerenityPassState {
  gain: number;
  densityScale: number;
  effectiveMax: number;
  alpha: number;
  active: boolean;
}

const INV_SQRT3 = 1 / Math.sqrt(3);
const PALETTE_MIN = 0.02;
const PALETTE_MAX = 0.72;
const MAX_PROFILE_CACHE = 32;
const profileCache = new Map<string, RingMicroEcologyProfile>();

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministic 32-bit FNV-1a + splitmix stream seeded from `RingSpec.seed` + ASCII tag. */
class SeedRng {
  #state: number;

  constructor(seed: bigint, tag: string) {
    let h = 2166136261 >>> 0;
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    h = Math.imul(h ^ lo, 16777619) >>> 0;
    h = Math.imul(h ^ hi, 16777619) >>> 0;
    for (let i = 0; i < tag.length; i++) {
      h = Math.imul(h ^ tag.charCodeAt(i), 16777619) >>> 0;
    }
    this.#state = (h ^ 0x9e3779b9) >>> 0;
  }

  nextFloat(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.#state ^ (this.#state >>> 15), 1 | this.#state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.nextFloat();
  }
}

function clampRgb(rgb: Rgb, lo = PALETTE_MIN, hi = PALETTE_MAX): Rgb {
  return [clamp(rgb[0], lo, hi), clamp(rgb[1], lo, hi), clamp(rgb[2], lo, hi)];
}

function mixRgb(a: Rgb, b: Rgb, t: number, lo = PALETTE_MIN, hi = PALETTE_MAX): Rgb {
  const k = clamp(t, 0, 1);
  return [
    clamp(lerp(a[0], b[0], k), lo, hi),
    clamp(lerp(a[1], b[1], k), lo, hi),
    clamp(lerp(a[2], b[2], k), lo, hi),
  ];
}

function rotateHue(rgb: Rgb, angleRad: number, lo = PALETTE_MIN, hi = PALETTE_MAX): Rgb {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const k = INV_SQRT3;
  const r = clamp(rgb[0], 0, 1);
  const g = clamp(rgb[1], 0, 1);
  const b = clamp(rgb[2], 0, 1);
  const dot = (r + g + b) * k;
  const omc = 1 - c;
  return [
    clamp(r * c + k * (b - g) * s + k * dot * omc, lo, hi),
    clamp(g * c + k * (r - b) * s + k * dot * omc, lo, hi),
    clamp(b * c + k * (g - r) * s + k * dot * omc, lo, hi),
  ];
}

function jitterRgb(
  base: Rgb,
  rng: SeedRng,
  spread: number,
  lo = PALETTE_MIN,
  hi = PALETTE_MAX,
): Rgb {
  return [
    clamp(base[0] + rng.range(-spread, spread), lo, hi),
    clamp(base[1] + rng.range(-spread, spread), lo, hi),
    clamp(base[2] + rng.range(-spread, spread), lo, hi),
  ];
}

function deriveDuskResponse(light: LightScheme | undefined): DuskResponse {
  if (!light || typeof light !== 'object') return 'gradual';
  if (light.kind === 'squares') return 'sharp';
  if (light.kind === 'artificial') {
    const cond = Number.isFinite(light.artificial?.condition) ? light.artificial.condition : 0.5;
    return cond < 0.7 ? 'erratic' : 'gradual';
  }
  return 'gradual';
}

function deriveGravityHeightScale(gravityG: number): number {
  const safeG = Number.isFinite(gravityG) && gravityG > 0 ? gravityG : 1;
  if (safeG === 1) return 1;
  return clamp(safeG ** (-1 / 3), 0.25, 4.0);
}

function deriveStarPigments(
  star: StarSpec | undefined,
  strangeness: number,
  rng: SeedRng,
): { primaryLeaf: Rgb; secondaryLeaf: Rgb; bark: Rgb; starTint: Rgb } {
  const sr = Number.isFinite(star?.colorRGB?.[0]) ? (star?.colorRGB[0] ?? 1) : 1;
  const sg = Number.isFinite(star?.colorRGB?.[1]) ? (star?.colorRGB[1] ?? 0.88) : 0.88;
  const sb = Number.isFinite(star?.colorRGB?.[2]) ? (star?.colorRGB[2] ?? 0.83) : 0.83;
  const peak = Math.max(sr, sg, sb, 1e-4);
  const redness = clamp((sr - sb) / peak, -0.4, 1.0);
  const coolShift = smoothstep(0.25, 0.82, redness);
  const blueShift = smoothstep(0.08, -0.25, redness);
  const lumFactor = smoothstep(
    0.01,
    0.95,
    Math.max(0, Number.isFinite(star?.luminositySun) ? (star?.luminositySun ?? 1) : 1),
  );

  const absorbScale = lerp(0.58, 1.0, lumFactor);
  let primary = mixRgb(
    mixRgb([0.18, 0.56, 0.12], [0.22, 0.63, 0.34], blueShift, 0.02, 0.92),
    [0.16, 0.05, 0.17],
    coolShift,
    0.02,
    0.92,
  );
  let secondary = mixRgb(
    mixRgb([0.44, 0.68, 0.14], [0.4, 0.72, 0.5], blueShift, 0.02, 0.92),
    [0.27, 0.09, 0.18],
    coolShift,
    0.02,
    0.92,
  );
  let bark = mixRgb([0.26, 0.19, 0.12], [0.14, 0.09, 0.11], coolShift * 0.75, 0.03, 0.75);

  primary = clampRgb(
    [primary[0] * absorbScale, primary[1] * absorbScale, primary[2] * absorbScale],
    0.02,
    0.72,
  );
  secondary = clampRgb(
    [secondary[0] * absorbScale, secondary[1] * absorbScale, secondary[2] * absorbScale],
    0.03,
    0.72,
  );

  const hueBudget = strangeness * lerp(1.55, 0.45, coolShift);
  const hueAngle = rng.range(-hueBudget, hueBudget);
  const spread = lerp(0.03, 0.09, strangeness) * lerp(1.0, 0.45, coolShift);
  primary = jitterRgb(rotateHue(primary, hueAngle), rng, spread);
  secondary = jitterRgb(rotateHue(secondary, hueAngle * 0.85), rng, spread);
  bark = jitterRgb(rotateHue(bark, hueAngle * 0.35), rng, spread * 0.6);

  const starTint = clampRgb([(sr / peak) * 0.68, (sg / peak) * 0.68, (sb / peak) * 0.68]);
  return { primaryLeaf: primary, secondaryLeaf: secondary, bark, starTint };
}

function makeNichePalette(
  base: Rgb,
  alt: Rgb,
  starTint: Rgb,
  hueOffsetRad: number,
  strangeness: number,
  rng: SeedRng,
): NichePalette {
  const spread = lerp(0.025, 0.075, strangeness);
  const angle = hueOffsetRad * lerp(0.35, 1.0, strangeness) + rng.range(-0.35, 0.35) * strangeness;
  const primaryRgb = jitterRgb(rotateHue(base, angle), rng, spread);
  const secondaryRgb = jitterRgb(rotateHue(alt, angle * 0.8 + 0.28), rng, spread);
  const accentRgb = mixRgb(rotateHue(secondaryRgb, 0.65), starTint, 0.35);
  return { primaryRgb, secondaryRgb, accentRgb };
}

/** Clears the cached ring profiles (primarily for unit tests). */
export function clearRingMicroEcologyProfileCache(): void {
  profileCache.clear();
}

/**
 * Derives a deterministic, ring-native `RingMicroEcologyProfile` once per `setRing(ring)` from
 * `RingSpec` (and optional structural `BiosphereHint`), cached by `ringKey` for `0` per-frame allocs.
 */
export function deriveRingMicroEcologyProfile(
  ring: RingSpec,
  opts?: DeriveMicroEcologyOptions,
): RingMicroEcologyProfile {
  const key = ringKey(ring);
  const cacheable =
    opts === undefined || (opts.strangenessOverride === undefined && opts.biosphere === undefined);
  if (cacheable) {
    const cached = profileCache.get(key);
    if (cached) return cached;
  }

  const seed = typeof ring.seed === 'bigint' ? ring.seed : 0x51a7n;
  const bioHint = opts?.biosphere;
  const strangeRng = new SeedRng(seed, 'micro-ecology:strangeness');
  const rawStrange =
    opts?.strangenessOverride !== undefined
      ? opts.strangenessOverride
      : bioHint?.strangeness !== undefined
        ? bioHint.strangeness
        : strangeRng.nextFloat();
  const strangeness = clamp(rawStrange, 0, 1);

  const duskResponse: DuskResponse = bioHint?.duskResponse ?? deriveDuskResponse(ring.light);
  const gravityG = Number.isFinite(ring.gravityG) && ring.gravityG > 0 ? ring.gravityG : 1.0;
  const airDensity =
    Number.isFinite(ring.atmosphere?.density) && ring.atmosphere.density > 0.05
      ? ring.atmosphere.density
      : 1.0;
  const heightScale = deriveGravityHeightScale(gravityG);

  const rng = new SeedRng(seed, 'micro-ecology:palettes');
  const pigments = deriveStarPigments(ring.star, strangeness, rng);
  const primaryLeaf = bioHint?.primaryLeafRgb
    ? clampRgb(bioHint.primaryLeafRgb)
    : pigments.primaryLeaf;
  const secondaryLeaf = bioHint?.secondaryLeafRgb
    ? clampRgb(bioHint.secondaryLeafRgb)
    : pigments.secondaryLeaf;
  const bark = bioHint?.barkBaseRgb ? clampRgb(bioHint.barkBaseRgb) : pigments.bark;
  const starTint = pigments.starTint;

  // Complementary dusk bioluminescent accent derived from shifted secondary pigment.
  const biolumHue = lerp(1.15, 2.35, strangeness) + rng.range(-0.25, 0.25);
  const biolumBase = rotateHue(mixRgb(secondaryLeaf, [0.22, 0.62, 0.58], 0.45), biolumHue);
  const biolumRgb = clampRgb(
    [biolumBase[0] * 1.15, biolumBase[1] * 1.15, biolumBase[2] * 1.15],
    0.04,
    0.72,
  );
  const duskMul = duskResponse === 'sharp' ? 1.45 : duskResponse === 'erratic' ? 1.18 : 0.92;
  const biolumGain = clamp(duskMul * lerp(0.82, 1.35, strangeness), 0.55, 2.0);
  const biolumPulseHz = clamp(
    (duskResponse === 'sharp' ? 1.35 : duskResponse === 'erratic' ? 1.05 : 0.72) *
      lerp(0.85, 1.25, strangeness),
    0.45,
    2.2,
  );

  // Per-niche ring-native palettes grounded strictly in [0.02, 0.72].
  const seaTeal: Rgb = mixRgb(primaryLeaf, [0.06, 0.34, 0.38], 0.45);
  const seaGold: Rgb = mixRgb(secondaryLeaf, [0.46, 0.44, 0.16], 0.35);
  const palettes: Record<MicroEcologyNicheId, NichePalette> = {
    aquaticFlora: makeNichePalette(seaTeal, seaGold, starTint, -0.32, strangeness, rng),
    aquaticShoal: makeNichePalette(
      mixRgb(secondaryLeaf, [0.16, 0.48, 0.56], 0.5),
      mixRgb(primaryLeaf, [0.54, 0.36, 0.24], 0.4),
      starTint,
      0.55,
      strangeness,
      rng,
    ),
    duskLantern: makeNichePalette(biolumRgb, secondaryLeaf, starTint, 0.42, strangeness, rng),
    pollinator: makeNichePalette(
      mixRgb(secondaryLeaf, [0.58, 0.44, 0.16], 0.42),
      mixRgb(primaryLeaf, [0.22, 0.44, 0.58], 0.45),
      starTint,
      0.85,
      strangeness,
      rng,
    ),
    littoralSkimmer: makeNichePalette(
      mixRgb(primaryLeaf, [0.1, 0.52, 0.46], 0.48),
      mixRgb(secondaryLeaf, [0.18, 0.36, 0.62], 0.45),
      starTint,
      -0.62,
      strangeness,
      rng,
    ),
    cliffDart: makeNichePalette(
      mixRgb(bark, [0.22, 0.24, 0.3], 0.52),
      mixRgb(secondaryLeaf, [0.52, 0.42, 0.28], 0.45),
      starTint,
      0.38,
      strangeness,
      rng,
    ),
    skyFlock: makeNichePalette(
      mixRgb(bark, [0.46, 0.44, 0.4], 0.5),
      mixRgb(primaryLeaf, [0.34, 0.46, 0.54], 0.42),
      starTint,
      -0.44,
      strangeness,
      rng,
    ),
    thermalSoarer: makeNichePalette(
      mixRgb(bark, [0.36, 0.24, 0.15], 0.5),
      mixRgb(secondaryLeaf, [0.56, 0.44, 0.24], 0.42),
      starTint,
      0.28,
      strangeness,
      rng,
    ),
  };

  // Silhouette morph factors smoothly driven by strangeness [0, 1].
  const wingAspectMul = clamp(lerp(0.92, 1.48, strangeness), 0.85, 1.55);
  const frondWidthMul = clamp(lerp(0.88, 1.56, strangeness), 0.8, 1.65);
  const tailForkFactor = clamp(lerp(0.08, 0.96, strangeness), 0, 1);
  const splitWingFactor = clamp(lerp(0.04, 0.94, strangeness), 0, 1);

  // Aerodynamic & gravity-coupled kinematics.
  const aeroRatio = Math.sqrt(gravityG / airDensity);
  const flapRateMul = clamp(aeroRatio, 0.55, 2.0);
  const soarSpanMul = clamp(aeroRatio, 0.7, 1.8);
  const soarRadiusMul = clamp(0.68 + 0.38 * soarSpanMul, 0.75, 1.65);
  const kelpSwayStiffness = clamp(heightScale, 0.55, 1.85);

  const profile: RingMicroEcologyProfile = {
    ringKey: key,
    strangeness,
    duskResponse,
    heightScale,
    palettes,
    biolumRgb,
    biolumGain,
    wingAspectMul,
    frondWidthMul,
    tailForkFactor,
    splitWingFactor,
    biolumPulseHz,
    flapRateMul,
    soarSpanMul,
    soarRadiusMul,
    kelpSwayStiffness,
  };

  if (cacheable) {
    if (profileCache.size >= MAX_PROFILE_CACHE) {
      const oldest = profileCache.keys().next().value;
      if (oldest !== undefined) profileCache.delete(oldest);
    }
    profileCache.set(key, profile);
  }
  return profile;
}

/**
 * Computes effective instance budget and fade alpha from `MicroEcologySerenityDirector` inputs.
 * Guarantees exact `0` instances when `gain <= SERENITY_SKIP_GAIN` (`0.005`) or `densityScale <= 0`.
 */
export function applySerenityPassGate(
  gain: number,
  densityScale: number,
  maxInstances: number,
): SerenityPassGate {
  if (
    !Number.isFinite(gain) ||
    gain <= SERENITY_SKIP_GAIN ||
    !Number.isFinite(densityScale) ||
    densityScale <= 0 ||
    !Number.isFinite(maxInstances) ||
    maxInstances <= 0
  ) {
    return { active: false, maxInstances: 0, alpha: 0 };
  }
  const alpha = clamp(gain, 0, 1);
  const scaled = Math.max(
    1,
    Math.min(Math.floor(maxInstances), Math.round(maxInstances * clamp(densityScale, 0, 1))),
  );
  return { active: true, maxInstances: scaled, alpha };
}

/** Allocates a reusable per-pass serenity state initialized active (`gain=1, densityScale=1`). */
export function createSerenityPassState(baseMaxInstances: number): SerenityPassState {
  const max = Math.max(0, Math.floor(baseMaxInstances));
  return { gain: 1, densityScale: 1, effectiveMax: max, alpha: 1, active: max > 0 };
}

/** Allocation-free update of a pass's `SerenityPassState` from `setSerenityGain(gain, densityScale)`. */
export function updateSerenityPassState(
  state: SerenityPassState,
  gain: number,
  densityScale: number,
  baseMaxInstances: number,
): void {
  state.gain = Number.isFinite(gain) ? clamp(gain, 0, 1) : 0;
  state.densityScale = Number.isFinite(densityScale) ? clamp(densityScale, 0, 1) : 0;
  if (state.gain <= SERENITY_SKIP_GAIN || state.densityScale <= 0 || baseMaxInstances <= 0) {
    state.active = false;
    state.effectiveMax = 0;
    state.alpha = 0;
    return;
  }
  state.active = true;
  state.alpha = state.gain;
  state.effectiveMax = Math.max(
    1,
    Math.min(Math.floor(baseMaxInstances), Math.round(baseMaxInstances * state.densityScale)),
  );
}
