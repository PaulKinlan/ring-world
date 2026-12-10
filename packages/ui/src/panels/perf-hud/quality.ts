// Pure zero-DOM formatter for the perf-hud backing resolution & quality readout (#300).
import type { UiQualityInfo } from '../../types.ts';

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sliceSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const end =
    max > 0 && s.charCodeAt(max - 1) >= 0xd800 && s.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return s.slice(0, end);
}

/**
 * Formats the active offscreen backing resolution and quality tier for the perf-hud
 * header badge (e.g. `1920×1080 · high`). Falls back to the tier label while dimensions
 * are still zero, or `''` when quality info is unavailable.
 */
export function formatBackingResolution(info: UiQualityInfo | null | undefined): string {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return '';
  const rec = info as unknown as Record<string, unknown>;
  const rawW = own(rec, 'width');
  const rawH = own(rec, 'height');
  const rawQ = own(rec, 'quality');
  const w = typeof rawW === 'number' && Number.isFinite(rawW) ? Math.round(rawW) : 0;
  const h = typeof rawH === 'number' && Number.isFinite(rawH) ? Math.round(rawH) : 0;
  const rawQuality = typeof rawQ === 'string' ? rawQ : '';
  let quality = '';
  for (let i = 0; i < rawQuality.length; i++) {
    const code = rawQuality.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    quality += rawQuality[i] ?? '';
  }
  quality = sliceSafe(quality.trim(), 32);
  if (w > 0 && h > 0) return quality ? `${w}×${h} · ${quality}` : `${w}×${h}`;
  return quality;
}
