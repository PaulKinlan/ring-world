// Pure composition geometry, lighting presets, aspect-ratio letterbox math, postcard Canvas2D
// composer, 20+ dynamic generator & O'Neill Option B strip metadata, live bearing stamp, shot-card
// export, and collision-free `Alt+Shift+9` hotkey guards for `?flags=photo-studio` (v4).
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { tAt } from '../world.ts';

export type PhotoStudioHabitatClass = 'Ringworld' | 'Island Three' | 'Rama';

export const PHOTO_STUDIO_FLAG = 'photo-studio';
export const PHOTO_STUDIO_HOTKEY = 'Alt+Shift+9';
export const PHOTO_STUDIO_EVENT = 'arcward:photo-studio';
/** Maximum O'Neill Option B land+window strip pairs supported by Photo Studio stamps. */
export const MAX_PHOTO_STUDIO_OPTION_B_PAIRS = 12;
/** Maximum sanitized character length for dynamic labels in Shot Cards and PNG stamps. */
export const MAX_PHOTO_STUDIO_LABEL_CHARS = 96;

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe display. */
export function sanitizePhotoStudioText(
  raw: unknown,
  maxLen: number = MAX_PHOTO_STUDIO_LABEL_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Validates an origin strictly as `http:` or `https:`, rejecting `javascript:`/`file:`/`data:` & control chars. */
export function resolvePhotoStudioOrigin(rawOrigin: unknown): string {
  if (typeof rawOrigin !== 'string') return 'https://arcward.app';
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null' || hasControlChars(trimmed)) return 'https://arcward.app';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'https://arcward.app';
    return parsed.origin === 'null' ? 'https://arcward.app' : parsed.origin;
  } catch {
    return 'https://arcward.app';
  }
}

function addModFinite(a: number, b: number, mod: number): number {
  const half = mod - a;
  return b >= half ? b - half : a + b;
}

function mulModFinite(a: number, k: number, mod: number): number {
  let acc = 0;
  let base = floorMod(a, mod);
  let rem = Math.trunc(k);
  while (rem > 0) {
    if (rem % 2 === 1) acc = addModFinite(acc, base, mod);
    base = addModFinite(base, base, mod);
    rem = Math.floor(rem / 2);
  }
  return acc;
}

/** Wraps `(pos.ts0, pos.s)` into `[0, circumferenceM)` without IEEE-754 overflow on huge `ts0`/`s`. */
export function wrapPhotoStudioAbsS(
  pos: RingPos | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tileWrapped = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const sWrapped = floorMod(s, circumferenceM);
  const result = addModFinite(tileWrapped, sWrapped, circumferenceM);
  return result === 0 ? 0 : result;
}

export type PhotoStudioGuide = 'off' | 'thirds' | 'golden-spiral' | 'horizon-crosshair';
export type PhotoStudioAspect = 'full' | '16:9' | '21:9' | '4:3' | '1:1';
export type PhotoStudioLightingId =
  | 'golden-dawn'
  | 'high-noon'
  | 'amber-dusk'
  | 'twilight'
  | 'archlight-night';

export interface PhotoStudioLightingPreset {
  readonly id: PhotoStudioLightingId;
  readonly label: string;
  readonly summary: string;
  /** Ring-day fraction in `[0, 1)` forwarded through `timeForT` on solo `/r/` worlds. */
  readonly dayFraction: number;
}

export interface PhotoStudioAspectOption {
  readonly id: PhotoStudioAspect;
  readonly label: string;
  /** Target `width / height` ratio, or `null` for full native viewport. */
  readonly ratio: number | null;
  readonly slug: string;
}

export interface PhotoStudioGuideOption {
  readonly id: PhotoStudioGuide;
  readonly label: string;
}

export interface PhotoStudioState {
  readonly open: boolean;
  readonly guide: PhotoStudioGuide;
  readonly aspect: PhotoStudioAspect;
  readonly lighting: PhotoStudioLightingId | null;
  readonly stampEnabled: boolean;
  readonly sharedWorld: boolean;
  readonly status: string;
}

export const PHOTO_STUDIO_GUIDES: readonly PhotoStudioGuideOption[] = [
  { id: 'off', label: 'Off' },
  { id: 'thirds', label: 'Rule of Thirds' },
  { id: 'golden-spiral', label: 'Golden Spiral' },
  { id: 'horizon-crosshair', label: 'Horizon Crosshair' },
];

export const PHOTO_STUDIO_ASPECTS: readonly PhotoStudioAspectOption[] = [
  { id: 'full', label: 'Full', ratio: null, slug: 'full' },
  { id: '16:9', label: '16:9', ratio: 16 / 9, slug: '16x9' },
  { id: '21:9', label: '21:9 Cinema', ratio: 21 / 9, slug: '21x9' },
  { id: '4:3', label: '4:3 Classic', ratio: 4 / 3, slug: '4x3' },
  { id: '1:1', label: '1:1 Square', ratio: 1, slug: '1x1' },
];

export const PHOTO_STUDIO_LIGHTING_PRESETS: readonly PhotoStudioLightingPreset[] = [
  {
    id: 'golden-dawn',
    label: 'Dawn',
    summary: 'Low warm sunrise across valleys, valley mist and rimwalls',
    dayFraction: 0.255,
  },
  {
    id: 'high-noon',
    label: 'High Noon',
    summary: 'Crisp zenith sun revealing coastal bathymetry and O’Neill sunbeams',
    dayFraction: 0.5,
  },
  {
    id: 'amber-dusk',
    label: 'Golden Hour',
    summary: 'Long golden-hour shadows, sun-shafts and warm horizon haze',
    dayFraction: 0.745,
  },
  {
    id: 'twilight',
    label: 'Twilight',
    summary: 'Deep blue-hour Belt of Venus, noctilucent clouds and shoreline lights',
    dayFraction: 0.785,
  },
  {
    id: 'archlight-night',
    label: 'Archlight',
    summary: 'Starfield canopy illuminated by the overhead arch and bioluminescent shores',
    dayFraction: 0.02,
  },
];

/** Rule-of-thirds grid coordinates inside a `0..1000` normalized SVG viewBox. */
export const RULE_OF_THIRDS_LINES: readonly {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}[] = [
  { x1: 333.33, y1: 0, x2: 333.33, y2: 1000 },
  { x1: 666.67, y1: 0, x2: 666.67, y2: 1000 },
  { x1: 0, y1: 333.33, x2: 1000, y2: 333.33 },
  { x1: 0, y1: 666.67, x2: 1000, y2: 666.67 },
];

/** Golden-ratio (`1.618:1`) SVG viewBox (`1618 × 1000`) Fibonacci subdivision & spiral geometry. */
export const GOLDEN_SPIRAL_VIEWBOX = '0 0 1618 1000';

export const GOLDEN_SPIRAL_DIVIDERS: readonly {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}[] = [
  { x1: 1000, y1: 0, x2: 1000, y2: 1000 },
  { x1: 1000, y1: 618, x2: 1618, y2: 618 },
  { x1: 1236, y1: 618, x2: 1236, y2: 1000 },
  { x1: 1000, y1: 764, x2: 1236, y2: 764 },
  { x1: 1146, y1: 618, x2: 1146, y2: 764 },
];

/** Continuous quarter-arc logarithmic-approximating Fibonacci spiral across `0 0 1618 1000`. */
export const GOLDEN_SPIRAL_PATH_D =
  'M 0 1000 A 1000 1000 0 0 1 1000 0 A 618 618 0 0 1 1618 618 A 382 382 0 0 1 1236 1000 A 236 236 0 0 1 1000 764 A 146 146 0 0 1 1146 618 A 90 90 0 0 1 1236 708';

/** Horizon Crosshair guide geometry inside a `0..1000` normalized SVG viewBox (center reticle + horizon & zenith axes). */
export const HORIZON_CROSSHAIR_RING_R = 72;

export const HORIZON_CROSSHAIR_LINES: readonly {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}[] = [
  // Left & right horizon level arms (leaving open gap around center reticle)
  { x1: 60, y1: 500, x2: 416, y2: 500 },
  { x1: 584, y1: 500, x2: 940, y2: 500 },
  // Upper & lower zenith/nadir plumb arms
  { x1: 500, y1: 80, x2: 500, y2: 416 },
  { x1: 500, y1: 584, x2: 500, y2: 920 },
  // Horizon quarter ticks for aligning Ringworld arch or O'Neill window ribs
  { x1: 250, y1: 482, x2: 250, y2: 518 },
  { x1: 750, y1: 482, x2: 750, y2: 518 },
  // Fine center crosshair ticks
  { x1: 478, y1: 500, x2: 522, y2: 500 },
  { x1: 500, y1: 478, x2: 500, y2: 522 },
];

export interface LetterboxCrop {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly barTopPx: number;
  readonly barBottomPx: number;
  readonly barLeftPx: number;
  readonly barRightPx: number;
  readonly ratio: number;
}

/** True when `pathname` targets a shared multiplayer world (`/w` or `/w/...`). */
export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  const trimmed = pathname.trim();
  return trimmed === '/w' || trimmed.startsWith('/w/');
}

/**
 * Computes exact source crop rectangle and viewport letterbox matte bars for a target aspect mode
 * without distorting the underlying frame.
 */
export function computeLetterboxCrop(
  width: number,
  height: number,
  aspect: PhotoStudioAspect,
): LetterboxCrop {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1280;
  const safeH = Number.isFinite(height) && height > 0 ? height : 720;
  const opt = PHOTO_STUDIO_ASPECTS.find((a) => a.id === aspect);
  const targetRatio = opt?.ratio ?? null;
  if (targetRatio === null) {
    return {
      sx: 0,
      sy: 0,
      sw: safeW,
      sh: safeH,
      barTopPx: 0,
      barBottomPx: 0,
      barLeftPx: 0,
      barRightPx: 0,
      ratio: safeW / safeH,
    };
  }

  const currentRatio = safeW / safeH;
  if (Math.abs(currentRatio - targetRatio) < 1e-4) {
    return {
      sx: 0,
      sy: 0,
      sw: safeW,
      sh: safeH,
      barTopPx: 0,
      barBottomPx: 0,
      barLeftPx: 0,
      barRightPx: 0,
      ratio: targetRatio,
    };
  }

  if (currentRatio > targetRatio) {
    // Pillarboxed (bars left & right)
    const sw = Math.max(1, Math.round(safeH * targetRatio));
    const totalBars = Math.max(0, safeW - sw);
    const left = Math.floor(totalBars / 2);
    const right = totalBars - left;
    return {
      sx: left,
      sy: 0,
      sw,
      sh: safeH,
      barTopPx: 0,
      barBottomPx: 0,
      barLeftPx: left,
      barRightPx: right,
      ratio: targetRatio,
    };
  }

  // Letterboxed (bars top & bottom)
  const sh = Math.max(1, Math.round(safeW / targetRatio));
  const totalBars = Math.max(0, safeH - sh);
  const top = Math.floor(totalBars / 2);
  const bottom = totalBars - top;
  return {
    sx: 0,
    sy: top,
    sw: safeW,
    sh,
    barTopPx: top,
    barBottomPx: bottom,
    barLeftPx: 0,
    barRightPx: 0,
    ratio: targetRatio,
  };
}

export interface PostcardStampMeta {
  readonly worldName: string;
  readonly ringKey: string;
  readonly habitatPreset: string;
  readonly habitatClass: PhotoStudioHabitatClass;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly stripLabel: string | null;
  readonly stripKind: 'land' | 'window' | 'continuous' | null;
  readonly contextBadges: readonly string[];
  readonly altitudeLabel: string;
  readonly bearingDeg: number;
  readonly bearingLabel: string;
  readonly gravityLabel: string | null;
  readonly localTimeLabel: string;
  readonly posS: number;
  readonly posU: number;
  readonly captionLine: string;
  readonly filename: string;
}

const KNOWN_GENERATOR_LABELS: Record<string, string> = {
  'ring-v1': 'Ring Continents',
  'archipelago-v1': 'Archipelago',
  'canyon-rift-v1': 'Canyon Rift',
  'alpine-fjord-v1': 'Alpine Fjord',
  'terraced-garden-v1': 'Terraced Garden',
  'volcanic-caldera-v1': 'Volcanic Caldera',
  'coral-atoll-v1': 'Coral Atoll',
  'desert-dunes-v1': 'Desert Dunes',
  'glacial-icecap-v1': 'Glacial Icecap',
  'fist-of-god-v1': 'Fist of God',
  'karst-towers-v1': 'Karst Towers',
  'braided-delta-v1': 'Braided Delta',
  'mesa-buttes-v1': 'Mesa Buttes',
  'basalt-columns-v1': 'Basalt Columns',
  'salt-flats-v1': 'Mirror Salt Flats',
  'cloud-forest-v1': 'Cloud Forest',
  'badlands-hoodoos-v1': 'Painted Badlands & Hoodoos',
  'glacial-lagoons-v1': 'Iceberg Glacial Lagoons',
  'oneill-habitat-v1': "O'Neill Habitat",
  'oneill-banded-v1': "O'Neill Banded 3+3",
  'oneill-valley-v1': "O'Neill Valley",
  'rama-sea-v1': 'Rama Sea',
};

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Formats camera yaw in radians to a 000°–359° compass bearing with 8-point cardinal label. */
export function formatBearingLabel(yawRad: number | undefined): {
  readonly bearingDeg: number;
  readonly bearingLabel: string;
} {
  const safeYaw = typeof yawRad === 'number' && Number.isFinite(yawRad) ? yawRad : 0;
  const deg = Math.round(floorMod((safeYaw * 180) / Math.PI, 360)) % 360;
  const cardinal = COMPASS_8[Math.round(deg / 45) % 8] ?? 'N';
  return {
    bearingDeg: deg,
    bearingLabel: `${String(deg).padStart(3, '0')}° ${cardinal}`,
  };
}

/**
 * Resolves O'Neill Option B band-pair count normalizing both even (`bands: 6`) and odd (`bands: 3`)
 * specs (and defaulted `oneill-banded-v1`) to `3` pairs (`6` alternating `3L+3W` strips), capped
 * at `MAX_PHOTO_STUDIO_OPTION_B_PAIRS` (`12`); returns `0` for Open Rings & Option A (`bands < 2`).
 */
export function resolvePhotoStudioBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const floored = Math.floor(raw);
    if (floored < 2) return 0;
    return Math.min(MAX_PHOTO_STUDIO_OPTION_B_PAIRS, floored % 2 === 0 ? floored / 2 : floored);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1') return 3;
  return 0;
}

/** Classifies habitat geometry cleanly as `'Ringworld'`, `'Island Three'`, or `'Rama'`. */
export function resolvePhotoStudioHabitatClass(
  spec:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'radiusM' | 'circumferenceM'>
    | null
    | undefined,
): PhotoStudioHabitatClass {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return 'Ringworld';
  }
  const gen = (spec.generator ?? '').trim().toLowerCase();
  const radiusM = Number.isFinite(spec.radiusM) ? spec.radiusM : 0;
  const circM = Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 0;
  const bandPairs = resolvePhotoStudioBandPairs(spec);
  if (bandPairs === 0 && (gen === 'rama-sea-v1' || radiusM >= 6_000 || circM >= 38_000)) {
    return 'Rama';
  }
  return 'Island Three';
}

/** Resolves live O'Neill strip label (`Land Strip k/N`, `Window Strip k/N`, `Continuous Land`, or `null` on Open Ring). */
export function resolvePhotoStudioStripLabel(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: RingPos | null | undefined,
): string | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return null;
  const pairs = resolvePhotoStudioBandPairs(spec);
  if (pairs === 0) return 'Continuous Land';
  const totalBands = pairs * 2;
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const wrapped = wrapPhotoStudioAbsS(pos, circ);
  const frac = Number.isFinite(wrapped) && wrapped >= 0 && wrapped < circ ? wrapped / circ : 0;
  const idx = Math.floor(frac * totalBands) % totalBands;
  const num = Math.floor(idx / 2) + 1;
  return idx % 2 === 0 ? `Land Strip ${num}/${pairs}` : `Window Strip ${num}/${pairs}`;
}

export function formatGeneratorLabel(raw: string | undefined): string {
  const clean = sanitizePhotoStudioText(raw, 64).toLowerCase();
  if (!clean) return 'Ring Continents';
  if (Object.hasOwn(KNOWN_GENERATOR_LABELS, clean)) {
    const known = KNOWN_GENERATOR_LABELS[clean];
    if (typeof known === 'string') return known;
  }
  try {
    const live = listWorldGenerators().find((g) => g.id.toLowerCase() === clean);
    if (live?.label && live.label.trim().length > 0) return live.label.trim();
  } catch {
    // Fall through cleanly if registry lookup is unavailable.
  }
  return clean
    .replace(/-v\d+$/, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => (part === 'oneill' ? "O'Neill" : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

/** Computes effective O'Neill spin gravity `g(h) = g_surface * max(0, 1 - h / R)` on closed cylinders. */
export function formatOneillGravityLabel(
  spec: RingSpec | undefined,
  altitudeM: number,
): string | null {
  if (spec?.ends !== 'caps') return null;
  const radiusM = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 0;
  if (radiusM <= 0) return null;
  const gSurface = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
  const clampedH = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const gEff = gSurface * Math.max(0, 1 - clampedH / radiusM);
  return `${gEff.toFixed(2)} g`;
}

/** Formats local solar day fraction `t ∈ [0, 1)` (`0.50` = `12:00` local noon) as `HH:MM`. */
export function formatLocalSolarTime(dayFraction: number | undefined): string {
  const raw = typeof dayFraction === 'number' && Number.isFinite(dayFraction) ? dayFraction : 0.5;
  const wrapped = ((raw % 1) + 1) % 1;
  const totalMinutes = Math.floor(wrapped * 24 * 60 + 0.5) % (24 * 60);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm} LT`;
}

function formatWorldName(raw: string | undefined): string {
  const clean = sanitizePhotoStudioText(raw, MAX_PHOTO_STUDIO_LABEL_CHARS);
  if (!clean) return 'Arcward Ring';
  return clean
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function slugify(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'arcward';
}

export function describeHabitatPreset(spec: RingSpec | undefined): string {
  if (!spec) return 'Open Ringworld';
  if (spec.ends === 'caps') {
    const pairs = resolvePhotoStudioBandPairs(spec);
    if (pairs > 0) return `O'Neill Cylinder · ${pairs}+${pairs} Windows`;
    return "O'Neill Cylinder · Continuous";
  }
  return 'Open Ringworld';
}

export function formatAltitudeLabel(altitudeM: number | undefined): string {
  if (typeof altitudeM !== 'number' || !Number.isFinite(altitudeM)) {
    return '0 m AGL';
  }
  const rounded = Math.round(altitudeM);
  if (Math.abs(rounded) >= 1000) {
    return `${(rounded / 1000).toFixed(2)} km AGL`;
  }
  return `${rounded} m AGL`;
}

/** Extracts clean postcard stamp metadata from the live `App` pose, generator, O'Neill strip & `g(h)`, live context badges & local solar time. */
export function buildPostcardStamp(
  app: App | undefined,
  aspect: PhotoStudioAspect,
  fallbackDayFraction?: number,
  rawContextBadges: readonly string[] = [],
): PostcardStampMeta {
  const ringKey = sanitizePhotoStudioText(app?.address?.ring ?? app?.spec?.name, 64) || 'arcward';
  const worldName = formatWorldName(app?.address?.ring ?? app?.spec?.name);
  const habitatPreset = describeHabitatPreset(app?.spec);
  const habitatClass = resolvePhotoStudioHabitatClass(app?.spec);
  const rawGen = sanitizePhotoStudioText(app?.spec?.generator ?? app?.address?.gen, 64);
  const generatorId = rawGen || 'ring-v1';
  const generatorLabel = formatGeneratorLabel(generatorId);
  let altitudeM = 0;
  let posS = 0;
  let posU = 0;
  let yawRad = 0;
  let livePos: RingPos | undefined;
  let dayFraction: number | undefined = fallbackDayFraction;
  try {
    const live = app?.readLiveView?.();
    const cur = app?.readCurrentView?.();
    const pos = live?.pos ?? cur?.pos;
    const rawLook = live?.look ?? cur?.look;
    if (Array.isArray(rawLook) && typeof rawLook[0] === 'number' && Number.isFinite(rawLook[0])) {
      yawRad = rawLook[0];
    }
    if (pos) {
      livePos = pos;
      if (typeof pos.h === 'number' && Number.isFinite(pos.h)) {
        altitudeM = pos.h;
      }
      if (typeof pos.u === 'number' && Number.isFinite(pos.u)) {
        posU = pos.u;
      }
      const rawAbs = absS({
        ts0: Number.isFinite(pos.ts0) ? pos.ts0 : 0,
        s: Number.isFinite(pos.s) ? pos.s : 0,
        u: posU,
        h: altitudeM,
      });
      if (Number.isFinite(rawAbs)) {
        posS = rawAbs;
      } else if (
        app?.spec &&
        Number.isFinite(app.spec.circumferenceM) &&
        app.spec.circumferenceM > 0
      ) {
        posS = wrapPhotoStudioAbsS(pos, app.spec.circumferenceM);
      }
    }
    if (app?.spec && pos && typeof cur?.timeS === 'number' && Number.isFinite(cur.timeS)) {
      if (fallbackDayFraction === undefined || cur.timeS !== 0) {
        const computed = tAt(app.spec, pos, cur.timeS);
        if (Number.isFinite(computed)) {
          dayFraction = computed;
        }
      }
    }
  } catch {
    // Fall back safely when view reader is unavailable.
  }
  const stripLabel = resolvePhotoStudioStripLabel(app?.spec, livePos);
  const stripKind: 'land' | 'window' | 'continuous' | null =
    stripLabel === null
      ? null
      : stripLabel.startsWith('Window')
        ? 'window'
        : stripLabel === 'Continuous Land'
          ? 'continuous'
          : 'land';
  const contextBadges = rawContextBadges
    .map((b) => sanitizePhotoStudioText(b, 64))
    .filter((b, i, arr) => b.length > 0 && arr.indexOf(b) === i);
  const altitudeLabel = formatAltitudeLabel(altitudeM);
  const { bearingDeg, bearingLabel } = formatBearingLabel(yawRad);
  const gravityLabel = formatOneillGravityLabel(app?.spec, altitudeM);
  const localTimeLabel = formatLocalSolarTime(dayFraction);
  const altAndG = gravityLabel ? `${altitudeLabel} · ${gravityLabel}` : altitudeLabel;
  const habitatPart =
    stripLabel && resolvePhotoStudioBandPairs(app?.spec) > 0
      ? `${habitatPreset} · ${stripLabel}`
      : habitatPreset;
  const contextPart = contextBadges.length > 0 ? ` · ${contextBadges.join(' · ')}` : '';
  const captionLine = `${habitatPart} · ${generatorLabel} · ${altAndG} · ${localTimeLabel}${contextPart}`;
  const aspectSlug = PHOTO_STUDIO_ASPECTS.find((a) => a.id === aspect)?.slug ?? 'full';
  const filename = `arcward-${slugify(worldName)}-${aspectSlug}.png`;
  return {
    worldName,
    ringKey,
    habitatPreset,
    habitatClass,
    generatorId,
    generatorLabel,
    stripLabel,
    stripKind,
    contextBadges,
    altitudeLabel,
    bearingDeg,
    bearingLabel,
    gravityLabel,
    localTimeLabel,
    posS,
    posU,
    captionLine,
    filename,
  };
}

export interface ShotMetadataCardInput {
  readonly stamp: PostcardStampMeta;
  readonly aspect: PhotoStudioAspect;
  readonly lighting: PhotoStudioLightingId | null;
  readonly deepLinkUrl: string;
}

/** Formats a shareable Shot Metadata & Link card for 1-click clipboard export. */
export function formatShotMetadataCard(input: ShotMetadataCardInput): string {
  const { stamp, aspect, lighting, deepLinkUrl } = input;
  const aspectLabel = PHOTO_STUDIO_ASPECTS.find((a) => a.id === aspect)?.label ?? aspect;
  const lightingLabel = lighting
    ? (PHOTO_STUDIO_LIGHTING_PRESETS.find((l) => l.id === lighting)?.label ?? lighting)
    : 'Live Solar';
  const stripPart = stamp.stripLabel ? ` · ${stamp.stripLabel}` : '';
  const gravPart = stamp.gravityLabel ? ` · ${stamp.gravityLabel}` : '';
  const lines = [
    `Arcward Shot Card — ${stamp.worldName} (${stamp.ringKey})`,
    `World: ${stamp.generatorId} (${stamp.generatorLabel}) · ${stamp.habitatClass}${stripPart}`,
    `Pose: s=${Math.round(stamp.posS)} m, u=${Math.round(stamp.posU)} m · ${stamp.altitudeLabel}${gravPart} · Hdg ${stamp.bearingLabel} · ${stamp.localTimeLabel}`,
    `Frame: ${aspectLabel} · Lighting: ${lightingLabel}`,
  ];
  if (stamp.contextBadges.length > 0) {
    lines.push(`Context: ${stamp.contextBadges.join(' · ')}`);
  }
  lines.push(`Link: ${deepLinkUrl}`);
  return lines.join('\n');
}

export interface ComposeStudioPostcardInput {
  readonly doc: Document;
  readonly source: CanvasImageSource;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly aspect: PhotoStudioAspect;
  readonly stampEnabled: boolean;
  readonly stamp: PostcardStampMeta;
}

/**
 * Renders the aspect-cropped frame onto an offscreen Canvas2D surface and optionally burns a
 * high-contrast Clean Postcard Stamp (World Name, Habitat/Ring Preset, Altitude) in the bottom-left.
 * Composition guide overlays live strictly in DOM SVG and are NEVER composited into exported PNGs.
 */
export function composeStudioPostcardCanvas(input: ComposeStudioPostcardInput): HTMLCanvasElement {
  const crop = computeLetterboxCrop(input.sourceWidth, input.sourceHeight, input.aspect);
  const out = input.doc.createElement('canvas');
  out.width = Math.max(1, Math.round(crop.sw));
  out.height = Math.max(1, Math.round(crop.sh));
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  ctx.drawImage(input.source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, out.width, out.height);

  if (input.stampEnabled) {
    const scale = Math.max(0.75, Math.min(2.2, Math.min(out.width, out.height) / 720));
    const margin = Math.round(20 * scale);
    const padX = Math.round(14 * scale);
    const padY = Math.round(10 * scale);
    const titlePx = Math.round(18 * scale);
    const subPx = Math.round(12 * scale);
    const gap = Math.round(4 * scale);

    const titleText = input.stamp.worldName;
    const baseSub =
      input.stamp.captionLine || `${input.stamp.habitatPreset} · ${input.stamp.altitudeLabel}`;
    const subText = input.stamp.bearingLabel
      ? `${baseSub} · Hdg ${input.stamp.bearingLabel}`
      : baseSub;

    ctx.save();
    ctx.font = `600 ${titlePx}px system-ui, -apple-system, sans-serif`;
    const titleW = ctx.measureText(titleText).width;
    ctx.font = `500 ${subPx}px system-ui, -apple-system, sans-serif`;
    const subW = ctx.measureText(subText).width;

    const boxW = Math.min(out.width - margin * 2, Math.ceil(Math.max(titleW, subW) + padX * 2));
    const boxH = Math.ceil(titlePx + subPx + gap + padY * 2);
    const boxX = margin;
    const boxY = Math.max(margin, out.height - margin - boxH);

    ctx.fillStyle = 'rgba(10, 16, 24, 0.86)';
    ctx.fillRect(boxX, boxY, boxW, boxH);

    ctx.strokeStyle = 'rgba(180, 224, 255, 0.45)';
    ctx.lineWidth = Math.max(1, Math.round(scale));
    ctx.strokeRect(boxX + 0.5, boxY + 0.5, Math.max(1, boxW - 1), Math.max(1, boxH - 1));

    ctx.textBaseline = 'top';
    ctx.fillStyle = '#edf6ff';
    ctx.font = `600 ${titlePx}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(titleText, boxX + padX, boxY + padY);

    ctx.fillStyle = '#c4dcf2';
    ctx.font = `500 ${subPx}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(subText, boxX + padX, boxY + padY + titlePx + gap);
    ctx.restore();
  }

  return out;
}

/**
 * Guards collision-free `Alt+Shift+9` (`Digit9`, avoiding all 26 occupied `Alt+Shift+A..Z` hotkeys
 * and bare `Digit1..Digit6` class switches) against IME, repeat, wrong modifiers, editable/Shadow
 * DOM targets, open modal dialogs, and Clean View `.aw-clean`.
 */
export function shouldIgnorePhotoStudioHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'Digit9') return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) {
    return true;
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i] as EventTarget | null | undefined)) return true;
        }
      }
    } catch {
      // Ignore synthetic event objects with throwing composedPath.
    }
  }
  if (hasOpenModalDialog(doc)) return true;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector errors on minimal DOM stubs.
    }
  }
  return false;
}
