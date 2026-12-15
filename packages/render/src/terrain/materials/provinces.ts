// Province-tinted surface layer mapping and GPU uniform buffer packing for terrain materials (#161).
// All surface textures are stored colour-free; colours here come from `@arcward/content`'s base
// material albedos plus each province style's `paletteOffsets`.
import {
  materials as contentMaterials,
  plantSpecies as contentPlantSpecies,
  provinceStyles as contentProvinceStyles,
  type PlantSpecies,
  type ProvinceStyleData,
} from '@arcward/content';
import type { Quality, Rgb } from '@arcward/core';
import {
  SURFACE_COUNT,
  SURFACE_DEFAULTS,
  SURFACE_IDS,
  SURFACE_INDEX,
  SURFACE_META_SLOTS,
  type SurfaceId,
  type SurfaceStats,
  surfaceMaxLayersForQuality,
} from './manifest.ts';
import {
  applyRingProvinceMutation,
  normalizeFogHueShiftRgb,
  type RingProvinceMutation,
} from './province-mutations.ts';

/** Layout constants for `SurfaceMaterialUniforms` in `terrain-material.wgsl` (46 x vec4 = 736 bytes). */
export const SURFACE_UNIFORMS_BYTES = 46 * 16;
export const SURFACE_UNIFORMS_WORDS = 46 * 4;
export const SURFACE_META_BYTE_OFFSET = 11 * 16;
export const SURFACE_CANOPY_A_WORD = (11 + SURFACE_META_SLOTS) * 4;
export const SURFACE_CANOPY_B_WORD = SURFACE_CANOPY_A_WORD + 4;
export const SURFACE_FOG_HUE_SHIFT_WORD = SURFACE_CANOPY_B_WORD + 4;

export interface BuildProvinceSurfaceOptions {
  /** Use the ring-native Nano Banana 3 alien surface slots (default `true`; `false` for `?flags=no-alien-surfaces` A/B fallback). */
  readonly alienSurfaces?: boolean;
  /** Optional continuous ring-seeded province mutation (`@arcward/worldgen` `deriveRingProvinceMutations`). */
  readonly mutation?: RingProvinceMutation | null;
  /** Enable ring-seeded province mutations (default `true`; `false` for `?flags=no-province-mutations` A/B bypass). */
  readonly provinceMutations?: boolean;
}

export interface ProvinceSurfaceSet {
  readonly id: string;
  /** Four primary surface slots: [flat cover, slope/talus, cliff bedrock, wet/margin]. */
  readonly layers: readonly [SurfaceId, SurfaceId, SurfaceId, SurfaceId];
  /** Surface used when blending snow/glacier terrain (`materialId === 4` or above `snowLineM`). */
  readonly snowLayer: SurfaceId;
  /** Linear RGB province-tinted albedos matching `layers`. */
  readonly tints: readonly [Rgb, Rgb, Rgb, Rgb];
  /** Target linear roughness values guiding each slot's colour-free roughness map modulation. */
  readonly roughness: readonly [number, number, number, number];
  readonly snowTint: Rgb;
  readonly snowRoughness: number;
  /** Global multiplier applied to each surface's `defaultTileSizeM` in this province. */
  readonly tileScaleMul: number;
  /** Macro sedimentary strata vertical repeat spacing in metres (0 disables banding). */
  readonly strataStepM: number;
  /** Strata tint modulation strength in [0, 1]. */
  readonly strataStrength: number;
  readonly strataColorA: Rgb;
  readonly strataColorB: Rgb;
  /** Height-blend transition window (smaller = crisper rock-through-soil ridges). */
  readonly heightContrast: number;
  /** Nominal elevation (m) where frost/snow cap influence begins. */
  readonly snowLineM: number;
  /** Primary far-forest macro canopy linear RGB matched to the province's tree species. */
  readonly canopyColorA?: Rgb;
  /** Secondary far-forest grove/crown accent linear RGB matched to the province's tree species. */
  readonly canopyColorB?: Rgb;
  /** Macro canopy coverage strength in [0, 1] on far vegetated terrain (> 260 m). */
  readonly canopyStrength?: number;
  /** Upper treeline elevation (m) above which far-forest canopy tapers smoothly out. */
  readonly canopyMaxAltM?: number;
  /** Subtle signed aerial-perspective hue shift in `[-0.18, 0.18]` (`[0,0,0]` canonical, #6620). */
  readonly fogHueShiftRgb?: Rgb;
}

const BASE_MAT_BY_KEY = new Map(contentMaterials.map((m) => [m.key, m]));
const STYLE_BY_ID = new Map(contentProvinceStyles.map((s) => [s.id, s]));

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function tintedMaterialRgb(style: ProvinceStyleData | undefined, key: string, fallback: Rgb): Rgb {
  const base = BASE_MAT_BY_KEY.get(key)?.baseColorRGB ?? fallback;
  const off = style?.paletteOffsets[key];
  if (!off) return [clamp01(base[0]), clamp01(base[1]), clamp01(base[2])];
  return [clamp01(base[0] + off[0]), clamp01(base[1] + off[1]), clamp01(base[2] + off[2])];
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    clamp01(a[0] + (b[0] - a[0]) * t),
    clamp01(a[1] + (b[1] - a[1]) * t),
    clamp01(a[2] + (b[2] - a[2]) * t),
  ];
}

function scaleRgb(c: Rgb, r: number, g: number, b: number): Rgb {
  return [clamp01(c[0] * r), clamp01(c[1] * g), clamp01(c[2] * b)];
}

interface ProvinceCanopyPalette {
  readonly canopyColorA: Rgb;
  readonly canopyColorB: Rgb;
  readonly canopyStrength: number;
  readonly canopyMaxAltM: number;
}

const DEFAULT_CANOPY_STRENGTH_BY_STYLE: Readonly<Record<string, number>> = {
  'bloom-downs': 0.82,
  redwold: 0.84,
  'needle-sea': 0.72,
  'banded-reach': 0.48,
  'blue-shelf': 0.44,
  'stillwater-pans': 0.34,
};

const ALL_TREE_SPECIES: readonly PlantSpecies[] = contentPlantSpecies().filter(
  (sp) => sp.kind === 'tree',
);

/**
 * Derives province-matched macro forest canopy colours directly from `@arcward/content` tree
 * species so far vegetated terrain (> 260 m) continues the exact crimson/violet/emerald canopy
 * tapestry of the 3D/impostor forest instead of dropping to dark bare ground when flying.
 */
function deriveProvinceCanopy(
  styleId: string,
  grass: Rgb,
  snowLineM: number,
): ProvinceCanopyPalette {
  const matching = ALL_TREE_SPECIES.filter((sp) => sp.provinceStyles.includes(styleId));
  const strength = DEFAULT_CANOPY_STRENGTH_BY_STYLE[styleId] ?? (matching.length > 0 ? 0.72 : 0.0);
  if (matching.length === 0 || strength <= 0) {
    return {
      canopyColorA: scaleRgb(grass, 0.9, 0.95, 0.9),
      canopyColorB: scaleRgb(grass, 1.1, 1.12, 1.02),
      canopyStrength: 0,
      canopyMaxAltM: Math.min(snowLineM, 750),
    };
  }

  // Weight species by density * projected crown footprint (height^2) so broad tall canopies like
  // Crimson Dome dominate the aerial carpet alongside denser spires and secondary crowns.
  const ranked = matching
    .map((sp) => {
      const avgH = 0.5 * (sp.heightM[0] + sp.heightM[1]);
      const crown = sp.shape?.crown;
      const crownMul =
        crown === 'round' || crown === 'umbrella' ? 1.55 : crown === 'column' ? 0.55 : 0.9;
      const weight = Math.max(1, sp.densityPerHa * avgH * crownMul);
      const midLeaf = mixRgb(sp.leafColours[0], sp.leafColours[1], 0.45);
      // Calibrate to self-shadowed volumetric crown mass (~0.48x raw leaf albedo + subtle bark depth).
      const crownTone = mixRgb(scaleRgb(midLeaf, 0.5, 0.5, 0.5), sp.barkColour, 0.14);
      const sunlitTone = scaleRgb(
        mixRgb(sp.leafColours[0], sp.leafColours[1], 0.65),
        0.54,
        0.54,
        0.54,
      );
      return { sp, weight, crownTone, sunlitTone };
    })
    .sort((a, b) => b.weight - a.weight);

  const primary = ranked[0];
  if (!primary) {
    return {
      canopyColorA: scaleRgb(grass, 0.9, 0.95, 0.9),
      canopyColorB: scaleRgb(grass, 1.1, 1.12, 1.02),
      canopyStrength: 0,
      canopyMaxAltM: Math.min(snowLineM, 750),
    };
  }
  // Blend top species into canopyColorA (dominant aerial mass) and contrast with the strongest
  // hue-distinct secondary species into canopyColorB so mottled groves preserve multi-species colour.
  let sumW = 0;
  let avgR = 0;
  let avgG = 0;
  let avgB = 0;
  let maxAlt = 0;
  for (const r of ranked) {
    sumW += r.weight;
    avgR += r.crownTone[0] * r.weight;
    avgG += r.crownTone[1] * r.weight;
    avgB += r.crownTone[2] * r.weight;
    maxAlt = Math.max(maxAlt, r.sp.altitudeM[1]);
  }
  const weightedAvg: Rgb = [clamp01(avgR / sumW), clamp01(avgG / sumW), clamp01(avgB / sumW)];
  const canopyColorA = mixRgb(primary.crownTone, weightedAvg, 0.35);

  let accent = ranked[1] ?? primary;
  let bestHueDist = -1;
  for (let i = 1; i < ranked.length; i++) {
    const cand = ranked[i];
    if (!cand) continue;
    const dr = cand.sunlitTone[0] - canopyColorA[0];
    const dg = cand.sunlitTone[1] - canopyColorA[1];
    const db = cand.sunlitTone[2] - canopyColorA[2];
    const dist2 = dr * dr + dg * dg + db * db;
    if (dist2 > bestHueDist) {
      bestHueDist = dist2;
      accent = cand;
    }
  }
  const canopyColorB =
    accent !== primary
      ? mixRgb(accent.sunlitTone, weightedAvg, 0.18)
      : mixRgb(primary.sunlitTone, grass, 0.25);

  return {
    canopyColorA,
    canopyColorB,
    canopyStrength: strength,
    canopyMaxAltM: Math.max(220, Math.min(snowLineM - 40, maxAlt)),
  };
}

/** Builds a colour-free surface layer assignment tinted directly from a `ProvinceStyleData`. */
export function buildProvinceSurfaceSet(
  style: ProvinceStyleData,
  opts?: BuildProvinceSurfaceOptions,
): ProvinceSurfaceSet {
  const useAlien = opts?.alienSurfaces ?? true;
  const sand = tintedMaterialRgb(style, 'sand', [0.55, 0.45, 0.3]);
  const grass = tintedMaterialRgb(style, 'grass', [0.1, 0.28, 0.06]);
  const rock = tintedMaterialRgb(style, 'rock', [0.22, 0.2, 0.19]);
  const snow = tintedMaterialRgb(style, 'snow', [0.85, 0.88, 0.92]);
  const withCanopy = (set: ProvinceSurfaceSet): ProvinceSurfaceSet =>
    maybeApplyMutation(
      {
        ...set,
        ...deriveProvinceCanopy(style.id, grass, set.snowLineM),
      },
      opts,
    );

  switch (style.id) {
    case 'banded-reach':
    case 'amber-erg':
      return withCanopy({
        id: style.id,
        layers: useAlien
          ? ['sand', 'chitin-strata', 'rock-layered', 'pebbles']
          : ['sand', 'scree', 'rock-layered', 'pebbles'],
        snowLayer: 'salt-crust',
        tints: [sand, mixRgb(sand, rock, 0.55), rock, scaleRgb(sand, 0.72, 0.68, 0.66)],
        roughness: useAlien ? [0.92, 0.44, 0.86, 0.62] : [0.92, 0.84, 0.86, 0.62],
        snowTint: mixRgb(sand, snow, 0.55),
        snowRoughness: 0.76,
        tileScaleMul: 1.0,
        strataStepM: style.terraceStepM > 0 ? style.terraceStepM : 80,
        strataStrength: 0.44,
        strataColorA: scaleRgb(sand, 1.18, 1.05, 0.88),
        strataColorB: scaleRgb(rock, 0.58, 0.42, 0.38),
        heightContrast: 0.16,
        snowLineM: 1450,
      });
    case 'redwold':
    case 'glow-fen':
      return withCanopy({
        id: style.id,
        layers: useAlien
          ? ['xenomoss-lattice', 'alien-bark-plated', 'rock-broken', 'wet-mud']
          : ['moss', 'dry-soil', 'rock-broken', 'wet-mud'],
        snowLayer: 'ice',
        tints: [grass, mixRgb(grass, sand, 0.52), rock, scaleRgb(sand, 0.45, 0.4, 0.36)],
        roughness: useAlien ? [0.76, 0.82, 0.82, 0.38] : [0.72, 0.91, 0.82, 0.38],
        snowTint: mixRgb(snow, grass, 0.12),
        snowRoughness: 0.52,
        tileScaleMul: 1.0,
        strataStepM: 0,
        strataStrength: 0.0,
        strataColorA: [1, 1, 1],
        strataColorB: [1, 1, 1],
        heightContrast: 0.19,
        snowLineM: 760,
      });
    case 'blue-shelf':
      return withCanopy({
        id: style.id,
        layers: ['ice', 'scree', 'rock-smooth', 'wet-mud'],
        snowLayer: 'ice',
        tints: [
          mixRgb(snow, rock, 0.24),
          mixRgb(rock, snow, 0.3),
          rock,
          scaleRgb(rock, 0.58, 0.72, 0.85),
        ],
        roughness: [0.22, 0.76, 0.54, 0.28],
        snowTint: snow,
        snowRoughness: 0.32,
        tileScaleMul: 1.05,
        strataStepM: 64,
        strataStrength: 0.18,
        strataColorA: mixRgb(rock, snow, 0.45),
        strataColorB: scaleRgb(rock, 0.55, 0.65, 0.82),
        heightContrast: 0.17,
        snowLineM: 420,
      });
    case 'needle-sea':
    case 'ember-breach':
      return withCanopy({
        id: style.id,
        layers: useAlien
          ? ['sand', 'rock-broken', 'columnar-basalt', 'pebbles']
          : ['sand', 'rock-broken', 'rock-layered', 'pebbles'],
        snowLayer: 'ice',
        tints: [
          mixRgb(sand, grass, 0.38),
          mixRgb(rock, sand, 0.28),
          scaleRgb(rock, 0.88, 0.92, 0.96),
          scaleRgb(sand, 0.76, 0.78, 0.74),
        ],
        roughness: useAlien ? [0.88, 0.81, 0.68, 0.58] : [0.88, 0.81, 0.84, 0.58],
        snowTint: snow,
        snowRoughness: 0.48,
        tileScaleMul: 0.95,
        strataStepM: 48,
        strataStrength: 0.2,
        strataColorA: mixRgb(rock, sand, 0.35),
        strataColorB: scaleRgb(rock, 0.62, 0.64, 0.68),
        heightContrast: 0.16,
        snowLineM: 980,
      });
    case 'stillwater-pans':
      return withCanopy({
        id: style.id,
        layers: useAlien
          ? ['salt-crust', 'sand', 'monolith-relief', 'wet-mud']
          : ['salt-crust', 'sand', 'rock-smooth', 'wet-mud'],
        snowLayer: 'salt-crust',
        tints: [
          sand,
          mixRgb(sand, grass, 0.35),
          mixRgb(rock, sand, 0.4),
          scaleRgb(sand, 0.68, 0.72, 0.76),
        ],
        roughness: useAlien ? [0.68, 0.89, 0.52, 0.26] : [0.68, 0.89, 0.58, 0.26],
        snowTint: mixRgb(sand, snow, 0.6),
        snowRoughness: 0.6,
        tileScaleMul: 1.15,
        strataStepM: 0,
        strataStrength: 0.0,
        strataColorA: [1, 1, 1],
        strataColorB: [1, 1, 1],
        heightContrast: 0.22,
        snowLineM: 1800,
      });
    case 'machine-coast':
      return withCanopy({
        id: style.id,
        layers: useAlien
          ? ['builder-alloy-plate', 'monolith-relief', 'rock-smooth', 'pebbles']
          : ['rock-smooth', 'scree', 'rock-broken', 'pebbles'],
        snowLayer: 'ice',
        tints: [rock, mixRgb(rock, sand, 0.32), scaleRgb(rock, 0.85, 0.88, 0.92), sand],
        roughness: useAlien ? [0.36, 0.52, 0.56, 0.62] : [0.54, 0.82, 0.8, 0.62],
        snowTint: snow,
        snowRoughness: 0.44,
        tileScaleMul: 1.0,
        strataStepM: 0,
        strataStrength: 0.0,
        strataColorA: [1, 1, 1],
        strataColorB: [1, 1, 1],
        heightContrast: 0.16,
        snowLineM: 1350,
      });
    default: {
      // Covers `bloom-downs` and any future province JSON style generically from its offsets.
      const strataStepM = style.terraceStepM > 0 ? style.terraceStepM : 48;
      const loamTalus = mixRgb(rock, mixRgb(grass, sand, 0.28), 0.42);
      return withCanopy({
        id: style.id,
        layers: ['moss', 'dry-soil', 'rock-broken', 'wet-mud'],
        snowLayer: 'ice',
        tints: [
          grass,
          loamTalus,
          scaleRgb(rock, 0.88, 0.87, 0.86),
          scaleRgb(sand, 0.42, 0.39, 0.34),
        ],
        roughness: [0.76, 0.92, 0.84, 0.4],
        snowTint: snow,
        snowRoughness: 0.54,
        tileScaleMul: 1.0,
        strataStepM,
        strataStrength: style.terraceStepM > 0 ? 0.34 : 0.28,
        strataColorA: mixRgb(rock, sand, 0.32),
        strataColorB: scaleRgb(rock, 0.48, 0.46, 0.44),
        heightContrast: 0.15,
        snowLineM: 1450,
      });
    }
  }
}

const FALLBACK_BLOOM_STYLE: ProvinceStyleData = STYLE_BY_ID.get('bloom-downs') ?? {
  id: 'bloom-downs',
  name: 'Bloom downs',
  concept: '',
  drawWeight: 1,
  heightAmplitudeM: 250,
  ridgeWeight: 0.05,
  terraceStepM: 0,
  paletteOffsets: {},
};
const DEFAULT_PROVINCE_SET: ProvinceSurfaceSet = buildProvinceSurfaceSet(FALLBACK_BLOOM_STYLE);
const DEFAULT_TERRESTRIAL_SET: ProvinceSurfaceSet = buildProvinceSurfaceSet(FALLBACK_BLOOM_STYLE, {
  alienSurfaces: false,
});

const PROVINCE_CACHE = new Map<string, ProvinceSurfaceSet>(
  contentProvinceStyles.map((s) => [s.id, buildProvinceSurfaceSet(s)]),
);
const PROVINCE_TERRESTRIAL_CACHE = new Map<string, ProvinceSurfaceSet>(
  contentProvinceStyles.map((s) => [s.id, buildProvinceSurfaceSet(s, { alienSurfaces: false })]),
);

function maybeApplyMutation(
  set: ProvinceSurfaceSet,
  opts?: BuildProvinceSurfaceOptions,
): ProvinceSurfaceSet {
  if (!opts?.mutation && opts?.provinceMutations !== false) return set;
  return applyRingProvinceMutation(set, opts.mutation, {
    enabled: opts.provinceMutations ?? true,
    availableSurfaceCount: opts.alienSurfaces === false ? 13 : SURFACE_COUNT,
  });
}

/** Resolves the tinted `ProvinceSurfaceSet` for a province surface set, style object, or id string. */
export function resolveProvinceSurfaceSet(
  styleOrId?: string | ProvinceStyleData | ProvinceSurfaceSet,
  opts?: BuildProvinceSurfaceOptions,
): ProvinceSurfaceSet {
  const useAlien = opts?.alienSurfaces ?? true;
  if (!styleOrId)
    return maybeApplyMutation(useAlien ? DEFAULT_PROVINCE_SET : DEFAULT_TERRESTRIAL_SET, opts);
  if (typeof styleOrId === 'string') {
    const cache = useAlien ? PROVINCE_CACHE : PROVINCE_TERRESTRIAL_CACHE;
    return maybeApplyMutation(
      cache.get(styleOrId) ?? (useAlien ? DEFAULT_PROVINCE_SET : DEFAULT_TERRESTRIAL_SET),
      opts,
    );
  }
  if ('layers' in styleOrId) return maybeApplyMutation(styleOrId, opts);
  return maybeApplyMutation(buildProvinceSurfaceSet(styleOrId, opts), opts);
}

/** Returns unique surface ids ordered with the province's active slots first for streaming priority. */
export function prioritizedSurfaceIds(province: ProvinceSurfaceSet): SurfaceId[] {
  const seen = new Set<SurfaceId>();
  const out: SurfaceId[] = [];
  for (const id of [...province.layers, province.snowLayer, ...SURFACE_IDS]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export interface PackSurfaceUniformsOptions {
  readonly enabled: boolean;
  readonly quality: Quality;
  readonly province: ProvinceSurfaceSet;
  readonly stats?: Readonly<Partial<Record<SurfaceId, SurfaceStats>>>;
  /** Per-layer residency bit (`0` = flat average fallback, `1` = streamed texture resident). */
  readonly residentMask?: Readonly<Record<number, boolean>> | readonly boolean[];
  readonly triplanarCosStart?: number;
  readonly triplanarCosEnd?: number;
  readonly detailFadeStartM?: number;
  readonly detailFadeEndM?: number;
  readonly macroFadeStartM?: number;
  readonly macroFadeEndM?: number;
}

/** Packs `SurfaceMaterialUniforms` (736 bytes) into `out` (matching `terrain-material.wgsl`). */
export function packSurfaceUniforms(
  opts: PackSurfaceUniformsOptions,
  out: ArrayBuffer = new ArrayBuffer(SURFACE_UNIFORMS_BYTES),
): ArrayBuffer {
  if (out.byteLength < SURFACE_UNIFORMS_BYTES) {
    throw new RangeError(
      `packSurfaceUniforms: buffer too small (${out.byteLength} < ${SURFACE_UNIFORMS_BYTES})`,
    );
  }
  const f32 = new Float32Array(out, 0, SURFACE_UNIFORMS_WORDS);
  const u32 = new Uint32Array(out, 0, SURFACE_UNIFORMS_WORDS);
  const p = opts.province;
  const maxLayers = surfaceMaxLayersForQuality(opts.quality);
  const cosStart = opts.triplanarCosStart ?? 0.86;
  const cosEnd = opts.triplanarCosEnd ?? 0.64;

  // vec4 0: flags (enabledMix, maxLayers, triplanarCosStart, triplanarCosEnd)
  f32[0] = opts.enabled ? 1.0 : 0.0;
  f32[1] = maxLayers;
  f32[2] = cosStart;
  f32[3] = cosEnd;

  // vec4 1: distances (detailFadeStartM, detailFadeEndM, macroFadeStartM, macroFadeEndM)
  f32[4] = opts.detailFadeStartM ?? 45.0;
  f32[5] = opts.detailFadeEndM ?? 360.0;
  f32[6] = opts.macroFadeStartM ?? 180.0;
  f32[7] = opts.macroFadeEndM ?? 1600.0;

  // vec4 2: strata (strength, invStepM, heightContrast, snowLineM)
  f32[8] = p.strataStepM > 0 ? clamp01(p.strataStrength) : 0.0;
  f32[9] = p.strataStepM > 0 ? 1.0 / p.strataStepM : 0.0;
  f32[10] = Math.max(0.02, p.heightContrast);
  f32[11] = p.snowLineM;

  // vec4 3: strataColorA (rgb, snowRoughness)
  f32[12] = p.strataColorA[0];
  f32[13] = p.strataColorA[1];
  f32[14] = p.strataColorA[2];
  f32[15] = clamp01(p.snowRoughness);

  // vec4 4: strataColorB (rgb, provinceBlend = 0.65)
  f32[16] = p.strataColorB[0];
  f32[17] = p.strataColorB[1];
  f32[18] = p.strataColorB[2];
  f32[19] = 0.65;

  // vec4 5: snowColor (rgb, snowLayerIndex)
  f32[20] = p.snowTint[0];
  f32[21] = p.snowTint[1];
  f32[22] = p.snowTint[2];
  f32[23] = SURFACE_INDEX[p.snowLayer];

  // vec4 6: layerIds (u32 flat, slope, cliff, wet)
  u32[24] = SURFACE_INDEX[p.layers[0]];
  u32[25] = SURFACE_INDEX[p.layers[1]];
  u32[26] = SURFACE_INDEX[p.layers[2]];
  u32[27] = SURFACE_INDEX[p.layers[3]];

  // vec4 7..10: layerTint0..3 (linear rgb, target roughness)
  for (let i = 0; i < 4; i++) {
    const base = 28 + i * 4;
    const tint = p.tints[i] as Rgb;
    f32[base] = tint[0];
    f32[base + 1] = tint[1];
    f32[base + 2] = tint[2];
    f32[base + 3] = clamp01(p.roughness[i] ?? 0.8);
  }

  // vec4 11..42: surfaceMeta[32] (invTileSizeM, meanHeight, meanRoughness, resident)
  const tileMul = Math.max(0.1, p.tileScaleMul);
  for (let i = 0; i < SURFACE_META_SLOTS; i++) {
    const base = 44 + i * 4;
    if (i < SURFACE_COUNT) {
      const id = SURFACE_IDS[i] as SurfaceId;
      const st = opts.stats?.[id] ?? SURFACE_DEFAULTS[id];
      const resident = opts.residentMask?.[i] ? 1.0 : 0.0;
      f32[base] = 1.0 / Math.max(0.1, st.defaultTileSizeM * tileMul);
      f32[base + 1] = st.meanHeight;
      f32[base + 2] = st.meanRoughness;
      f32[base + 3] = resident;
    } else {
      f32[base] = 0.25;
      f32[base + 1] = 0.5;
      f32[base + 2] = 0.8;
      f32[base + 3] = 0.0;
    }
  }

  // vec4 43: canopyColorA (rgb: primary canopy tone, a: canopyStrength in [0, 1])
  const canopyA = p.canopyColorA ?? p.tints[0];
  const canopyB = p.canopyColorB ?? p.tints[1];
  const canopyStrength = clamp01(p.canopyStrength ?? 0);
  const canopyMaxAltM = Number.isFinite(p.canopyMaxAltM)
    ? Math.max(0, p.canopyMaxAltM as number)
    : Math.min(p.snowLineM, 800);
  f32[SURFACE_CANOPY_A_WORD] = canopyA[0];
  f32[SURFACE_CANOPY_A_WORD + 1] = canopyA[1];
  f32[SURFACE_CANOPY_A_WORD + 2] = canopyA[2];
  f32[SURFACE_CANOPY_A_WORD + 3] = canopyStrength;

  // vec4 44: canopyColorB (rgb: secondary grove/crown tone, a: canopyMaxAltM)
  f32[SURFACE_CANOPY_B_WORD] = canopyB[0];
  f32[SURFACE_CANOPY_B_WORD + 1] = canopyB[1];
  f32[SURFACE_CANOPY_B_WORD + 2] = canopyB[2];
  f32[SURFACE_CANOPY_B_WORD + 3] = canopyMaxAltM;
  // vec4 45: fogHueShift (signed aerial-perspective RGB tint in [-0.18, 0.18], 0 on canonical)
  const fog = normalizeFogHueShiftRgb(p.fogHueShiftRgb);
  f32[SURFACE_FOG_HUE_SHIFT_WORD] = fog[0];
  f32[SURFACE_FOG_HUE_SHIFT_WORD + 1] = fog[1];
  f32[SURFACE_FOG_HUE_SHIFT_WORD + 2] = fog[2];
  f32[SURFACE_FOG_HUE_SHIFT_WORD + 3] = 0;
  return out;
}
