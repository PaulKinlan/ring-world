// render-compat-level (#7359, idea W10, design 50, decision
// 2026-12-20-build-a-compatibility-level): the compatibility quality level. On a WebGPU
// compatibility device the renderer runs this cut-down pass list, which is clean under the
// compatibility audit, and draws a picture: terrain, sky and arch, water at its simplest.
//
// The list started from the audit's suggestion (`docs/perf/2026-12-compat-audit.md`, "A
// cut-down pass list") and was checked pass by pass on the container's compatibility-only
// adapter (logs 2026-12-20-render-compat-depth-copy and -level). A pass comes back here
// once it is clean on a compatibility device and fits the level's frame budget.
import type { RingSpec } from '@arcward/core';
import { unsupportedPasses } from '../device/feature-level.ts';
import { isPassEnabled, type LazyPassEntry, type PassMeta } from '../frame/pass-filter.ts';

/**
 * The render flag that starts the renderer at the compatibility level (the page flag
 * `compat-level` only offers it): the page adds it when only a compatibility adapter exists (`web-compat-level-offer`, #7360), and `?flags=` can
 * force it for testing.
 */
export const COMPAT_LEVEL_FLAG = 'compat-level-render';

/** The pass folders (`src/<id>/pass.ts`) a compatibility device may run, in frame order. */
export const COMPAT_LEVEL_PASSES: readonly string[] = Object.freeze([
  // Look-up tables, sky light and the atmosphere's froxels (order 20).
  'atmosphere-hifi',
  'shadows',
  'prepass',
  'terrain',
  'horizon-skirt',
  'trees',
  'groundcover',
  'hifi-sky',
  'arch-optics',
  'galactic-band',
  'scene-copy',
  'water',
  'atmo-hifi-apply',
  'resolve',
  'post',
]);

const ALLOWED = new Set(COMPAT_LEVEL_PASSES);

/** The renderer-made slot that copies scene depth for the passes above (`DepthCopyPass`). */
export const COMPAT_DEPTH_COPY_ID = 'compat-depth-copy';

/** True when a compatibility device may run the pass folder `id`. */
export function isCompatLevelPass(id: string): boolean {
  return ALLOWED.has(id) || id === COMPAT_DEPTH_COPY_ID;
}

/** A lazy entry for the depth copy, added to a compatibility device's slots. */
export function compatDepthCopyEntry(): LazyPassEntry {
  return {
    id: COMPAT_DEPTH_COPY_ID,
    // Loaded only on a compatibility device, so full devices never download the pass.
    load: async () => {
      const { DepthCopyPass } = await import('../frame/depth-copy.ts');
      return { default: () => new DepthCopyPass() };
    },
  };
}

interface SlotLike {
  readonly id: string;
  readonly meta?: PassMeta;
}

/**
 * The slots a compatibility device runs: those on the list that the flags and ring enable,
 * less any whose vertex-stage storage the device cannot give (`unsupportedPasses`), plus
 * the depth copy (always, when it is among `slots`).
 */
export function selectCompatSlots<T extends SlotLike>(
  slots: readonly T[],
  flags: ReadonlySet<string>,
  ring: RingSpec | null,
  deviceLimits?: object,
): T[] {
  const cut = new Set(
    unsupportedPasses(
      deviceLimits as Parameters<typeof unsupportedPasses>[0],
      slots.map((s) => s.id),
    ),
  );
  return slots.filter((s) => {
    if (s.id === COMPAT_DEPTH_COPY_ID) return true;
    if (!ALLOWED.has(s.id) || cut.has(s.id)) return false;
    return s.meta === undefined || isPassEnabled(s.meta, flags, ring);
  });
}
