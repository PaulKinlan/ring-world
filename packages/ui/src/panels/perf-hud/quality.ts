// Pure zero-DOM formatter for the perf-hud backing resolution & quality readout (#300).
import type { UiQualityInfo } from '../../types.ts';

/**
 * Formats the active offscreen backing resolution and quality tier for the perf-hud
 * header badge (e.g. `1920×1080 · high`). Falls back to the tier label while dimensions
 * are still zero, or `''` when quality info is unavailable.
 */
export function formatBackingResolution(info: UiQualityInfo | null | undefined): string {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return '';
  const w = Number.isFinite(info.width) ? Math.round(info.width) : 0;
  const h = Number.isFinite(info.height) ? Math.round(info.height) : 0;
  const rawQuality = typeof info.quality === 'string' ? info.quality : '';
  let quality = '';
  for (let i = 0; i < rawQuality.length; i++) {
    const code = rawQuality.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    quality += rawQuality[i] ?? '';
  }
  quality = quality.trim().slice(0, 32);
  if (w > 0 && h > 0) return quality ? `${w}×${h} · ${quality}` : `${w}×${h}`;
  return quality;
}
