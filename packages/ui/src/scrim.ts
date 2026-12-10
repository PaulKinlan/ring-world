/**
 * Contrast-derived minimum panel alpha keeping WCAG 2.2 AA (>= 4.5:1) over #ffffff even beneath
 * `.aw-panel`'s top `--aw-surface-hi` highlight (`rgb(255 255 255 / 0.06)`).
 */
export const SCRIM_ALPHA_MIN = 0.76;
/** Default panel alpha when no scene luminance telemetry is provided. */
export const SCRIM_ALPHA_DEFAULT = 0.78;
/** Maximum panel alpha in bright noon shadow-square/haze glare. */
export const SCRIM_ALPHA_MAX = 0.88;

/** DOM event dispatched on `document` when `?flags=ui-adaptive-scrim` updates scene luminance. */
export const SCENE_LUMINANCE_EVENT = 'arcward:ui-scene-luminance';
/** Root dataset attribute key seeding initial scene luminance before lazy overlay mount completes. */
export const SCENE_LUMINANCE_DATASET_KEY = 'awSceneLuminance';

/**
 * Maps normalized scene luminance (`0` orbital night .. `1` bright noon haze) to a
 * contrast-floored panel scrim alpha in `[0.76, 0.88]` quantized to `0.01` steps.
 */
export function scrimAlphaForLuminance(sceneLuminance?: number): number {
  if (sceneLuminance === undefined || !Number.isFinite(sceneLuminance)) {
    return SCRIM_ALPHA_DEFAULT;
  }
  const t = Math.min(1, Math.max(0, sceneLuminance));
  const raw = SCRIM_ALPHA_MIN + (SCRIM_ALPHA_MAX - SCRIM_ALPHA_MIN) * t;
  return Math.round(raw * 100) / 100;
}

/** Formats the quantized scrim alpha CSS value string for `--aw-bg-alpha`. */
export function formatScrimAlpha(sceneLuminance?: number): string {
  return scrimAlphaForLuminance(sceneLuminance).toFixed(2);
}

/** Maximum accepted raw dataset luminance string length. */
export const MAX_DATASET_LUMINANCE_LEN = 64;

/** Parses an optional root dataset scene-luminance string into a finite unit scalar or undefined. */
export function parseDatasetLuminance(raw: string | undefined): number | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_DATASET_LUMINANCE_LEN || raw.trim() === '') {
    return undefined;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n === 0 ? 0 : n;
}
