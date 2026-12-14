// Province palette, material slot finish, and star-class sunlight helpers using `@arcward/worldgen` (#5860).
import type { Condition, Rgb, StarClass } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';

interface SculptProvinceOption {
  readonly id: string;
  readonly name: string;
}

interface SculptStarOption {
  readonly id: StarClass;
  readonly label: string;
  readonly colorRGB: Rgb;
}

interface SculptPaletteUniformData {
  readonly slots: readonly (readonly [number, number, number, number])[];
  readonly dustRgb: Rgb;
  readonly dustAmount: number;
  readonly coverRgb: Rgb;
  readonly coverPeak: number;
}

export const SCULPT_STAR_OPTIONS: readonly SculptStarOption[] = [
  { id: 'yellow', label: 'Yellow (G2V)', colorRGB: [1.0, 0.882, 0.828] },
  { id: 'orange', label: 'Orange (K4V)', colorRGB: [1.0, 0.732, 0.503] },
  { id: 'red', label: 'Red (M2V)', colorRGB: [1.0, 0.522, 0.195] },
  { id: 'white', label: 'White (A5V)', colorRGB: [0.829, 0.842, 1.0] },
  { id: 'binary', label: 'Binary (G+K)', colorRGB: [1.0, 0.901, 0.876] },
];

const DEFAULT_SLOT_COLORS: readonly Rgb[] = [
  [0.29, 0.44, 0.62], // primary
  [0.62, 0.68, 0.74], // secondary
  [0.92, 0.56, 0.16], // accent
  [0.56, 0.57, 0.58], // metal
  [0.14, 0.16, 0.19], // trim
  [0.54, 0.52, 0.47], // stone
  [0.86, 0.88, 0.91], // marking
  [0.11, 0.22, 0.3], // glass
];

const SLOT_FINISH: readonly { readonly roughness: number; readonly metallic: number }[] = [
  { roughness: 0.55, metallic: 0 },
  { roughness: 0.6, metallic: 0 },
  { roughness: 0.45, metallic: 0 },
  { roughness: 0.35, metallic: 1 },
  { roughness: 0.72, metallic: 0 },
  { roughness: 0.86, metallic: 0 },
  { roughness: 0.5, metallic: 0 },
  { roughness: 0.08, metallic: 0 },
];

const CONDITION_WEAR: Readonly<Record<Condition, number>> = {
  pristine: 0.06,
  weathered: 0.36,
  failing: 0.68,
  wrecked: 0.94,
};

let cachedCtx: ReturnType<typeof ringContext> | null = null;
function getRefRingContext(): ReturnType<typeof ringContext> {
  if (!cachedCtx) cachedCtx = ringContext(ringSpecFromName('alder').spec);
  return cachedCtx;
}

export function listSculptProvinces(): readonly SculptProvinceOption[] {
  return getRefRingContext().provinceStyles.map((entry) => ({
    id: entry.data.id,
    name: entry.data.name,
  }));
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function addOffset(base: Rgb, off: Rgb | undefined, scale = 1): Rgb {
  if (!off) return base;
  return [
    clamp01(base[0] + off[0] * scale),
    clamp01(base[1] + off[1] * scale),
    clamp01(base[2] + off[2] * scale),
  ];
}

/** Computes linear PBR material slots & province cover look driven by `@arcward/worldgen` provinces. */
export function buildSculptProvincePalette(provinceId: string): SculptPaletteUniformData {
  const ctx = getRefRingContext();
  const entry = ctx.provinceStyles.find((p) => p.data.id === provinceId) ?? ctx.provinceStyles[0];
  const style = entry?.data;

  const findMatRgb = (key: string, fallback: Rgb): Rgb => {
    for (const m of ctx.materialsById) {
      if (m?.key === key) return m.baseColorRGB;
    }
    return fallback;
  };

  const rockMat = findMatRgb('rock', [0.46, 0.45, 0.42]);
  const grassMat = findMatRgb('grass', [0.24, 0.42, 0.2]);
  const sandMat = findMatRgb('sand', [0.68, 0.58, 0.4]);
  const snowMat = findMatRgb('snow', [0.85, 0.89, 0.94]);

  const offsets = style?.paletteOffsets ?? {};
  const fallbackRgb: Rgb = [0.5, 0.5, 0.5];
  const primaryTint = addOffset(DEFAULT_SLOT_COLORS[0] ?? fallbackRgb, offsets.rock, 0.65);
  const secondaryTint = addOffset(DEFAULT_SLOT_COLORS[1] ?? fallbackRgb, offsets.grass, 0.45);
  const accentTint = mixRgb(DEFAULT_SLOT_COLORS[2] ?? fallbackRgb, sandMat, 0.25);
  const stoneTint = addOffset(rockMat, offsets.rock, 0.9);

  const rawColors: readonly Rgb[] = [
    primaryTint,
    secondaryTint,
    accentTint,
    DEFAULT_SLOT_COLORS[3] ?? fallbackRgb,
    DEFAULT_SLOT_COLORS[4] ?? fallbackRgb,
    stoneTint,
    DEFAULT_SLOT_COLORS[6] ?? fallbackRgb,
    DEFAULT_SLOT_COLORS[7] ?? fallbackRgb,
  ];

  const slots = rawColors.map((rgb, i) => {
    const fin = SLOT_FINISH[i] ?? { roughness: 0.55, metallic: 0 };
    const packed = fin.metallic > 0.5 ? 10 + fin.roughness : fin.roughness;
    return [rgb[0], rgb[1], rgb[2], packed] as const;
  });

  const sid = style?.id ?? '';
  const isCold = sid.includes('glacial') || sid.includes('ice') || sid.includes('alpine');
  const isArid = sid.includes('dune') || sid.includes('salar') || sid.includes('mesa');
  const dustRgb = isArid ? addOffset(sandMat, offsets.sand) : addOffset(rockMat, offsets.rock);
  const coverRgb = isCold ? snowMat : isArid ? sandMat : addOffset(grassMat, offsets.grass);

  return {
    slots,
    dustRgb,
    dustAmount: isArid ? 0.52 : 0.26,
    coverRgb,
    coverPeak: isCold ? 0.85 : isArid ? 0.58 : 0.45,
  };
}

export function computeSunLightUniforms(
  starId: StarClass,
  dayFrac: number,
  condition: Condition,
): {
  readonly sunDir: readonly [number, number, number];
  readonly wearAmount: number;
  readonly sunRgb: Rgb;
} {
  const star = SCULPT_STAR_OPTIONS.find((s) => s.id === starId) ?? SCULPT_STAR_OPTIONS[0];
  const az = (dayFrac - 0.5) * Math.PI * 1.4;
  const elev = 0.22 + Math.sin(Math.max(0.05, Math.min(0.95, dayFrac)) * Math.PI) * 0.95;
  const x = Math.cos(az) * Math.cos(elev);
  const y = Math.sin(elev);
  const z = Math.sin(az) * Math.cos(elev);
  const inv = 1 / Math.hypot(x, y, z);
  const rgb: Rgb = star?.colorRGB ?? [1.0, 0.882, 0.828];
  return {
    sunDir: [x * inv, y * inv, z * inv],
    wearAmount: CONDITION_WEAR[condition] ?? 0.06,
    sunRgb: [rgb[0] * 1.85, rgb[1] * 1.85, rgb[2] * 1.85],
  };
}
