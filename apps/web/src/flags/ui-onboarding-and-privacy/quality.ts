import {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  type Quality,
  type QualityPreset,
} from '@arcward/core';
import type { UiHandle } from '@arcward/ui';
import type { App } from '../../app.ts';

export const FOUR_TIER_QUALITY_FLAG = 'four-tier-quality';

interface FourTierAppLike {
  readonly flags?: readonly string[];
  readonly address?: { readonly flags?: readonly string[] };
  readonly qualityPreset?: unknown;
  setQualityPreset?(preset: QualityPreset): void;
  setQuality?(quality: Quality): void;
}

/**
 * Exposes `setQualityPreset` & `initialQualityPreset` to `@arcward/ui` ONLY when
 * `?flags=four-tier-quality` is active on `app`, preserving bare `/` 2-button Low/High
 * behavior while compiling cleanly regardless of PR #4654 merge order (#4603).
 */
export function fourTierQualityUiBridge(app: unknown): {
  readonly isActive: boolean;
  readonly initialQualityPreset?: QualityPreset;
  readonly api: { setQualityPreset?: (preset: QualityPreset) => void };
} {
  if (!app || typeof app !== 'object') {
    return { isActive: false, api: {} };
  }
  const a = app as FourTierAppLike;
  const active =
    (Array.isArray(a.flags) && a.flags.includes(FOUR_TIER_QUALITY_FLAG)) ||
    (Array.isArray(a.address?.flags) && a.address.flags.includes(FOUR_TIER_QUALITY_FLAG));
  if (!active) {
    return { isActive: false, api: {} };
  }
  const initialQualityPreset =
    'qualityPreset' in a && isQualityPreset(a.qualityPreset) ? a.qualityPreset : undefined;
  return {
    isActive: true,
    ...(initialQualityPreset !== undefined ? { initialQualityPreset } : {}),
    api: {
      setQualityPreset(preset: QualityPreset) {
        if (!isQualityPreset(preset)) return;
        if ('setQualityPreset' in a && typeof a.setQualityPreset === 'function') {
          a.setQualityPreset(preset);
        } else {
          a.setQuality?.(QUALITY_PRESET_BASE[preset]);
        }
      },
    },
  };
}

export function subscribeQualityPreset(app: App, ui: UiHandle, isStopped: () => boolean) {
  return app.onQualityChange((info) => {
    if (isStopped()) return;
    const infoPreset =
      info && typeof info === 'object' && 'preset' in info
        ? (info as { readonly preset?: unknown }).preset
        : undefined;
    const appPreset =
      'qualityPreset' in app
        ? (app as { readonly qualityPreset?: unknown }).qualityPreset
        : undefined;
    const nextPreset = isQualityPreset(infoPreset)
      ? infoPreset
      : isQualityPreset(appPreset)
        ? appPreset
        : undefined;
    if (nextPreset !== undefined) ui.update({ qualityPreset: nextPreset });
  });
}
