// The player's HDR sky setting (docs/design/42-hdr-sky.md, choices H1 and H2), and the one
// place that decides what the page asks the render worker for.
import {
  HDR_HEADROOM_DEFAULT,
  HDR_HEADROOM_MAX,
  HDR_HEADROOM_OFF,
  type OutputRange,
  QUALITY_PRESET_ALLOWS_HDR,
  type Quality,
  type QualityPreset,
  resolveQualityPreset,
} from '@arcward/core';

export const HDR_SKY_FLAG = 'hdr-sky';
export const HDR_SKY_STORAGE_KEY = 'arcward.hdr-sky.v1';

/** Auto: HDR when the screen can show it. Off: never. */
export type HdrSkyMode = 'auto' | 'off';

export interface HdrSkySettings {
  readonly mode: HdrSkyMode;
  /** How many times brighter than standard white highlights may go, 1 to 4. */
  readonly strength: number;
}

export const DEFAULT_HDR_SKY_SETTINGS: HdrSkySettings = Object.freeze({
  mode: 'auto',
  strength: HDR_HEADROOM_DEFAULT,
});

export const HDR_STRENGTH_STEP = 0.1;

export function clampStrength(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return HDR_HEADROOM_DEFAULT;
  const stepped = Math.round(value / HDR_STRENGTH_STEP) * HDR_STRENGTH_STEP;
  return Math.min(HDR_HEADROOM_MAX, Math.max(HDR_HEADROOM_OFF, Number(stepped.toFixed(1))));
}

/** Anything stored, typed or damaged becomes a valid setting. */
export function normalizeHdrSkySettings(raw: unknown): HdrSkySettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_HDR_SKY_SETTINGS;
  const r = raw as { mode?: unknown; strength?: unknown };
  return {
    mode: r.mode === 'off' ? 'off' : 'auto',
    strength: r.strength === undefined ? HDR_HEADROOM_DEFAULT : clampStrength(r.strength),
  };
}

type ReadStore = Pick<Storage, 'getItem'> | null | undefined;
type WriteStore = Pick<Storage, 'setItem'> | null | undefined;

export function loadHdrSkySettings(storage: ReadStore): HdrSkySettings {
  try {
    const raw = storage?.getItem(HDR_SKY_STORAGE_KEY);
    return raw ? normalizeHdrSkySettings(JSON.parse(raw)) : DEFAULT_HDR_SKY_SETTINGS;
  } catch {
    return DEFAULT_HDR_SKY_SETTINGS;
  }
}

/** False when the browser would not store it (private mode, full disk). */
export function saveHdrSkySettings(storage: WriteStore, settings: HdrSkySettings): boolean {
  try {
    if (!storage) return false;
    storage.setItem(HDR_SKY_STORAGE_KEY, JSON.stringify(normalizeHdrSkySettings(settings)));
    return true;
  } catch {
    return false;
  }
}

export interface HdrRequestInput {
  readonly settings: HdrSkySettings;
  /** `(dynamic-range: high)` matches on the screen the page is on now. */
  readonly screenIsHdr: boolean;
  readonly quality: Quality;
  readonly preset?: QualityPreset;
  /** Something is recording the canvas itself and needs the standard picture. */
  readonly held?: boolean;
}

export interface HdrRequest {
  readonly outputRange: OutputRange;
  readonly hdrHeadroom: number;
}

const STANDARD: HdrRequest = Object.freeze({
  outputRange: 'standard',
  hdrHeadroom: HDR_HEADROOM_OFF,
});

/**
 * What to send on `setQuality`. Off wins over everything; Low quality is always standard;
 * a strength of 1 is the standard picture, so the canvas is not switched for it.
 */
export function hdrRequestFor(input: HdrRequestInput): HdrRequest {
  const { settings } = input;
  if (settings.mode === 'off' || !input.screenIsHdr || input.held === true) return STANDARD;
  if (!QUALITY_PRESET_ALLOWS_HDR[resolveQualityPreset(input.quality, input.preset)]) {
    return STANDARD;
  }
  const strength = clampStrength(settings.strength);
  if (strength <= HDR_HEADROOM_OFF) return STANDARD;
  return { outputRange: 'extended', hdrHeadroom: strength };
}
