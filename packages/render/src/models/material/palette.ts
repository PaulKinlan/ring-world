// Culture palettes: who built a model decides its colours. Models store no colour (decision
// 2026-12-08-hybrid-surface-textures); each vertex carries a material id 0..7 and the shader
// looks it up here. The meaning of each id is a slot convention shared with the asset tasks
// (proposed decision 2026-12-09-model-material-slots).
import { MODEL_KINDS, MODEL_LIMITS, type Rgb } from '@arcward/core';
import { seededStream, seedToU32 } from './hash.ts';

/** Most material ids in one model, over every kind (8 today; the palette has one colour each). */
export const MODEL_MAX_MATERIALS = Math.max(
  ...MODEL_KINDS.map((k) => MODEL_LIMITS[k].maxMaterials),
);

/** What each material id means. Asset generators write these ids into `masks.materialId`. */
export const MODEL_MATERIAL_SLOTS = [
  'primary', // main painted or finished body
  'secondary', // second body colour, panels, bands
  'accent', // strong colour used sparingly
  'metal', // bare structural metal (also the undercoat that edge wear reveals)
  'trim', // dark trim, seals, grips
  'stone', // stone, ceramic, cast material
  'marking', // glyphs, stripes, painted markings
  'glass', // glass, lenses, dark polished panels
] as const;

export type ModelMaterialSlot = (typeof MODEL_MATERIAL_SLOTS)[number];

export interface SlotFinish {
  readonly roughness: number;
  readonly metallic: number;
}

/** Surface finish per slot, the same for every culture. */
export const MODEL_SLOT_FINISH: readonly SlotFinish[] = [
  { roughness: 0.55, metallic: 0 },
  { roughness: 0.6, metallic: 0 },
  { roughness: 0.45, metallic: 0 },
  { roughness: 0.35, metallic: 1 },
  { roughness: 0.72, metallic: 0 },
  { roughness: 0.86, metallic: 0 },
  { roughness: 0.5, metallic: 0 },
  { roughness: 0.08, metallic: 0 },
];

/** Metal families a culture can build with (linear RGB albedo, i.e. F0 for metals). */
const METALS: readonly Rgb[] = [
  [0.56, 0.57, 0.58], // steel
  [0.62, 0.43, 0.24], // bronze
  [0.72, 0.56, 0.3], // brass
  [0.6, 0.38, 0.3], // copper alloy
  [0.52, 0.5, 0.47], // titanium
  [0.66, 0.66, 0.7], // aluminium
];

/** Colour harmonies, as hue offsets (turns) of secondary and accent from the base hue. */
const SCHEMES: readonly (readonly [number, number])[] = [
  [0.06, 0.5], // analogous body, complementary accent
  [0.0, 0.33], // monochrome body, triadic accent
  [0.5, 0.08], // split body, warm accent
  [-0.08, 0.58], // analogous the other way
];

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** HSV in sRGB space to linear RGB. `h` in turns. */
export function hsvToLinear(h: number, s: number, v: number): Rgb {
  const hh = (((h % 1) + 1) % 1) * 6;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const rgb: [number, number, number] =
    i === 0
      ? [v, t, p]
      : i === 1
        ? [q, v, p]
        : i === 2
          ? [p, v, t]
          : i === 3
            ? [p, q, v]
            : i === 4
              ? [t, p, v]
              : [v, p, q];
  return [srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2])];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * The eight linear RGB base colours of one builder culture, indexed by material id
 * (`MODEL_MATERIAL_SLOTS`). Deterministic: the same seed always gives the same palette.
 */
export function culturePalette(seed: number | bigint): Rgb[] {
  const next = seededStream(seedToU32(seed));
  const baseHue = next();
  const scheme = SCHEMES[Math.floor(next() * SCHEMES.length)] ?? SCHEMES[0];
  const [secondOff, accentOff] = scheme ?? [0.06, 0.5];
  // Cultures differ in how much colour they use: some paint boldly, most stay muted.
  const boldness = next() ** 1.6;
  const bodySat = lerp(0.18, 0.62, boldness);
  const bodyVal = lerp(0.48, 0.78, next());
  const metal = METALS[Math.floor(next() * METALS.length)] ?? METALS[0] ?? [0.56, 0.57, 0.58];
  const stoneWarm = next() < 0.65;

  const out: Rgb[] = [
    hsvToLinear(baseHue, bodySat, bodyVal),
    hsvToLinear(baseHue + secondOff, bodySat * lerp(0.4, 0.9, next()), lerp(0.35, 0.85, next())),
    hsvToLinear(baseHue + accentOff, lerp(0.55, 0.9, next()), lerp(0.6, 0.88, next())),
    metal,
    hsvToLinear(baseHue, lerp(0.05, 0.25, next()), lerp(0.14, 0.26, next())),
    hsvToLinear(stoneWarm ? 0.08 : 0.58, lerp(0.06, 0.2, next()), lerp(0.62, 0.82, next())),
    hsvToLinear(baseHue + accentOff + lerp(-0.05, 0.05, next()), lerp(0.1, 0.5, next()), 0.92),
    hsvToLinear(baseHue + 0.5, lerp(0.2, 0.5, next()), lerp(0.12, 0.2, next())),
  ];
  if (out.length !== MODEL_MAX_MATERIALS) throw new Error('palette must have one colour per slot');
  return out;
}
