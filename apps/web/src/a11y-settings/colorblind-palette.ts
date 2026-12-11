// Colour-blind-safe Okabe-Ito–derived dark-HUD palettes, non-colour SVG marker geometry helpers,
// and standard linear-sRGB Viénot/Machado colour-vision deficiency (CVD) simulation + Oklab
// perceptual separation utilities (`docs/design/30-accessibility.md`, Refs #4857).
// Pure, zero-DOM, zero-`innerHTML`, zero cold-boot impact (imported only by lazy panels & tests).

export type ColorVisionMode =
  | 'normal'
  | 'deuteranopia'
  | 'protanopia'
  | 'tritanopia'
  | 'achromatopsia';

export type MarkerShape = 'circle' | 'square' | 'diamond' | 'triangle' | 'cross';

export interface RgbTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface PaletteEntry {
  readonly id: string;
  readonly hex: string;
  readonly label: string;
  readonly glyph: string;
  readonly shape?: MarkerShape;
  readonly pattern?: string;
}

export interface MinimapPinToken extends PaletteEntry {
  readonly shape: MarkerShape;
  readonly radius: number;
}

export interface MinimapZoneToken extends PaletteEntry {
  readonly pattern: 'solid-thick' | 'dashed-mid' | 'solid-thin';
  readonly strokeWidth: number;
  readonly dashArray: string;
}

export interface AtlasMarkerToken extends PaletteEntry {
  readonly shape: MarkerShape;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly size: number;
}

export interface WeatherSeverityToken extends PaletteEntry {
  readonly pattern: 'solid' | 'dashed' | 'double';
  readonly border: string;
  readonly background: string;
}

/**
 * Okabe-Ito–derived tactical pin tokens for `?flags=ring-minimap`.
 * Every kind carries a unique SVG geometry (`square`, `diamond`, `triangle`, `cross`)
 * distinct from the circular explorer dot, so meaning never relies on colour alone.
 */
export const MINIMAP_PIN_PALETTE = Object.freeze({
  shelter: Object.freeze<MinimapPinToken>({
    id: 'shelter',
    hex: '#f0e442',
    label: 'Shelter',
    glyph: '■',
    shape: 'square',
    radius: 3.6,
  }),
  beacon: Object.freeze<MinimapPinToken>({
    id: 'beacon',
    hex: '#56b4e9',
    label: 'Beacon',
    glyph: '◆',
    shape: 'diamond',
    radius: 4.1,
  }),
  fauna: Object.freeze<MinimapPinToken>({
    id: 'fauna',
    hex: '#e69f00',
    label: 'Fauna',
    glyph: '▲',
    shape: 'triangle',
    radius: 4.0,
  }),
  transit: Object.freeze<MinimapPinToken>({
    id: 'transit',
    hex: '#cc79a7',
    label: 'Relay',
    glyph: '✚',
    shape: 'cross',
    radius: 4.1,
  }),
});

/**
 * Orbital day / twilight terminator / night ring segments for `?flags=ring-minimap`.
 * Differentiated by stroke width, dash pattern, and luminance as well as colour.
 */
export const MINIMAP_ZONE_PALETTE = Object.freeze({
  day: Object.freeze<MinimapZoneToken>({
    id: 'day',
    hex: '#f5c96b',
    label: 'Daylight',
    glyph: '☀',
    pattern: 'solid-thick',
    strokeWidth: 6.5,
    dashArray: 'none',
  }),
  terminator: Object.freeze<MinimapZoneToken>({
    id: 'terminator',
    hex: '#e69f00',
    label: 'Terminator',
    glyph: '◐',
    pattern: 'dashed-mid',
    strokeWidth: 6,
    dashArray: '4 2.5',
  }),
  night: Object.freeze<MinimapZoneToken>({
    id: 'night',
    hex: '#354d73',
    label: 'Night',
    glyph: '☾',
    pattern: 'solid-thin',
    strokeWidth: 4.5,
    dashArray: 'none',
  }),
});

/**
 * Okabe-Ito–derived SVG strip-map markers for `?flags=ring-atlas`.
 * Replaces the former mint (`#a7f3d0`) vs pink (`#f472b6`) circle-only markers with 4 distinct
 * SVG geometries and stronger deuteranopia separation (`0.1776 -> 0.2712` Oklab ΔE).
 */
export const ATLAS_MARKER_PALETTE = Object.freeze({
  stripLandmark: Object.freeze<AtlasMarkerToken>({
    id: 'strip-landmark',
    hex: '#56b4e9',
    label: 'Strip landmark',
    glyph: '■',
    shape: 'square',
    stroke: '#0c121a',
    strokeWidth: 1.1,
    size: 3.6,
  }),
  featureLandmark: Object.freeze<AtlasMarkerToken>({
    id: 'feature-landmark',
    hex: '#e69f00',
    label: 'Notable landmark',
    glyph: '▲',
    shape: 'triangle',
    stroke: '#0c121a',
    strokeWidth: 1.1,
    size: 4.2,
  }),
  explorer: Object.freeze<AtlasMarkerToken>({
    id: 'explorer',
    hex: '#0072b2',
    label: 'Explorer',
    glyph: '●',
    shape: 'circle',
    stroke: '#f8fafc',
    strokeWidth: 2,
    size: 6,
  }),
  target: Object.freeze<AtlasMarkerToken>({
    id: 'target',
    hex: '#f0e442',
    label: 'Selected target',
    glyph: '◆',
    shape: 'diamond',
    stroke: '#0c121a',
    strokeWidth: 1.5,
    size: 5.8,
  }),
});

/**
 * Colour-blind-safe weather severity badges for `?flags=weather` (`calm` / `watch` / `warning`).
 * Replaces the red/amber/green traffic-light trio with sky-blue / yellow / vivid vermilion plus
 * distinct geometric prefix glyphs (`●`, `▲`, `◆`) and border styles (`solid`, `dashed`, `double`).
 */
export const WEATHER_SEVERITY_PALETTE = Object.freeze({
  calm: Object.freeze<WeatherSeverityToken>({
    id: 'calm',
    hex: '#7dd3fc',
    label: 'Calm',
    glyph: '●',
    pattern: 'solid',
    border: 'rgba(125, 211, 252, 0.48)',
    background: 'rgba(12, 42, 68, 0.55)',
  }),
  watch: Object.freeze<WeatherSeverityToken>({
    id: 'watch',
    hex: '#f0e442',
    label: 'Watch',
    glyph: '▲',
    pattern: 'dashed',
    border: 'rgba(240, 228, 66, 0.78)',
    background: 'rgba(66, 56, 10, 0.55)',
  }),
  warning: Object.freeze<WeatherSeverityToken>({
    id: 'warning',
    hex: '#ff9666',
    label: 'Warning',
    glyph: '◆',
    pattern: 'double',
    border: 'rgba(255, 150, 102, 0.92)',
    background: 'rgba(74, 24, 12, 0.68)',
  }),
});

export interface SvgMarkerSpec {
  readonly tag: 'circle' | 'rect' | 'polygon' | 'path';
  readonly attrs: Readonly<Record<string, string | number>>;
}

function fmt(n: number): string {
  const safe = Number.isFinite(n) ? n : 0;
  return Number(safe.toFixed(2)).toString();
}

/**
 * Builds deterministic zero-`innerHTML` SVG tag + geometry attributes for any `MarkerShape`
 * centered at `(cx, cy)` with half-extent `size`.
 */
export function buildSvgMarkerSpec(
  shape: MarkerShape,
  cx: number,
  cy: number,
  size: number,
): SvgMarkerSpec {
  const x = Number.isFinite(cx) ? cx : 0;
  const y = Number.isFinite(cy) ? cy : 0;
  const r = Number.isFinite(size) && size > 0 ? size : 3.5;

  switch (shape) {
    case 'square': {
      const side = r * 1.85;
      const half = side * 0.5;
      return {
        tag: 'rect',
        attrs: {
          x: fmt(x - half),
          y: fmt(y - half),
          width: fmt(side),
          height: fmt(side),
          rx: '0.8',
        },
      };
    }
    case 'diamond': {
      const d = r * 1.15;
      return {
        tag: 'polygon',
        attrs: {
          points: `${fmt(x)},${fmt(y - d)} ${fmt(x + d)},${fmt(y)} ${fmt(x)},${fmt(y + d)} ${fmt(x - d)},${fmt(y)}`,
        },
      };
    }
    case 'triangle': {
      const topY = y - r * 1.15;
      const botY = y + r * 0.92;
      const halfW = r * 1.12;
      return {
        tag: 'polygon',
        attrs: {
          points: `${fmt(x)},${fmt(topY)} ${fmt(x + halfW)},${fmt(botY)} ${fmt(x - halfW)},${fmt(botY)}`,
        },
      };
    }
    case 'cross': {
      const arm = r * 1.1;
      const halfBar = r * 0.36;
      const d = [
        `M ${fmt(x - halfBar)} ${fmt(y - arm)}`,
        `H ${fmt(x + halfBar)}`,
        `V ${fmt(y - halfBar)}`,
        `H ${fmt(x + arm)}`,
        `V ${fmt(y + halfBar)}`,
        `H ${fmt(x + halfBar)}`,
        `V ${fmt(y + arm)}`,
        `H ${fmt(x - halfBar)}`,
        `V ${fmt(y + halfBar)}`,
        `H ${fmt(x - arm)}`,
        `V ${fmt(y - halfBar)}`,
        `H ${fmt(x - halfBar)}`,
        'Z',
      ].join(' ');
      return {
        tag: 'path',
        attrs: { d },
      };
    }
    default:
      return {
        tag: 'circle',
        attrs: {
          cx: fmt(x),
          cy: fmt(y),
          r: fmt(r),
        },
      };
  }
}

/** Parses `#RGB` or `#RRGGBB` into 0..255 sRGB channels. */
export function parseHexRgb(hex: string): RgbTuple {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  if (clean.length === 3) {
    const r = Number.parseInt((clean[0] ?? '0') + (clean[0] ?? '0'), 16);
    const g = Number.parseInt((clean[1] ?? '0') + (clean[1] ?? '0'), 16);
    const b = Number.parseInt((clean[2] ?? '0') + (clean[2] ?? '0'), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b };
  }
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b };
  }
  return { r: 0, g: 0, b: 0 };
}

function srgbByteToLinear(v: number): number {
  const s = Math.max(0, Math.min(1, v / 255));
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbByte(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

// Standard linear-sRGB dichromacy simulation matrices (Viénot, Brettel & Mollon 1999 / Machado 2009 severe).
const CVD_MATRICES: Readonly<
  Record<
    Exclude<ColorVisionMode, 'normal'>,
    readonly [number, number, number, number, number, number, number, number, number]
  >
> = {
  deuteranopia: [0.29031, 0.70969, 0.0, 0.29031, 0.70969, 0.0, -0.02197, 0.02197, 1.0],
  protanopia: [0.10889, 0.89111, 0.0, 0.10889, 0.89111, 0.0, 0.00447, -0.00447, 1.0],
  tritanopia: [1.0, 0.15236, -0.15236, 0.0, 0.86717, 0.13283, 0.0, 0.86717, 0.13283],
  achromatopsia: [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722],
};

/** Simulates how `hex` appears under the requested colour-vision mode (linearized sRGB). */
export function simulateColorVision(hex: string, mode: ColorVisionMode): RgbTuple {
  const rgb = parseHexRgb(hex);
  if (mode === 'normal') return rgb;
  const lr = srgbByteToLinear(rgb.r);
  const lg = srgbByteToLinear(rgb.g);
  const lb = srgbByteToLinear(rgb.b);
  const m = CVD_MATRICES[mode];
  return {
    r: linearToSrgbByte(m[0] * lr + m[1] * lg + m[2] * lb),
    g: linearToSrgbByte(m[3] * lr + m[4] * lg + m[5] * lb),
    b: linearToSrgbByte(m[6] * lr + m[7] * lg + m[8] * lb),
  };
}

/** Computes WCAG 2.2 relative luminance in `[0, 1]` for a hex colour. */
export function relativeLuminanceHex(hex: string): number {
  const { r, g, b } = parseHexRgb(hex);
  return 0.2126 * srgbByteToLinear(r) + 0.7152 * srgbByteToLinear(g) + 0.0722 * srgbByteToLinear(b);
}

/** Computes WCAG 2.2 contrast ratio between two hex colours (`1..21`). */
export function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminanceHex(fgHex);
  const l2 = relativeLuminanceHex(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Converts an sRGB tuple to Björn Ottosson's perceptually uniform Oklab `(L, a, b)`. */
export function rgbToOklab(rgb: RgbTuple): readonly [number, number, number] {
  const r = srgbByteToLinear(rgb.r);
  const g = srgbByteToLinear(rgb.g);
  const b = srgbByteToLinear(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Computes perceptual Oklab Euclidean distance between two hex colours under `mode`. */
export function perceptualColorDistance(
  hexA: string,
  hexB: string,
  mode: ColorVisionMode = 'normal',
): number {
  const a = rgbToOklab(simulateColorVision(hexA, mode));
  const b = rgbToOklab(simulateColorVision(hexB, mode));
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export interface PaletteAuditFailure {
  readonly kind: 'contrast' | 'duplicate-indicator' | 'cvd-separation';
  readonly message: string;
}

export interface PaletteAuditOptions {
  readonly minContrast?: number;
  readonly minCvdDistance?: number;
  readonly cvdModes?: readonly ColorVisionMode[];
}

/**
 * Audits a categorical UI palette against Design 30 accessibility requirements:
 * 1. Every entry meets minimum WCAG contrast against `bgHex`.
 * 2. Every entry in the group has a unique non-colour `shape` or `pattern` (plus non-empty `glyph` & `label`).
 * 3. Every pair remains perceptually separable across all requested CVD modes.
 */
export function auditPaletteColorblindSafety(
  entries: readonly PaletteEntry[],
  bgHex: string,
  opts: PaletteAuditOptions = {},
): PaletteAuditFailure[] {
  const minContrast = opts.minContrast ?? 3.0;
  const minCvdDistance = opts.minCvdDistance ?? 0.08;
  const modes: readonly ColorVisionMode[] = opts.cvdModes ?? [
    'normal',
    'deuteranopia',
    'protanopia',
    'tritanopia',
  ];
  const failures: PaletteAuditFailure[] = [];
  const seenIndicators = new Map<string, string>();

  for (const entry of entries) {
    const contrast = wcagContrastRatio(entry.hex, bgHex);
    if (contrast < minContrast) {
      failures.push({
        kind: 'contrast',
        message: `${entry.id} (${entry.hex} on ${bgHex}) contrast ${contrast.toFixed(2)} < ${minContrast}`,
      });
    }
    const indicator = entry.shape ?? entry.pattern ?? '';
    if (!indicator || !entry.glyph.trim() || !entry.label.trim()) {
      failures.push({
        kind: 'duplicate-indicator',
        message: `${entry.id} is missing a required non-colour shape/pattern, glyph, or label`,
      });
    } else if (seenIndicators.has(indicator)) {
      failures.push({
        kind: 'duplicate-indicator',
        message: `${entry.id} shares non-colour indicator "${indicator}" with ${seenIndicators.get(indicator)}`,
      });
    } else {
      seenIndicators.set(indicator, entry.id);
    }
  }

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (!a || !b) continue;
      for (const mode of modes) {
        const dist = perceptualColorDistance(a.hex, b.hex, mode);
        if (dist < minCvdDistance) {
          failures.push({
            kind: 'cvd-separation',
            message: `${a.id} (${a.hex}) vs ${b.id} (${b.hex}) Oklab distance ${dist.toFixed(4)} < ${minCvdDistance} under ${mode}`,
          });
        }
      }
    }
  }

  return failures;
}
