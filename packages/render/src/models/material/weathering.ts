// Colour-free model material math for `render-model-weathering` (task `render-model-weathering`):
// deterministic culture palettes (8 slots), ring-condition weathering tiers, province surface
// accumulation (dust / snow / moss from `render-surface-materials`), and a CPU reference mirror
// of WGSL `modelSurface()`. Zero colour textures or baked vertex colours anywhere.
import type { ProvinceStyleData } from '@arcward/content';
import type { Condition, Rgb, Seed } from '@arcward/core';
import {
  type ProvinceSurfaceSet,
  resolveProvinceSurfaceSet,
} from '../../terrain/materials/provinces.ts';
import { MODEL_MAX_MATERIALS, unpackModelMaskWord } from './_contract-mirror.ts';

/** 8-entry linear RGB builder culture palette matching `MODEL_MAX_MATERIALS = 8`. */
export type CulturePalette = readonly [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];

/** Physical PBR slot properties paired with each of the 8 culture palette slots. */
export interface CultureSlotPbr {
  readonly metallic: number;
  readonly roughness: number;
  /** Bare-substrate contrast shift along worn edges. */
  readonly wearFactor: number;
  /** Susceptibility to ferrous rust staining (`0..1`). */
  readonly rustWeight: number;
  /** Susceptibility to mineral / verdigris patina (`0..1`). */
  readonly patinaWeight: number;
}

/**
 * Per-slot physical response table for the 8 colour-free builder material ids:
 *   0 primary masonry/hull, 1 secondary trim, 2 structural alloy, 3 gilded/anodized accent,
 *   4 dark mechanical joint, 5 pale ceramic/inlay, 6 utility composite, 7 signal/glyph band.
 */
export const CULTURE_SLOT_PBR: readonly [
  CultureSlotPbr,
  CultureSlotPbr,
  CultureSlotPbr,
  CultureSlotPbr,
  CultureSlotPbr,
  CultureSlotPbr,
  CultureSlotPbr,
  CultureSlotPbr,
] = [
  { metallic: 0.04, roughness: 0.68, wearFactor: 0.45, rustWeight: 0.25, patinaWeight: 0.45 },
  { metallic: 0.08, roughness: 0.58, wearFactor: 0.52, rustWeight: 0.3, patinaWeight: 0.52 },
  { metallic: 0.86, roughness: 0.36, wearFactor: 0.85, rustWeight: 0.95, patinaWeight: 0.72 },
  { metallic: 0.78, roughness: 0.28, wearFactor: 0.9, rustWeight: 0.55, patinaWeight: 0.92 },
  { metallic: 0.62, roughness: 0.5, wearFactor: 0.75, rustWeight: 0.85, patinaWeight: 0.42 },
  { metallic: 0.04, roughness: 0.32, wearFactor: 0.38, rustWeight: 0.18, patinaWeight: 0.36 },
  { metallic: 0.0, roughness: 0.74, wearFactor: 0.48, rustWeight: 0.22, patinaWeight: 0.3 },
  { metallic: 0.14, roughness: 0.4, wearFactor: 0.62, rustWeight: 0.35, patinaWeight: 0.5 },
];

/** Weathering intensities driven by `RingSpec.condition`. */
export interface WeatherAmounts {
  /** Overall weathering tier in `[0, 1]` (`0` pristine -> `1` wrecked). */
  readonly total: number;
  /** Grime & runoff stain intensity in `[0, 1]`. */
  readonly stains: number;
  /** Iron-oxide rust intensity in `[0, 1]`. */
  readonly rust: number;
  /** Mineral / verdigris patina intensity in `[0, 1]`. */
  readonly patina: number;
  /** Additional surface pitting roughness in `[0, 0.4]`. */
  readonly roughnessBoost: number;
  /** Multiplier applied to baked vertex edge-wear mask. */
  readonly edgeWearScale: number;
}

export type AccumulationKind = 'dust' | 'snow' | 'moss';

export interface ProvinceAccumulationPreset {
  readonly kind: AccumulationKind;
  readonly kindCode: 0 | 1 | 2;
  readonly color: Rgb;
  readonly roughness: number;
  readonly thresholdMin: number;
  readonly thresholdMax: number;
  readonly strength: number;
}

export interface SurfaceAccumulation {
  readonly kind: AccumulationKind;
  /** Deposit coverage in `[0, 1]` at this upward-facing normal alignment. */
  readonly amount: number;
  /** Linear RGB deposit colour sourced from `render-surface-materials`. */
  readonly color: Rgb;
  /** Linear roughness of the deposit. */
  readonly roughness: number;
}

export interface ModelSurfaceCpuInput {
  readonly maskWord: number;
  readonly cultureSeed: Seed | number;
  readonly condition: Condition;
  readonly province?: string | ProvinceStyleData | ProvinceSurfaceSet;
  readonly worldPos: readonly [number, number, number];
  readonly upFacing: number;
  readonly tintSeed: number;
}

export interface ModelSurfaceResult {
  readonly albedo: Rgb;
  readonly roughness: number;
  readonly metallic: number;
  readonly ao: number;
}

const MASK64 = 0xffffffffffffffffn;
const INV_2_32 = 1 / 4_294_967_296;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp01(t);
  return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
}

function splitmix64(state: bigint): { next: bigint; u32: number } {
  const s = (state + 0x9e3779b97f4a7c15n) & MASK64;
  let z = s;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  z = (z ^ (z >> 31n)) & MASK64;
  return { next: s, u32: Number(z & 0xffffffffn) };
}

function normaliseSeed(seed: Seed | number): bigint {
  if (typeof seed === 'bigint') return seed & MASK64;
  if (!Number.isFinite(seed)) return 0n;
  return BigInt(Math.trunc(seed)) & MASK64;
}

/** Deterministic unit float `[0, 1)` derived from a culture seed for shader micro-variation. */
export function cultureSeedUnit(seed: Seed | number): number {
  const { u32 } = splitmix64(normaliseSeed(seed) ^ 0x517cc1b727220a95n);
  return u32 * INV_2_32;
}

function srgbChannelToLinear(c: number): number {
  const s = clamp01(c);
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function hslToLinearRgb(h01: number, s01: number, l01: number): Rgb {
  const h = ((h01 % 1) + 1) % 1;
  const s = clamp01(s01);
  const l = clamp01(l01);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (tIn: number): number => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    clamp(srgbChannelToLinear(hue2rgb(h + 1 / 3)), 0.025, 0.88),
    clamp(srgbChannelToLinear(hue2rgb(h)), 0.025, 0.88),
    clamp(srgbChannelToLinear(hue2rgb(h - 1 / 3)), 0.025, 0.88),
  ];
}

/**
 * Generates an 8-entry linear RGB builder-culture material palette purely from `seed`.
 * Every model carries only material ids (`0..7`); the ring's builder culture supplies the colours.
 */
export function culturePalette(seed: Seed | number): CulturePalette {
  let s = normaliseSeed(seed);
  const next01 = (): number => {
    const r = splitmix64(s);
    s = r.next;
    return r.u32 * INV_2_32;
  };

  const baseHue = next01();
  const trimHue = baseHue + (next01() - 0.5) * 0.14;
  // Structural alloy leans warm bronze/copper or cool titanium-slate depending on culture.
  const alloyHue = next01() < 0.55 ? 0.07 + next01() * 0.07 : 0.55 + next01() * 0.1;
  // Accent sits on a split-complementary or triadic interval for crisp figure-ground contrast.
  const accentOffset = 0.34 + next01() * 0.28;
  const accentHue = baseHue + accentOffset;

  const slot0 = hslToLinearRgb(baseHue, 0.14 + next01() * 0.24, 0.46 + next01() * 0.14);
  const slot1 = hslToLinearRgb(trimHue, 0.12 + next01() * 0.22, 0.58 + next01() * 0.12);
  const slot2 = hslToLinearRgb(alloyHue, 0.16 + next01() * 0.26, 0.44 + next01() * 0.14);
  const slot3 = hslToLinearRgb(accentHue, 0.34 + next01() * 0.3, 0.5 + next01() * 0.14);
  const slot4 = hslToLinearRgb(baseHue + 0.03, 0.1 + next01() * 0.14, 0.2 + next01() * 0.07);
  const slot5 = hslToLinearRgb(trimHue, 0.06 + next01() * 0.1, 0.78 + next01() * 0.1);
  const slot6 = hslToLinearRgb(
    baseHue - 0.08 + next01() * 0.16,
    0.18 + next01() * 0.22,
    0.34 + next01() * 0.12,
  );
  const slot7 = hslToLinearRgb(accentHue + 0.05, 0.52 + next01() * 0.28, 0.54 + next01() * 0.12);

  return [slot0, slot1, slot2, slot3, slot4, slot5, slot6, slot7];
}

const WEATHER_TABLE: Readonly<Record<Condition, WeatherAmounts>> = {
  pristine: {
    total: 0.0,
    stains: 0.0,
    rust: 0.0,
    patina: 0.0,
    roughnessBoost: 0.0,
    edgeWearScale: 0.25,
  },
  weathered: {
    total: 0.35,
    stains: 0.45,
    rust: 0.18,
    patina: 0.22,
    roughnessBoost: 0.14,
    edgeWearScale: 0.65,
  },
  failing: {
    total: 0.72,
    stains: 0.72,
    rust: 0.68,
    patina: 0.74,
    roughnessBoost: 0.26,
    edgeWearScale: 0.9,
  },
  wrecked: {
    total: 1.0,
    stains: 0.95,
    rust: 0.95,
    patina: 0.92,
    roughnessBoost: 0.36,
    edgeWearScale: 1.0,
  },
};

/** Maps `RingSpec.condition` (`pristine`, `weathered`, `failing`, `wrecked`) to weathering intensities. */
export function weatherAmount(condition: Condition | string): WeatherAmounts {
  if (condition in WEATHER_TABLE) {
    return WEATHER_TABLE[condition as Condition];
  }
  return WEATHER_TABLE.weathered;
}

/**
 * Derives the province upward-face deposit preset (dust, snow, or moss) directly from
 * `render-surface-materials`'s `ProvinceSurfaceSet`.
 */
export function provinceAccumulationPreset(
  province?: string | ProvinceStyleData | ProvinceSurfaceSet,
): ProvinceAccumulationPreset {
  const set = resolveProvinceSurfaceSet(province);
  const topLayer = set.layers[0];
  if (topLayer === 'ice') {
    return {
      kind: 'snow',
      kindCode: 1,
      color: set.snowTint,
      roughness: clamp(set.snowRoughness, 0.18, 0.92),
      thresholdMin: 0.22,
      thresholdMax: 0.74,
      strength: 0.94,
    };
  }
  if (topLayer === 'moss') {
    return {
      kind: 'moss',
      kindCode: 2,
      color: set.tints[0],
      roughness: clamp(set.roughness[0], 0.45, 0.96),
      thresholdMin: 0.26,
      thresholdMax: 0.78,
      strength: 0.9,
    };
  }
  // Sand, salt-crust, scree, or rock provinces deposit mineral dust blended from flat & talus tints.
  const dustColor = topLayer === 'sand' ? mixRgb(set.tints[0], set.tints[1], 0.5) : set.tints[0];
  return {
    kind: 'dust',
    kindCode: 0,
    color: dustColor,
    roughness: clamp(set.roughness[0], 0.55, 0.98),
    thresholdMin: 0.25,
    thresholdMax: 0.76,
    strength: 0.88,
  };
}

/**
 * Evaluates province dust, snow, or moss accumulation on a surface with upward alignment
 * `upFacing = dot(worldNormal, upDir)`. Zero on overhangs and vertical faces.
 */
export function accumulation(
  province: string | ProvinceStyleData | ProvinceSurfaceSet | undefined,
  upFacing: number,
  condition?: Condition,
): SurfaceAccumulation {
  const preset = provinceAccumulationPreset(province);
  if (!Number.isFinite(upFacing)) {
    return { kind: preset.kind, amount: 0, color: preset.color, roughness: preset.roughness };
  }
  const slope = smoothstep(preset.thresholdMin, preset.thresholdMax, upFacing);
  const condScale = condition === undefined ? 1.0 : 0.2 + 0.8 * weatherAmount(condition).total;
  const amount = clamp01(slope * preset.strength * condScale);
  return {
    kind: preset.kind,
    amount,
    color: preset.color,
    roughness: preset.roughness,
  };
}

/** Physically-grounded linear RGB weathering deposit tints shared with `uniforms.ts`. */
export const WEATHER_RUST_COLOR: Rgb = [0.34, 0.11, 0.04];
export const WEATHER_PATINA_COLOR: Rgb = [0.11, 0.31, 0.26];
export const WEATHER_STAIN_COLOR: Rgb = [0.06, 0.055, 0.05];

function fract(x: number): number {
  return x - Math.floor(x);
}

function hash3(x: number, y: number, z: number): number {
  const d = x * 127.1 + y * 311.7 + z * 74.7;
  return fract(Math.sin(d) * 43758.5453123);
}

function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);
  const nx00 = mix(n000, n100, ux);
  const nx10 = mix(n010, n110, ux);
  const nx01 = mix(n001, n101, ux);
  const nx11 = mix(n011, n111, ux);
  return mix(mix(nx00, nx10, uy), mix(nx01, nx11, uy), uz);
}

/**
 * Pure CPU reference implementation matching WGSL `modelSurface()` in `material.wgsl.ts`
 * for deterministic Node unit verification.
 */
export function evaluateModelSurfaceCpu(input: ModelSurfaceCpuInput): ModelSurfaceResult {
  const { materialId, ao, edgeWear: edgeWearRaw } = unpackModelMaskWord(input.maskWord);
  const palette = culturePalette(input.cultureSeed);
  const slotIdx = Math.min(MODEL_MAX_MATERIALS - 1, Math.max(0, materialId));
  const base = palette[slotIdx] ?? palette[0];
  const pbr = CULTURE_SLOT_PBR[slotIdx] ?? CULTURE_SLOT_PBR[0];
  const weather = weatherAmount(input.condition);
  const preset = provinceAccumulationPreset(input.province);
  const seedHash = cultureSeedUnit(input.cultureSeed);

  // Per-instance tint variation from `tintSeed`.
  const safeTint = Number.isFinite(input.tintSeed) ? input.tintSeed : 0;
  const t0 = fract(Math.sin(safeTint * 91.345 + seedHash * 17.13) * 47453.5453);
  const t1 = fract(Math.sin(safeTint * 157.89 + seedHash * 43.71) * 29712.1507);
  const t2 = fract(Math.sin(safeTint * 241.17 + seedHash * 61.37) * 61351.2913);
  const valShift = 1 + (t0 - 0.5) * 0.16;
  const warmShift = (t1 - 0.5) * 0.12;
  let albedo: Rgb = [
    clamp01(base[0] * (valShift + warmShift)),
    clamp01(base[1] * valShift),
    clamp01(base[2] * (valShift - warmShift)),
  ];
  let metallic = pbr.metallic;
  let roughness = clamp(pbr.roughness + (t2 - 0.5) * 0.08, 0.06, 0.98);

  const [wx, wy, wz] = input.worldPos;
  const sx = Number.isFinite(wx) ? wx : 0;
  const sy = Number.isFinite(wy) ? wy : 0;
  const sz = Number.isFinite(wz) ? wz : 0;
  const macroN = noise3(sx * 0.65, sy * 0.65, sz * 0.65);
  const detailN = noise3(sx * 2.4 + 13.1, sy * 2.4 - 7.4, sz * 2.4 + 5.7);
  const fbm = macroN * 0.65 + detailN * 0.35;
  const streakN = noise3(sx * 1.9 + 3.2, sy * 1.9 - 1.7, sz * 0.45);

  const up = clamp(input.upFacing, -1, 1);
  const cavity = 1 - ao;

  // Edge wear.
  const wear = clamp01(edgeWearRaw * weather.edgeWearScale * (0.75 + 0.5 * detailN));
  if (metallic > 0.4) {
    const bareMetal: Rgb = [
      clamp01(albedo[0] * 1.28 + 0.08),
      clamp01(albedo[1] * 1.28 + 0.08),
      clamp01(albedo[2] * 1.28 + 0.08),
    ];
    albedo = mixRgb(albedo, bareMetal, wear * pbr.wearFactor * 0.7);
    roughness = mix(roughness, Math.max(0.14, roughness * 0.65), wear * 0.55);
    metallic = clamp01(metallic + wear * 0.12);
  } else {
    const scuffed: Rgb = [
      clamp01(albedo[0] * 1.18 + 0.06),
      clamp01(albedo[1] * 1.18 + 0.06),
      clamp01(albedo[2] * 1.18 + 0.05),
    ];
    albedo = mixRgb(albedo, scuffed, wear * pbr.wearFactor * 0.55);
    roughness = clamp(roughness + wear * 0.12, 0.06, 0.98);
  }

  // Condition weathering: stains, rust, patina, roughness pitting.
  const stainMask = clamp01(
    weather.stains *
      (0.35 + 0.65 * cavity) *
      (0.55 + 0.45 * streakN) *
      (1 - 0.35 * Math.max(0, up)),
  );
  albedo = mixRgb(albedo, WEATHER_STAIN_COLOR, stainMask * 0.62);
  roughness = clamp(roughness + stainMask * 0.14, 0.06, 0.98);

  const rustMask = clamp01(
    weather.rust *
      pbr.rustWeight *
      smoothstep(0.28, 0.78, fbm + cavity * 0.32 + edgeWearRaw * 0.25),
  );
  albedo = mixRgb(albedo, WEATHER_RUST_COLOR, rustMask * 0.85);
  roughness = mix(roughness, 0.88, rustMask * 0.75);
  metallic = mix(metallic, 0.04, rustMask * 0.9);

  const patinaMask = clamp01(
    weather.patina *
      pbr.patinaWeight *
      smoothstep(0.32, 0.82, detailN * 0.5 + macroN * 0.5 + Math.max(0, up) * 0.22),
  );
  albedo = mixRgb(albedo, WEATHER_PATINA_COLOR, patinaMask * 0.68);
  roughness = mix(roughness, 0.82, patinaMask * 0.65);
  metallic = mix(metallic, 0.08, patinaMask * 0.7);

  roughness = clamp(roughness + weather.roughnessBoost * (0.65 + 0.35 * fbm), 0.06, 0.98);

  // Province dust, snow, or moss on upward faces.
  const upSlope = smoothstep(preset.thresholdMin, preset.thresholdMax, up);
  const accumScale = 0.2 + 0.8 * weather.total;
  const accumClump = 0.62 + 0.38 * smoothstep(0.18, 0.78, fbm + cavity * 0.28);
  const accumMask = clamp01(upSlope * preset.strength * accumScale * accumClump);
  albedo = mixRgb(albedo, preset.color, accumMask);
  roughness = mix(roughness, preset.roughness, accumMask);
  metallic = mix(metallic, 0.0, accumMask);

  // Subtle cavity darkening while preserving full `ao` for indirect lighting.
  const cavityShade = 0.58 + 0.42 * ao;
  albedo = [albedo[0] * cavityShade, albedo[1] * cavityShade, albedo[2] * cavityShade];

  return { albedo, roughness, metallic, ao };
}
